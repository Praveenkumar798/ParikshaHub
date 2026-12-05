import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import "dotenv/config";
import { DeleteBucketCommand, DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";
import {
    closeRedisClient,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher,
    RedisStreamConsumer,
    type ParikshaEvent
} from "@parikshahub/shared";
import { createScanningHubApp } from "../src/app.js";
import { getScanningHubConfigFromEnv } from "../src/config.js";
import { ensureScanningSchema, quoteIdent } from "../src/db.js";
import { ScanOutboxPublisher } from "../src/outbox.js";
import { S3ScanStorage } from "../src/storage.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "scanning");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env");
const testDatabaseUrl = process.env["TEST_SCAN_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

const baseConfig = getScanningHubConfigFromEnv(process.env, {
    databaseUrl: testDatabaseUrl
});
const testBucket = `parikshahub-scans-test-${randomUUID().slice(0, 8)}`;

let pool: Pool;
let storage: S3ScanStorage;
let server: Server;
let baseUrl: string;
let redisAdmin: ReturnType<typeof createRedisClient>;
const createdStreams = new Set<string>();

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

    pool = new Pool({ connectionString: testDatabaseUrl });
    await ensureScanningSchema(pool, "scanning");
    const s = quoteIdent("scanning");
    await pool.query(`TRUNCATE TABLE ${s}."OutboxEvent", ${s}."ScanSubmission" CASCADE`);

    storage = new S3ScanStorage({
        ...baseConfig,
        s3ScanBucket: testBucket
    });
    await storage.ensureBucket();

    const { app } = createScanningHubApp({
        pool,
        storage,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "scanning",
            s3ScanBucket: testBucket,
            delayMs: 5
        }
    });

    await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
            const addr = server.address() as AddressInfo;
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });

    redisAdmin = createRedisClient();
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

    storage?.close();
    if (createdStreams.size > 0 && redisAdmin) {
        await redisAdmin.del(...createdStreams);
    }
    if (redisAdmin) {
        await closeRedisClient(redisAdmin);
    }
    if (server) {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    }
    if (pool) {
        await pool.end();
    }
});

test("GET /health returns scanning hub status", async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as { success: boolean; service: string };
    assert.equal(json.success, true);
    assert.equal(json.service, "scanning-hub-simulator");
});

test("1. Scan submission stores PDF in MinIO with deterministic key and emits AnswerSheetUploaded via outbox", async () => {
    const examId = randomUUID();
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    const allocationId = randomUUID();
    const traceId = `trace-${randomUUID()}`;
    const idempotencyKey = `scan-idem-${randomUUID()}`;

    const res = await fetch(`${baseUrl}/api/scans`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "x-trace-id": traceId
        },
        body: JSON.stringify({
            examId,
            applicationId,
            candidateId,
            allocationId,
            rollNumber: "MPSC-PUNE-0001",
            idempotencyKey,
            scanMetadata: {
                scannerId: "SCANNER-HALL-1",
                dpi: 300,
                pageCount: 2
            },
            answers: [
                { questionNumber: 1, rawAnswer: " a " },
                { questionNumber: 2, rawAnswer: "B" }
            ]
        })
    });

    assert.equal(res.status, 201);
    const body = (await res.json()) as {
        success: boolean;
        idempotent: boolean;
        scanId: string;
        answerSheetId: string;
        storageKey: string;
        traceId: string;
    };
    assert.equal(body.success, true);
    assert.equal(body.idempotent, false);
    assert.equal(body.traceId, traceId);
    assert.equal(body.storageKey, `scans/${examId}/${allocationId}.pdf`);
    assert.equal(await storage.headObject(body.storageKey), true);

    const downloaded = await storage.getObjectBuffer(body.storageKey);
    assert.ok(downloaded.toString("latin1").startsWith("%PDF-"));
    assert.ok(downloaded.toString("latin1").includes("PARIKSHAHUB_SCAN_JSON:"));

    const streamPrefix = `test:scan:${randomUUID()}:`;
    const targetStream = getStreamForEvent("AnswerSheetUploaded", streamPrefix);
    createdStreams.add(targetStream);

    const outbox = new ScanOutboxPublisher({
        pool,
        schemaName: "scanning",
        publisher: new RedisEventPublisher({ client: redisAdmin, streamPrefix }),
        streamPrefix
    });

    const consumer = new RedisStreamConsumer({
        stream: targetStream,
        group: `group-${randomUUID()}`,
        consumerName: "scan-test-consumer"
    });

    try {
        await consumer.init();
        const published = await outbox.publishPendingBatch();
        assert.equal(published.publishedCount, 1);

        const received: ParikshaEvent[] = [];
        await consumer.readOnce((evt) => {
            received.push(evt);
        });
        assert.equal(received.length, 1);
        assert.equal(received[0]?.eventType, "AnswerSheetUploaded");
        assert.equal(received[0]?.traceId, traceId);
        if (received[0]?.eventType === "AnswerSheetUploaded") {
            assert.equal(received[0].payload.answerSheetId, body.answerSheetId);
            assert.equal(received[0].payload.storageKey, body.storageKey);
        }
    } finally {
        await consumer.close();
        await outbox.close();
    }
});

test("2. Duplicate scan submission with same idempotencyKey returns cached result and rejects conflicting target", async () => {
    const examId = randomUUID();
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    const allocationId = randomUUID();
    const idempotencyKey = `scan-dup-${randomUUID()}`;

    const firstRes = await fetch(`${baseUrl}/api/scans`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            examId,
            applicationId,
            candidateId,
            allocationId,
            rollNumber: "MPSC-PUNE-0002",
            idempotencyKey,
            answers: [{ questionNumber: 1, rawAnswer: "C" }]
        })
    });
    assert.equal(firstRes.status, 201);
    const first = (await firstRes.json()) as { scanId: string; answerSheetId: string };

    const replayRes = await fetch(`${baseUrl}/api/scans`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            examId,
            applicationId,
            candidateId,
            allocationId,
            rollNumber: "MPSC-PUNE-0002",
            idempotencyKey,
            answers: [{ questionNumber: 1, rawAnswer: "C" }]
        })
    });
    assert.equal(replayRes.status, 200);
    const replay = (await replayRes.json()) as {
        idempotent: boolean;
        scanId: string;
        answerSheetId: string;
    };
    assert.equal(replay.idempotent, true);
    assert.equal(replay.scanId, first.scanId);
    assert.equal(replay.answerSheetId, first.answerSheetId);

    const outboxCount = await pool.query(
        `SELECT "id" FROM "scanning"."OutboxEvent" WHERE "payload"->>'answerSheetId' = $1`,
        [first.answerSheetId]
    );
    assert.equal(outboxCount.rowCount, 1);

    const conflictRes = await fetch(`${baseUrl}/api/scans`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            examId,
            applicationId: randomUUID(),
            candidateId,
            allocationId: randomUUID(),
            rollNumber: "MPSC-PUNE-9999",
            idempotencyKey
        })
    });
    assert.equal(conflictRes.status, 409);
});
