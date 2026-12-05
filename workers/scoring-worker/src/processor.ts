import { randomUUID } from "node:crypto";
import { createEvent, type EventByType } from "@parikshahub/shared";
import type { Pool, PoolClient } from "pg";
import type { AnswerExtractorPort, ExtractedAnswerItem } from "./extractor.js";
import { DEFAULT_NORMALIZATION_RULES_V1, normalizeAnswer, type NormalizationRules } from "./normalization.js";
import type { ScanReaderPort } from "./storage.js";

export type AnswerSheetUploadedEvent = EventByType<"AnswerSheetUploaded">;

export interface QuestionScoreDetail {
    questionNumber: number;
    questionCode: string;
    rawExtracted: string | null;
    normalizedAnswer: string | null;
    correctAnswer: string;
    outcome: "CORRECT" | "INCORRECT" | "UNATTEMPTED" | "DROPPED";
    marksAwarded: number;
}

export interface ScoringOutcome {
    outcome: "SCORED" | "DUPLICATE_SKIPPED";
    answerSheetId: string;
    examId: string;
    candidateId: string;
    eventId: string;
    traceId: string;
    evaluationJobId?: string;
    answerKeyVersionNumber?: number;
    normalizationVersion?: string;
    rawScore?: number;
    netScore?: number;
    maxScore?: number;
    outgoingEventId?: string;
}

export class AnswerKeyNotReadyError extends Error {
    constructor(examId: string) {
        super(`No published answer key version available for exam "${examId}"`);
        this.name = "AnswerKeyNotReadyError";
    }
}

interface AnswerKeyVersionRow {
    id: string;
    examId: string;
    version: number;
    normalizationVersion: string;
    normalizationRules: NormalizationRules;
    status: "DRAFT" | "PUBLISHED" | "SUPERSEDED";
    isFinal: boolean;
}

interface AnswerKeyQuestionRow {
    shiftNumber: number;
    questionNumber: number;
    questionCode: string;
    correctAnswer: string;
    acceptedAnswers: string[] | null;
    isDropped: boolean;
    marksCorrect: number;
    marksIncorrect: number;
    marksUnattempted: number;
}

export interface DeterministicScoreCalculation {
    rawScore: number;
    netScore: number;
    maxScore: number;
    correctCount: number;
    incorrectCount: number;
    unattemptedCount: number;
    breakdown: QuestionScoreDetail[];
}

export function scoreExtractedAnswers(params: {
    questions: AnswerKeyQuestionRow[];
    extractedAnswers: ExtractedAnswerItem[];
    rules: NormalizationRules;
}): DeterministicScoreCalculation {
    const answerByNumber = new Map<number, ExtractedAnswerItem>();
    for (const item of params.extractedAnswers) {
        answerByNumber.set(item.questionNumber, item);
    }

    let netScore = 0;
    let maxScore = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unattemptedCount = 0;
    const breakdown: QuestionScoreDetail[] = [];

    const sortedQuestions = [...params.questions].sort((a, b) => a.questionNumber - b.questionNumber);
    for (const q of sortedQuestions) {
        maxScore += q.marksCorrect;

        const extracted = answerByNumber.get(q.questionNumber);
        const rawExtracted = extracted?.rawAnswer ?? null;
        const normalizedAnswer = normalizeAnswer(rawExtracted, params.rules);

        const acceptedRaw = Array.isArray(q.acceptedAnswers) && q.acceptedAnswers.length > 0
            ? q.acceptedAnswers
            : [q.correctAnswer];
        const acceptedNormalized = new Set(
            acceptedRaw
                .map((ans) => normalizeAnswer(ans, params.rules))
                .filter((ans): ans is string => ans !== null)
        );

        let outcome: "CORRECT" | "INCORRECT" | "UNATTEMPTED" | "DROPPED";
        let marksAwarded: number;

        if (q.isDropped) {
            // Dropped question rule: everyone receives full marks (+1 / marksCorrect).
            outcome = "DROPPED";
            marksAwarded = q.marksCorrect;
            correctCount += 1;
        } else if (normalizedAnswer === null) {
            outcome = "UNATTEMPTED";
            marksAwarded = q.marksUnattempted;
            unattemptedCount += 1;
        } else if (acceptedNormalized.has(normalizedAnswer)) {
            outcome = "CORRECT";
            marksAwarded = q.marksCorrect;
            correctCount += 1;
        } else {
            outcome = "INCORRECT";
            marksAwarded = -q.marksIncorrect;
            incorrectCount += 1;
        }

        netScore += marksAwarded;
        breakdown.push({
            questionNumber: q.questionNumber,
            questionCode: q.questionCode,
            rawExtracted,
            normalizedAnswer,
            correctAnswer: q.correctAnswer,
            outcome,
            marksAwarded
        });
    }

    const roundedNet = Math.round(netScore * 10000) / 10000;
    const roundedMax = Math.round(maxScore * 10000) / 10000;
    const rawScore = Math.max(0, roundedNet);

    return {
        rawScore,
        netScore: roundedNet,
        maxScore: roundedMax,
        correctCount,
        incorrectCount,
        unattemptedCount,
        breakdown
    };
}

export interface ScoringProcessorOptions {
    pool: Pool;
    scanReader: ScanReaderPort;
    extractor: AnswerExtractorPort;
    consumerGroup: string;
    schemaName?: string;
    beforeTransactionCommit?: (client: PoolClient) => Promise<void>;
}

function quoteIdent(ident: string): string {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
        throw new Error(`Invalid SQL identifier: ${ident}`);
    }
    return `"${ident}"`;
}

export class ScoringProcessor {
    private readonly pool: Pool;
    private readonly scanReader: ScanReaderPort;
    private readonly extractor: AnswerExtractorPort;
    private readonly consumerGroup: string;
    private readonly schemaIdent: string;
    private readonly beforeTransactionCommit: ((client: PoolClient) => Promise<void>) | undefined;

    constructor(options: ScoringProcessorOptions) {
        this.pool = options.pool;
        this.scanReader = options.scanReader;
        this.extractor = options.extractor;
        this.consumerGroup = options.consumerGroup;
        this.schemaIdent = quoteIdent(options.schemaName ?? "evaluation");
        this.beforeTransactionCommit = options.beforeTransactionCommit;
    }

    async processAnswerSheetUploaded(
        event: AnswerSheetUploadedEvent,
        options: { shiftNumber?: number; targetKeyVersion?: number } = {}
    ): Promise<ScoringOutcome> {
        const { answerSheetId, examId, candidateId, rollNumber, storageKey } = event.payload;
        const shiftNumber = options.shiftNumber ?? 1;
        const s = this.schemaIdent;

        // 1. Fast pre-check on eventId to skip exact duplicate deliveries cleanly.
        const preProcessed = await this.pool.query<{ id: string }>(
            `SELECT "id" FROM ${s}."ProcessedEvent" WHERE "eventId" = $1 LIMIT 1`,
            [event.eventId]
        );
        if (preProcessed.rowCount && preProcessed.rowCount > 0) {
            return {
                outcome: "DUPLICATE_SKIPPED",
                answerSheetId,
                examId,
                candidateId,
                eventId: event.eventId,
                traceId: event.traceId
            };
        }

        // 2. Resolve the target or currently published AnswerKeyVersion (preferring isFinal, highest version).
        const keyRes = options.targetKeyVersion !== undefined
            ? await this.pool.query<AnswerKeyVersionRow>(
                  `SELECT "id", "examId", "version", "normalizationVersion", "normalizationRules", "status", "isFinal"
                   FROM ${s}."AnswerKeyVersion"
                   WHERE "examId" = $1 AND "version" = $2
                   LIMIT 1`,
                  [examId, options.targetKeyVersion]
              )
            : await this.pool.query<AnswerKeyVersionRow>(
                  `SELECT "id", "examId", "version", "normalizationVersion", "normalizationRules", "status", "isFinal"
                   FROM ${s}."AnswerKeyVersion"
                   WHERE "examId" = $1 AND "status" = 'PUBLISHED'::${s}."AnswerKeyStatus"
                   ORDER BY "isFinal" DESC, "version" DESC
                   LIMIT 1`,
                  [examId]
              );
        const answerKey = keyRes.rows[0];
        if (!answerKey) {
            throw new AnswerKeyNotReadyError(examId);
        }

        // Fast check if already scored against this AnswerKeyVersion.
        const existingScore = await this.pool.query<{ id: string }>(
            `SELECT "id" FROM ${s}."AnswerSheetScore"
             WHERE "answerSheetId" = $1 AND "answerKeyVersionId" = $2
             LIMIT 1`,
            [answerSheetId, answerKey.id]
        );
        if (existingScore.rowCount && existingScore.rowCount > 0) {
            await this.pool.query(
                `INSERT INTO ${s}."ProcessedEvent" ("id", "eventId", "consumerGroup", "answerSheetId")
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT ("eventId") DO NOTHING`,
                [randomUUID(), event.eventId, this.consumerGroup, answerSheetId]
            );
            return {
                outcome: "DUPLICATE_SKIPPED",
                answerSheetId,
                examId,
                candidateId,
                eventId: event.eventId,
                traceId: event.traceId,
                answerKeyVersionNumber: answerKey.version
            };
        }

        // 3. Load questions for the selected key version & shift.
        const questionsRes = await this.pool.query<AnswerKeyQuestionRow>(
            `SELECT "shiftNumber", "questionNumber", "questionCode", "correctAnswer", "acceptedAnswers", "isDropped", "marksCorrect", "marksIncorrect", "marksUnattempted"
             FROM ${s}."AnswerKeyQuestion"
             WHERE "answerKeyVersionId" = $1 AND "shiftNumber" = $2
             ORDER BY "questionNumber" ASC`,
            [answerKey.id, shiftNumber]
        );
        if (questionsRes.rows.length === 0) {
            throw new AnswerKeyNotReadyError(examId);
        }

        // 4. Download scan file from MinIO and extract candidate answers via pluggable extractor.
        const fileBuffer = await this.scanReader.getScanBuffer(storageKey);
        const extraction = await this.extractor.extractAnswers({
            answerSheetId,
            examId,
            rollNumber,
            storageKey,
            fileBuffer
        });

        const rules: NormalizationRules = {
            ...DEFAULT_NORMALIZATION_RULES_V1,
            ...(answerKey.normalizationRules ?? {}),
            version: answerKey.normalizationVersion
        };

        const scored = scoreExtractedAnswers({
            questions: questionsRes.rows,
            extractedAnswers: extraction.answers,
            rules
        });

        // 5. Atomically persist AnswerSheetScore + ProcessedEvent + AnswerSheetScored OutboxEvent.
        const evaluationJobId = randomUUID();
        const scoredAt = new Date();
        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");

            // Lock the specific AnswerKeyVersion row FOR SHARE to ensure it isn't modified during scoring.
            const lockedKeyRes = await client.query<{ id: string; status: string }>(
                `SELECT "id", "status" FROM ${s}."AnswerKeyVersion" WHERE "id" = $1 FOR SHARE`,
                [answerKey.id]
            );
            if (!lockedKeyRes.rows[0]) {
                throw new AnswerKeyNotReadyError(examId);
            }

            const markerRes = await client.query<{ id: string }>(
                `INSERT INTO ${s}."ProcessedEvent" ("id", "eventId", "consumerGroup", "answerSheetId")
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT ("eventId") DO NOTHING
                 RETURNING "id"`,
                [randomUUID(), event.eventId, this.consumerGroup, answerSheetId]
            );
            if (markerRes.rowCount === 0) {
                await client.query("COMMIT");
                return {
                    outcome: "DUPLICATE_SKIPPED",
                    answerSheetId,
                    examId,
                    candidateId,
                    eventId: event.eventId,
                    traceId: event.traceId,
                    answerKeyVersionNumber: answerKey.version
                };
            }

            const existingLocked = await client.query<{ id: string }>(
                `SELECT "id" FROM ${s}."AnswerSheetScore"
                 WHERE ("answerSheetId" = $1 AND "answerKeyVersionId" = $2)
                    OR ("examId" = $3 AND "candidateId" = $4 AND "answerKeyVersionId" = $2)
                 LIMIT 1`,
                [answerSheetId, answerKey.id, examId, candidateId]
            );
            if (existingLocked.rowCount && existingLocked.rowCount > 0) {
                await client.query("COMMIT");
                return {
                    outcome: "DUPLICATE_SKIPPED",
                    answerSheetId,
                    examId,
                    candidateId,
                    eventId: event.eventId,
                    traceId: event.traceId,
                    answerKeyVersionNumber: answerKey.version
                };
            }

            await client.query(
                `INSERT INTO ${s}."AnswerSheetScore"
                    ("id", "evaluationJobId", "answerSheetId", "examId", "candidateId", "shiftNumber", "rollNumber", "storageKey", "answerKeyVersionId", "answerKeyVersionNumber", "normalizationVersion", "rawScore", "netScore", "maxScore", "correctCount", "incorrectCount", "unattemptedCount", "questionBreakdown", "traceId", "scoredAt", "createdAt")
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $20)`,
                [
                    randomUUID(),
                    evaluationJobId,
                    answerSheetId,
                    examId,
                    candidateId,
                    shiftNumber,
                    rollNumber,
                    storageKey,
                    answerKey.id,
                    answerKey.version,
                    answerKey.normalizationVersion,
                    scored.rawScore,
                    scored.netScore,
                    scored.maxScore,
                    scored.correctCount,
                    scored.incorrectCount,
                    scored.unattemptedCount,
                    JSON.stringify(scored.breakdown),
                    event.traceId,
                    scoredAt
                ]
            );

            const outgoingEvent = createEvent({
                eventType: "AnswerSheetScored",
                traceId: event.traceId,
                occurredAt: scoredAt.toISOString(),
                payload: {
                    evaluationJobId,
                    answerSheetId,
                    examId,
                    candidateId,
                    rawScore: scored.rawScore,
                    maxScore: scored.maxScore,
                    scoredAt: scoredAt.toISOString()
                }
            });

            await client.query(
                `INSERT INTO ${s}."OutboxEvent"
                    ("id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "status", "attempts", "nextAttemptAt", "createdAt")
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING'::${s}."OutboxStatus", 0, NOW(), NOW())`,
                [
                    randomUUID(),
                    outgoingEvent.eventId,
                    outgoingEvent.eventType,
                    outgoingEvent.schemaVersion,
                    outgoingEvent.traceId,
                    JSON.stringify(outgoingEvent.payload)
                ]
            );

            if (this.beforeTransactionCommit) {
                await this.beforeTransactionCommit(client);
            }

            await client.query("COMMIT");

            return {
                outcome: "SCORED",
                answerSheetId,
                examId,
                candidateId,
                eventId: event.eventId,
                traceId: event.traceId,
                evaluationJobId,
                answerKeyVersionNumber: answerKey.version,
                normalizationVersion: answerKey.normalizationVersion,
                rawScore: scored.rawScore,
                netScore: scored.netScore,
                maxScore: scored.maxScore,
                outgoingEventId: outgoingEvent.eventId
            };
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    }
}
