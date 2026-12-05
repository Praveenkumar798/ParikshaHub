import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher
} from "@parikshahub/shared";
import { createEvaluationApp } from "../../services/evaluation-service/dist/app.js";
import { createPrismaClient as createEvalPrisma } from "../../services/evaluation-service/dist/lib/prisma.js";
import { createScanningHubApp } from "../../simulators/scanning-hub/dist/app.js";
import { ScanOutboxPublisher } from "../../simulators/scanning-hub/dist/outbox.js";
import { S3ScanStorage } from "../../simulators/scanning-hub/dist/storage.js";
import { S3ScanReader } from "../../workers/scoring-worker/dist/storage.js";
import { ScoringWorker } from "../../workers/scoring-worker/dist/worker.js";
import {
    cleanupMinioBucket,
    cleanupRedisKeys,
    getS3CredentialsFromEnv,
    resetTestDatabase,
    startEphemeralServer,
    type TestDbUrls
} from "./helpers/env.js";

export async function runScenario7(urls: TestDbUrls): Promise<string> {
    await resetTestDatabase(urls);

    const evalPrisma = createEvalPrisma(urls.evaluationUrl);
    const scanPool = new Pool({ connectionString: urls.scanningUrl });
    const scorePool = new Pool({ connectionString: urls.evaluationUrl });
    const redisAdmin = createRedisClient();

    const s3Creds = getS3CredentialsFromEnv();
    const testBucket = `parikshahub-s7-test-${randomUUID().slice(0, 8)}`;
    const storage = new S3ScanStorage({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: testBucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });
    const scanReader = new S3ScanReader({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: testBucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });

    const streamPrefix = `e2e:s7:${randomUUID()}:`;
    const stream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    const dlqStream = `${stream}:dlq`;
    const createdKeys = [stream, dlqStream];

    const evalServer = await startEphemeralServer(createEvaluationApp({ prisma: evalPrisma }));
    const scanApp = createScanningHubApp({
        pool: scanPool,
        storage,
        config: {
            databaseUrl: urls.scanningUrl,
            schemaName: "scanning",
            s3ScanBucket: testBucket,
            delayMs: 5
        }
    });
    const scanServer = await startEphemeralServer(scanApp.app);

    const outbox = new ScanOutboxPublisher({
        pool: scanPool,
        schemaName: "scanning",
        publisher: new RedisEventPublisher({ client: redisAdmin, streamPrefix }),
        streamPrefix
    });

    const worker = new ScoringWorker({
        pool: scorePool,
        scanReader,
        streamPrefix,
        config: {
            databaseUrl: urls.evaluationUrl,
            schemaName: "evaluation",
            s3ScanBucket: testBucket,
            s3AccessKeyId: s3Creds.accessKeyId,
            s3SecretAccessKey: s3Creds.secretAccessKey,
            consumerGroup: `s7-group-${randomUUID()}`,
            consumerName: "s7-scoring-worker"
        }
    });

    const examId = randomUUID();
    const traceId = `trace-s7-${randomUUID()}`;

    try {
        await storage.ensureBucket();
        await worker.init();

        // Publish Answer Key v1
        const akRes = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                isFinal: true,
                normalizationVersion: "v1",
                questions: [
                    { questionNumber: 1, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
                    { questionNumber: 2, correctAnswer: "B", marksCorrect: 1, marksIncorrect: 0.25 }
                ]
            })
        });
        assert.equal(akRes.status, 201);

        // Hub A: upload breaks halfway (simulated failure), then resumes safely
        const hubAAppId = randomUUID();
        const hubACandId = randomUUID();
        const hubAAllocId = randomUUID();
        const hubAIdem = `s7-hubA-${randomUUID()}`;

        const interruptedRes = await fetch(`${scanServer.baseUrl}/api/scans`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-trace-id": traceId },
            body: JSON.stringify({
                examId,
                applicationId: hubAAppId,
                candidateId: hubACandId,
                allocationId: hubAAllocId,
                rollNumber: "S7-HUBA-0001",
                idempotencyKey: hubAIdem,
                simulatedOutcome: "FAIL"
            })
        });
        assert.equal(interruptedRes.status, 503);

        // Partial/failed upload must NOT create DB or MinIO records
        const partialCheck = await scanPool.query(
            `SELECT "id" FROM "scanning"."ScanSubmission" WHERE "idempotencyKey" = $1`,
            [hubAIdem]
        );
        assert.equal(partialCheck.rowCount, 0);
        assert.equal(await storage.headObject(`scans/${examId}/${hubAAllocId}.pdf`), false);

        // Hub A resumes with complete upload
        const resumedRes = await fetch(`${scanServer.baseUrl}/api/scans`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-trace-id": traceId },
            body: JSON.stringify({
                examId,
                applicationId: hubAAppId,
                candidateId: hubACandId,
                allocationId: hubAAllocId,
                rollNumber: "S7-HUBA-0001",
                idempotencyKey: hubAIdem,
                answers: [
                    { questionNumber: 1, rawAnswer: "A" },
                    { questionNumber: 2, rawAnswer: "B" }
                ]
            })
        });
        assert.equal(resumedRes.status, 201);

        // Hub B submits a batch of 2 sheets TWICE (duplicate batch upload)
        const hubBBatch = [0, 1].map((idx) => ({
            examId,
            applicationId: randomUUID(),
            candidateId: randomUUID(),
            allocationId: randomUUID(),
            rollNumber: `S7-HUBB-000${idx + 1}`,
            idempotencyKey: `s7-hubB-${idx}-${randomUUID()}`,
            answers: [
                { questionNumber: 1, rawAnswer: "A" },
                { questionNumber: 2, rawAnswer: idx === 0 ? "B" : "C" }
            ]
        }));

        for (const sheet of hubBBatch) {
            const first = await fetch(`${scanServer.baseUrl}/api/scans`, {
                method: "POST",
                headers: { "content-type": "application/json", "x-trace-id": traceId },
                body: JSON.stringify(sheet)
            });
            assert.equal(first.status, 201);
        }

        for (const sheet of hubBBatch) {
            const dup = await fetch(`${scanServer.baseUrl}/api/scans`, {
                method: "POST",
                headers: { "content-type": "application/json", "x-trace-id": traceId },
                body: JSON.stringify(sheet)
            });
            assert.equal(dup.status, 200);
            const dupJson = (await dup.json()) as { idempotent: boolean };
            assert.equal(dupJson.idempotent, true);
        }

        // Verify total ScanSubmissions and OutboxEvents == 3 (1 Hub A + 2 Hub B)
        const subCount = await scanPool.query(
            `SELECT "id" FROM "scanning"."ScanSubmission" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(subCount.rowCount, 3);

        // Publish outbox -> 3 AnswerSheetUploaded events
        const published = await outbox.publishPendingBatch();
        assert.equal(published.publishedCount, 3);

        // Also inject 1 corrupt scan directly to verify corrupt upload goes to DLQ without blocking valid sheets
        const s3Direct = new S3Client({
            endpoint: s3Creds.endpoint,
            region: s3Creds.region,
            forcePathStyle: s3Creds.forcePathStyle,
            credentials: { accessKeyId: s3Creds.accessKeyId, secretAccessKey: s3Creds.secretAccessKey }
        });
        const corruptKey = `scans/${examId}/corrupt-sheet.bin`;
        await s3Direct.send(
            new PutObjectCommand({ Bucket: testBucket, Key: corruptKey, Body: Buffer.from("CORRUPT") })
        );
        s3Direct.destroy();

        const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
        await publisher.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId,
                payload: {
                    answerSheetId: randomUUID(),
                    examId,
                    candidateId: randomUUID(),
                    rollNumber: "S7-CORRUPT-9999",
                    storageKey: corruptKey,
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const scoredBatch = await worker.readNewBatch(10, 0);
        assert.equal(scoredBatch.receivedCount, 4);
        assert.equal(scoredBatch.processedCount, 3);
        assert.equal(scoredBatch.deadLetteredCount, 1);
        assert.equal(scoredBatch.acknowledgedCount, 4);

        const scoresCount = await evalPrisma.answerSheetScore.count({ where: { examId } });
        assert.equal(scoresCount, 3);

        const dlqLen = await redisAdmin.xlen(dlqStream);
        assert.equal(dlqLen, 1);

        return `Interrupted Hub A resumed safely (0 partial artifacts), Hub B duplicate batch idempotent (3 scans/3 outbox events), 3/3 valid sheets scored + 1 corrupt scan isolated to DLQ`;
    } finally {
        await worker.close();
        await outbox.close();
        await scanServer.close();
        await evalServer.close();
        storage.close();
        scanReader.close();
        await cleanupMinioBucket(testBucket);
        await cleanupRedisKeys(createdKeys);
        await closeRedisClient(redisAdmin);
        await scanPool.end();
        await scorePool.end();
        await evalPrisma.$disconnect();
    }
}
