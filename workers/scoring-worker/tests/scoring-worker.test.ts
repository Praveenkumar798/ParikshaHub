import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, test } from "node:test";
import "dotenv/config";
import { DeleteBucketCommand, DeleteObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher
} from "@parikshahub/shared";
import { generateSimulatedScanPdf } from "../../../simulators/scanning-hub/src/scanGenerator.js";
import { S3ScanStorage } from "../../../simulators/scanning-hub/src/storage.js";
import { getScoringWorkerConfigFromEnv } from "../src/config.js";
import { S3ScanReader, type ScanReaderPort } from "../src/storage.js";
import { ScoringWorker } from "../src/worker.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "evaluation");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env");
const testDatabaseUrl = process.env["TEST_EVAL_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

const baseConfig = getScoringWorkerConfigFromEnv(process.env, {
    databaseUrl: testDatabaseUrl
});
const testBucket = `parikshahub-scoring-test-${randomUUID().slice(0, 8)}`;

let pool: Pool;
let redisAdmin: ReturnType<typeof createRedisClient>;
let scanStorage: S3ScanStorage;
let scanReader: S3ScanReader;
const createdStreams = new Set<string>();

function makeStreamPrefix(): string {
    const prefix = `test:score:${randomUUID()}:`;
    createdStreams.add(getStreamForEvent("AnswerSheetUploaded", prefix));
    createdStreams.add(`${getStreamForEvent("AnswerSheetUploaded", prefix)}:dlq`);
    return prefix;
}

async function seedAnswerKey(params: {
    examId: string;
    version: number;
    normalizationVersion?: string;
    status?: "PUBLISHED" | "SUPERSEDED";
    isFinal?: boolean;
    questions: Array<{
        questionNumber: number;
        correctAnswer: string;
        marksCorrect: number;
        marksIncorrect: number;
    }>;
}): Promise<string> {
    const keyId = randomUUID();
    const normVer = params.normalizationVersion ?? "v1";
    const rules = {
        version: normVer,
        trim: true,
        caseMode: "UPPER",
        collapseWhitespace: true,
        emptyTokens: ["", "-", "NA", "N/A", "BLANK", "NONE", "UNATTEMPTED"]
    };

    await pool.query(
        `INSERT INTO "evaluation"."AnswerKeyVersion"
            ("id", "examId", "version", "normalizationVersion", "normalizationRules", "status", "isFinal", "publishedAt", "createdAt")
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::"evaluation"."AnswerKeyStatus", $7, NOW(), NOW())`,
        [
            keyId,
            params.examId,
            params.version,
            normVer,
            JSON.stringify(rules),
            params.status ?? "PUBLISHED",
            params.isFinal ?? false
        ]
    );

    for (const q of params.questions) {
        await pool.query(
            `INSERT INTO "evaluation"."AnswerKeyQuestion"
                ("id", "answerKeyVersionId", "questionNumber", "questionCode", "correctAnswer", "acceptedAnswers", "marksCorrect", "marksIncorrect", "marksUnattempted")
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 0)`,
            [
                randomUUID(),
                keyId,
                q.questionNumber,
                `Q${q.questionNumber}`,
                q.correctAnswer.trim().toUpperCase(),
                JSON.stringify([q.correctAnswer.trim().toUpperCase()]),
                q.marksCorrect,
                q.marksIncorrect
            ]
        );
    }

    return keyId;
}

async function uploadSimulatedScan(params: {
    examId: string;
    answerSheetId: string;
    rollNumber: string;
    answers: Array<{ questionNumber: number; rawAnswer: string | null }>;
}): Promise<string> {
    const pdf = await generateSimulatedScanPdf({
        scanId: randomUUID(),
        answerSheetId: params.answerSheetId,
        examId: params.examId,
        rollNumber: params.rollNumber,
        answers: params.answers
    });
    const storageKey = `scans/${params.examId}/${params.answerSheetId}.pdf`;
    await scanStorage.putScanObject({
        key: storageKey,
        body: pdf.buffer,
        contentType: "application/pdf"
    });
    return storageKey;
}

before(async () => {
    const adminPool = new Pool({ connectionString: devDatabaseUrl });
    try {
        const exists = await adminPool.query<{ exists: number }>(
            "SELECT 1 AS exists FROM pg_database WHERE datname = 'parikshahub_test'"
        );
        if (exists.rowCount === 0) {
            await adminPool.query("CREATE DATABASE parikshahub_test");
        }
    } finally {
        await adminPool.end();
    }

    const setupPool = new Pool({ connectionString: testDatabaseUrl });
    try {
        await setupPool.query('CREATE SCHEMA IF NOT EXISTS "evaluation"');
    } finally {
        await setupPool.end();
    }

    const evalServiceDir = path.resolve(process.cwd(), "../../services/evaluation-service");
    execFileSync(process.execPath, [path.join(evalServiceDir, "node_modules/prisma/build/index.js"), "migrate", "deploy"], {
        cwd: evalServiceDir,
        env: { ...process.env, DATABASE_URL: testDatabaseUrl },
        stdio: "pipe"
    });

    pool = new Pool({ connectionString: testDatabaseUrl });
    await pool.query(
        'TRUNCATE TABLE "evaluation"."ResultBatch", "evaluation"."ExamEvaluationConfig", "evaluation"."AnswerSheetScore", "evaluation"."AnswerKeyQuestion", "evaluation"."AnswerKeyVersion", "evaluation"."ProcessedEvent", "evaluation"."OutboxEvent" CASCADE'
    );

    redisAdmin = createRedisClient();

    scanStorage = new S3ScanStorage({
        ...baseConfig,
        s3ScanBucket: testBucket
    });
    await scanStorage.ensureBucket();

    scanReader = new S3ScanReader({
        ...baseConfig,
        s3ScanBucket: testBucket
    });
});

after(async () => {
    const s3Cleanup = new S3Client({
        endpoint: baseConfig.s3Endpoint,
        region: baseConfig.s3Region,
        forcePathStyle: baseConfig.s3ForcePathStyle,
        credentials: {
            accessKeyId: baseConfig.s3AccessKeyId,
            secretAccessKey: baseConfig.s3SecretAccessKey
        }
    });
    try {
        const listed = await s3Cleanup.send(new ListObjectsV2Command({ Bucket: testBucket }));
        for (const obj of listed.Contents ?? []) {
            if (obj.Key) {
                await s3Cleanup.send(new DeleteObjectCommand({ Bucket: testBucket, Key: obj.Key }));
            }
        }
        await s3Cleanup.send(new DeleteBucketCommand({ Bucket: testBucket }));
    } catch {
        // Ignore cleanup errors
    } finally {
        s3Cleanup.destroy();
    }

    scanStorage?.close();
    scanReader?.close();

    if (createdStreams.size > 0 && redisAdmin) {
        await redisAdmin.del(...createdStreams);
    }
    if (redisAdmin) {
        await closeRedisClient(redisAdmin);
    }
    if (pool) {
        await pool.end();
    }
});

test("5, 6 & 8. Deterministic scoring handles correct/incorrect/unattempted answers, retains answer-key & normalization versions, and preserves traceId", async () => {
    const examId = randomUUID();
    const answerSheetId = randomUUID();
    const candidateId = randomUUID();
    const rollNumber = "EXM-2026-0010";
    const traceId = `trace-${randomUUID()}`;

    await seedAnswerKey({
        examId,
        version: 1,
        normalizationVersion: "v1-norm",
        questions: [
            { questionNumber: 1, correctAnswer: "A", marksCorrect: 4, marksIncorrect: 1 },
            { questionNumber: 2, correctAnswer: "B", marksCorrect: 4, marksIncorrect: 1 },
            { questionNumber: 3, correctAnswer: "C", marksCorrect: 4, marksIncorrect: 1 }
        ]
    });

    const storageKey = await uploadSimulatedScan({
        examId,
        answerSheetId,
        rollNumber,
        answers: [
            { questionNumber: 1, rawAnswer: " a " }, // normalized -> A (correct: +4)
            { questionNumber: 2, rawAnswer: "D" }, // incorrect: -1
            { questionNumber: 3, rawAnswer: "N/A" } // normalized -> null (unattempted: 0)
        ]
    });

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const group = `group-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new ScoringWorker({
        pool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-worker-ok"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId,
                    examId,
                    candidateId,
                    rollNumber,
                    storageKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.processedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        // Publish a newer v2 key AFTER scoring to confirm historical score retains v1 & v1-norm
        await pool.query(
            `UPDATE "evaluation"."AnswerKeyVersion" SET "status" = 'SUPERSEDED'::"evaluation"."AnswerKeyStatus" WHERE "examId" = $1`,
            [examId]
        );
        await seedAnswerKey({
            examId,
            version: 2,
            normalizationVersion: "v2-norm",
            questions: [{ questionNumber: 1, correctAnswer: "D", marksCorrect: 10, marksIncorrect: 0 }]
        });

        const scoreRes = await pool.query<{
            rawScore: number;
            netScore: number;
            maxScore: number;
            correctCount: number;
            incorrectCount: number;
            unattemptedCount: number;
            answerKeyVersionNumber: number;
            normalizationVersion: string;
            traceId: string;
        }>(
            `SELECT "rawScore", "netScore", "maxScore", "correctCount", "incorrectCount", "unattemptedCount", "answerKeyVersionNumber", "normalizationVersion", "traceId"
             FROM "evaluation"."AnswerSheetScore"
             WHERE "answerSheetId" = $1`,
            [answerSheetId]
        );
        assert.equal(scoreRes.rowCount, 1);
        const score = scoreRes.rows[0]!;
        assert.equal(score.rawScore, 3); // 4 - 1 + 0
        assert.equal(score.netScore, 3);
        assert.equal(score.maxScore, 12);
        assert.equal(score.correctCount, 1);
        assert.equal(score.incorrectCount, 1);
        assert.equal(score.unattemptedCount, 1);
        assert.equal(score.answerKeyVersionNumber, 1);
        assert.equal(score.normalizationVersion, "v1-norm");
        assert.equal(score.traceId, traceId);

        const outboxRes = await pool.query<{ eventType: string; traceId: string }>(
            `SELECT "eventType", "traceId" FROM "evaluation"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 1);
        assert.equal(outboxRes.rows[0]?.eventType, "AnswerSheetScored");
    } finally {
        await worker.close();
    }
});

test("7. Duplicate AnswerSheetUploaded events do not double-score", async () => {
    const examId = randomUUID();
    const answerSheetId = randomUUID();
    const candidateId = randomUUID();
    const rollNumber = "EXM-2026-DUP";
    const traceId = `trace-${randomUUID()}`;

    await seedAnswerKey({
        examId,
        version: 1,
        questions: [{ questionNumber: 1, correctAnswer: "B", marksCorrect: 2, marksIncorrect: 0 }]
    });
    const storageKey = await uploadSimulatedScan({
        examId,
        answerSheetId,
        rollNumber,
        answers: [{ questionNumber: 1, rawAnswer: "B" }]
    });

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const group = `group-${randomUUID()}`;
    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new ScoringWorker({
        pool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-dup"
        }
    });

    try {
        await worker.init();
        const evt = createEvent({
            eventType: "AnswerSheetUploaded",
            traceId,
            payload: {
                answerSheetId,
                examId,
                candidateId,
                rollNumber,
                storageKey,
                uploadedAt: new Date().toISOString()
            }
        });

        await publisher.publish(evt, { stream });
        await publisher.publish(evt, { stream });
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId,
                    examId,
                    candidateId,
                    rollNumber,
                    storageKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.acknowledgedCount, 3);

        const scores = await pool.query(
            `SELECT "id" FROM "evaluation"."AnswerSheetScore" WHERE "answerSheetId" = $1`,
            [answerSheetId]
        );
        assert.equal(scores.rowCount, 1);

        const outbox = await pool.query(
            `SELECT "id" FROM "evaluation"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outbox.rowCount, 1);
    } finally {
        await worker.close();
    }
});

test("9 & 11. Transient storage failure leaves message pending; worker restart recovers via XAUTOCLAIM", async () => {
    const examId = randomUUID();
    const answerSheetId = randomUUID();
    const candidateId = randomUUID();
    const rollNumber = "EXM-2026-RETRY";
    const traceId = `trace-${randomUUID()}`;

    await seedAnswerKey({
        examId,
        version: 1,
        questions: [{ questionNumber: 1, correctAnswer: "C", marksCorrect: 5, marksIncorrect: 0 }]
    });
    const storageKey = await uploadSimulatedScan({
        examId,
        answerSheetId,
        rollNumber,
        answers: [{ questionNumber: 1, rawAnswer: "C" }]
    });

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const group = `group-${randomUUID()}`;

    const failingReader: ScanReaderPort = {
        bucket: testBucket,
        close: () => {},
        async getScanBuffer() {
            throw new Error("Transient MinIO connection reset");
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker1 = new ScoringWorker({
        pool,
        scanReader: failingReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-crash-1"
        }
    });

    try {
        await worker1.init();
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId,
                    examId,
                    candidateId,
                    rollNumber,
                    storageKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const failedBatch = await worker1.readNewBatch();
        assert.equal(failedBatch.failedCount, 1);
        assert.equal(failedBatch.acknowledgedCount, 0);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 1);
    } finally {
        await worker1.close();
    }

    // Worker 2 starts and recovers pending message with XAUTOCLAIM
    const worker2 = new ScoringWorker({
        pool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-crash-2"
        }
    });

    try {
        await worker2.init();
        const recovery = await worker2.recoverPendingMessages(0);
        assert.equal(recovery.claimedCount, 1);
        assert.equal(recovery.claimedAcknowledgedCount, 1);

        const pendingAfter = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfter[0], 0);

        const scoreRes = await pool.query<{ rawScore: number }>(
            `SELECT "rawScore" FROM "evaluation"."AnswerSheetScore" WHERE "answerSheetId" = $1`,
            [answerSheetId]
        );
        assert.equal(scoreRes.rowCount, 1);
        assert.equal(scoreRes.rows[0]?.rawScore, 5);
    } finally {
        await worker2.close();
    }
});

test("10. Database rollback does not acknowledge Redis message", async () => {
    const examId = randomUUID();
    const answerSheetId = randomUUID();
    const candidateId = randomUUID();
    const rollNumber = "EXM-2026-RB";
    const traceId = `trace-${randomUUID()}`;

    await seedAnswerKey({
        examId,
        version: 1,
        questions: [{ questionNumber: 1, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0 }]
    });
    const storageKey = await uploadSimulatedScan({
        examId,
        answerSheetId,
        rollNumber,
        answers: [{ questionNumber: 1, rawAnswer: "A" }]
    });

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const group = `group-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new ScoringWorker({
        pool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-rb"
        },
        beforeTransactionCommit: async () => {
            throw new Error("Simulated DB rollback error");
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId,
                    examId,
                    candidateId,
                    rollNumber,
                    storageKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.failedCount, 1);
        assert.equal(batch.acknowledgedCount, 0);

        const scores = await pool.query(
            `SELECT "id" FROM "evaluation"."AnswerSheetScore" WHERE "answerSheetId" = $1`,
            [answerSheetId]
        );
        assert.equal(scores.rowCount, 0);

        const outbox = await pool.query(
            `SELECT "id" FROM "evaluation"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outbox.rowCount, 0);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 1);
    } finally {
        await worker.close();
    }
});

test("14. Malformed envelopes and invalid scans are routed to the DLQ and not left pending forever", async () => {
    const examId = randomUUID();
    const answerSheetId = randomUUID();
    const candidateId = randomUUID();
    const rollNumber = "EXM-2026-DLQ";
    const traceId = `trace-${randomUUID()}`;

    await seedAnswerKey({
        examId,
        version: 1,
        questions: [{ questionNumber: 1, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0 }]
    });

    // Upload a corrupt non-PDF/non-JSON scan file directly to MinIO
    const s3Direct = new S3Client({
        endpoint: baseConfig.s3Endpoint,
        region: baseConfig.s3Region,
        forcePathStyle: baseConfig.s3ForcePathStyle,
        credentials: {
            accessKeyId: baseConfig.s3AccessKeyId,
            secretAccessKey: baseConfig.s3SecretAccessKey
        }
    });
    const badKey = `scans/${examId}/${answerSheetId}-corrupt.bin`;
    await s3Direct.send(
        new PutObjectCommand({
            Bucket: testBucket,
            Key: badKey,
            Body: Buffer.from("CORRUPT_UNREADABLE_BYTES")
        })
    );
    s3Direct.destroy();

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const dlqStream = `${stream}:dlq`;
    const group = `group-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new ScoringWorker({
        pool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            consumerGroup: group,
            consumerName: "scoring-dlq"
        }
    });

    try {
        await worker.init();

        // 1) Malformed Redis message
        await redisAdmin.xadd(stream, "*", "envelope", "{bad-json");

        // 2) Valid envelope pointing to corrupt scan file
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId,
                    examId,
                    candidateId,
                    rollNumber,
                    storageKey: badKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.receivedCount, 2);
        assert.equal(batch.malformedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        const dlqLen = await redisAdmin.xlen(dlqStream);
        assert.equal(dlqLen, 2);

        const pendingAfter = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfter[0], 0);
    } finally {
        await worker.close();
    }
});
