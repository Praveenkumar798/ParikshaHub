import { randomUUID } from "node:crypto";
import { createEvent } from "@parikshahub/shared";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { prisma as defaultPrisma } from "../lib/prisma.js";

export interface ResultPublisherOptions {
    prisma?: PrismaClient;
    schemaName?: string;
    pollIntervalMs?: number;
    onError?: (error: unknown) => void;
}

export interface ResultPublishRunSummary {
    checkedExams: number;
    publishedExams: string[];
    skippedPartialOrEarly: string[];
}

export class ResultPublisher {
    private readonly prisma: PrismaClient;
    private readonly schemaName: string;
    private readonly pollIntervalMs: number;
    private readonly onError: ((error: unknown) => void) | undefined;

    private running = false;
    private loopPromise: Promise<void> | undefined;

    constructor(options: ResultPublisherOptions = {}) {
        this.prisma = options.prisma ?? defaultPrisma;
        this.schemaName = options.schemaName ?? "evaluation";
        this.pollIntervalMs = options.pollIntervalMs ?? 2000;
        this.onError = options.onError;
    }

    async publishReadyResults(now = new Date(), traceIdOverride?: string): Promise<ResultPublishRunSummary> {
        const configs = await this.prisma.examEvaluationConfig.findMany();
        const summary: ResultPublishRunSummary = {
            checkedExams: configs.length,
            publishedExams: [],
            skippedPartialOrEarly: []
        };

        const schemaIdent = Prisma.raw(`"${this.schemaName}"`);

        for (const cfg of configs) {
            const outcome = await this.prisma.$transaction(async (tx) => {
                // Lock config row to prevent concurrent schedulers publishing duplicate result batches.
                const locked = await tx.$queryRaw<
                    Array<{ id: string; examId: string; expectedAnswerSheetCount: number; publishAt: Date | null }>
                >`
                    SELECT "id", "examId", "expectedAnswerSheetCount", "publishAt"
                    FROM ${schemaIdent}."ExamEvaluationConfig"
                    WHERE "id" = ${cfg.id}::uuid
                    FOR UPDATE
                `;
                const row = locked[0];
                if (!row) {
                    return "SKIPPED" as const;
                }

                if (row.publishAt !== null && now < new Date(row.publishAt)) {
                    return "SKIPPED" as const;
                }

                const finalKey = await tx.answerKeyVersion.findFirst({
                    where: {
                        examId: row.examId,
                        status: "PUBLISHED",
                        isFinal: true
                    },
                    orderBy: { version: "desc" }
                });
                if (!finalKey) {
                    return "SKIPPED" as const;
                }

                const existingBatch = await tx.resultBatch.findUnique({
                    where: {
                        examId_answerKeyVersionId: {
                            examId: row.examId,
                            answerKeyVersionId: finalKey.id
                        }
                    }
                });
                if (existingBatch) {
                    return "ALREADY_PUBLISHED" as const;
                }

                const scoredCount = await tx.answerSheetScore.count({
                    where: {
                        examId: row.examId,
                        answerKeyVersionId: finalKey.id
                    }
                });

                // Never publish partial results.
                if (scoredCount < row.expectedAnswerSheetCount) {
                    return "SKIPPED" as const;
                }

                const publishedAt = new Date();
                const traceId = traceIdOverride ?? randomUUID();
                const resultBatch = await tx.resultBatch.create({
                    data: {
                        examId: row.examId,
                        answerKeyVersionId: finalKey.id,
                        answerKeyVersionNumber: finalKey.version,
                        totalCandidates: scoredCount,
                        status: "PUBLISHED",
                        traceId,
                        publishedAt
                    }
                });

                const event = createEvent({
                    eventType: "ResultPublished",
                    traceId,
                    occurredAt: publishedAt.toISOString(),
                    payload: {
                        examId: row.examId,
                        resultBatchId: resultBatch.id,
                        totalCandidates: scoredCount,
                        publishedAt: publishedAt.toISOString()
                    }
                });

                await tx.outboxEvent.create({
                    data: {
                        eventId: event.eventId,
                        eventType: event.eventType,
                        schemaVersion: event.schemaVersion,
                        traceId: event.traceId,
                        payload: event.payload as Prisma.InputJsonValue,
                        status: "PENDING",
                        attempts: 0
                    }
                });

                return "PUBLISHED" as const;
            });

            if (outcome === "PUBLISHED") {
                summary.publishedExams.push(cfg.examId);
            } else if (outcome === "SKIPPED") {
                summary.skippedPartialOrEarly.push(cfg.examId);
            }
        }

        return summary;
    }

    start(): void {
        if (this.running) {
            return;
        }
        this.running = true;

        this.loopPromise = (async () => {
            while (this.running) {
                try {
                    await this.publishReadyResults();
                } catch (error) {
                    this.onError?.(error);
                }
                if (!this.running) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
            }
        })();
    }

    async stop(): Promise<void> {
        this.running = false;
        if (this.loopPromise) {
            await this.loopPromise;
            this.loopPromise = undefined;
        }
    }
}
