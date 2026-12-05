import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, test } from "node:test";
import "dotenv/config";
import { DeleteObjectCommand, DeleteBucketCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { Pool } from "pg";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher
} from "@parikshahub/shared";
import { getAdmitCardWorkerConfigFromEnv } from "../src/config.js";
import { S3ObjectStorage, type ObjectStoragePort, type PutPdfObjectParams } from "../src/storage.js";
import { AdmitCardWorker } from "../src/worker.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "examination");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env to derive isolated test database");
const testDatabaseUrl = process.env["TEST_EXAM_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

const baseConfig = getAdmitCardWorkerConfigFromEnv(process.env, {
    databaseUrl: testDatabaseUrl
});
const testBucket = `parikshahub-admit-cards-test-${randomUUID().slice(0, 8)}`;

let pool: Pool;
let redisAdmin: ReturnType<typeof createRedisClient>;
let storage: S3ObjectStorage;
const createdStreams = new Set<string>();

function makeStreamPrefix(): string {
    const prefix = `test:ac:${randomUUID()}:`;
    createdStreams.add(getStreamForEvent("AdmitCardGenerationRequested", prefix));
    createdStreams.add(`${getStreamForEvent("AdmitCardGenerationRequested", prefix)}:dlq`);
    return prefix;
}

async function seedAllocatedCandidate(options: {
    allocationStatus?: "ALLOCATED" | "CANCELLED";
    candidateFullName?: string;
} = {}): Promise<{
    examId: string;
    examCode: string;
    examTitle: string;
    centreId: string;
    centreCode: string;
    centreName: string;
    centreAddress: string;
    allocationId: string;
    applicationId: string;
    candidateId: string;
    candidateFullName: string;
    rollNumber: string;
}> {
    const examId = randomUUID();
    const examCode = `EXM-${randomUUID().slice(0, 6).toUpperCase()}`;
    const examTitle = `State Civil Services Prelims ${examCode}`;
    const centreId = randomUUID();
    const centreCode = "PUNE-01";
    const centreName = "Fergusson College Main Hall";
    const centreAddress = "FC Road, Shivajinagar";
    const allocationId = randomUUID();
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    const candidateFullName = options.candidateFullName ?? "Ananya Kulkarni";
    const rollNumber = `${examCode}-${centreCode}-0001`;
    const allocationStatus = options.allocationStatus ?? "ALLOCATED";

    await pool.query(
        `INSERT INTO "public"."Candidate" ("id", "fullName", "email", "phone", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, NOW(), NOW())`,
        [candidateId, candidateFullName, `cand-${candidateId}@parikshahub.in`, "9876543210"]
    );

    await pool.query(
        `INSERT INTO "examination"."Exam" ("id", "code", "title", "scheduledDate", "shiftCount", "status", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, 2, 'SCHEDULED'::"examination"."ExamStatus", NOW(), NOW())`,
        [examId, examCode, examTitle, new Date("2026-12-27T09:00:00.000Z")]
    );

    await pool.query(
        `INSERT INTO "examination"."ExamCentre" ("id", "examId", "code", "name", "city", "address", "capacity", "allocatedCount", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, 'Pune', $5, 100, 1, NOW(), NOW())`,
        [centreId, examId, centreCode, centreName, centreAddress]
    );

    await pool.query(
        `INSERT INTO "examination"."SeatAllocation"
            ("id", "examId", "centreId", "applicationId", "candidateId", "paymentId", "seatNumber", "rollNumber", "status", "allocatedAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8::"examination"."AllocationStatus", NOW(), NOW(), NOW())`,
        [allocationId, examId, centreId, applicationId, candidateId, randomUUID(), rollNumber, allocationStatus]
    );

    return {
        examId,
        examCode,
        examTitle,
        centreId,
        centreCode,
        centreName,
        centreAddress,
        allocationId,
        applicationId,
        candidateId,
        candidateFullName,
        rollNumber
    };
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

    const examServiceDir = path.resolve(process.cwd(), "../../services/examination-service");
    const appServiceDir = path.resolve(process.cwd(), "../../services/application-service");

    const setupPool = new Pool({ connectionString: testDatabaseUrl });
    try {
        await setupPool.query('CREATE SCHEMA IF NOT EXISTS "examination"');
    } finally {
        await setupPool.end();
    }

    // Ensure both public and examination schemas are migrated on parikshahub_test
    const appTestUrl = new URL(testDatabaseUrl);
    appTestUrl.searchParams.set("schema", "public");
    execFileSync(process.execPath, [path.join(appServiceDir, "node_modules/prisma/build/index.js"), "migrate", "deploy"], {
        cwd: appServiceDir,
        env: { ...process.env, DATABASE_URL: appTestUrl.toString() },
        stdio: "pipe"
    });

    execFileSync(process.execPath, [path.join(examServiceDir, "node_modules/prisma/build/index.js"), "migrate", "deploy"], {
        cwd: examServiceDir,
        env: { ...process.env, DATABASE_URL: testDatabaseUrl },
        stdio: "pipe"
    });

    pool = new Pool({ connectionString: testDatabaseUrl });
    await pool.query(
        'TRUNCATE TABLE "examination"."AdmitCard", "examination"."ProcessedEvent", "examination"."OutboxEvent", "examination"."SeatAllocation", "examination"."ExamCentre", "examination"."Exam", "public"."Candidate" CASCADE'
    );

    redisAdmin = createRedisClient();

    storage = new S3ObjectStorage({
        ...baseConfig,
        s3Bucket: testBucket
    });
    await storage.ensureBucket();
});

after(async () => {
    // Clean up test objects and temporary test bucket in MinIO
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
        // Ignore cleanup errors if bucket wasn't created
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
    if (pool) {
        await pool.end();
    }
});

test("1, 2, 3, 4 & 10. Generates valid PDF with candidate/exam/seat details, uploads to MinIO, persists AdmitCard + OutboxEvent, and preserves traceId", async () => {
    const seeded = await seedAllocatedCandidate({ candidateFullName: "Vikramaditya Deshpande" });
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AdmitCardWorker({
        pool,
        storage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-success"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId,
                payload: {
                    requestId: randomUUID(),
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    centerCode: seeded.centreCode,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.receivedCount, 1);
        assert.equal(batch.processedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        // 4. Verify AdmitCard DB record
        const cardRes = await pool.query<{
            id: string;
            admitCardNumber: string;
            allocationId: string;
            storageBucket: string;
            storageKey: string;
            fileSizeBytes: number;
            checksumSha256: string;
            status: string;
            traceId: string;
        }>(
            `SELECT "id", "admitCardNumber", "allocationId", "storageBucket", "storageKey", "fileSizeBytes", "checksumSha256", "status", "traceId"
             FROM "examination"."AdmitCard"
             WHERE "allocationId" = $1`,
            [seeded.allocationId]
        );
        assert.equal(cardRes.rowCount, 1);
        const card = cardRes.rows[0];
        assert.ok(card);
        assert.equal(card.admitCardNumber, `AC-${seeded.rollNumber}`);
        assert.equal(card.storageBucket, testBucket);
        assert.equal(card.status, "GENERATED");
        assert.equal(card.traceId, traceId);

        // 1, 2 & 3. Verify uploaded PDF object in MinIO and its contents
        assert.equal(await storage.headObject(card.storageKey), true);
        const downloaded = await storage.getObjectBuffer(card.storageKey);
        assert.equal(downloaded.length, card.fileSizeBytes);
        assert.equal(createHash("sha256").update(downloaded).digest("hex"), card.checksumSha256);

        const rawPdf = downloaded.toString("latin1");
        assert.ok(rawPdf.startsWith("%PDF-"));
        assert.ok(rawPdf.includes("%%EOF"));

        const extractedText = [...rawPdf.matchAll(/<([0-9a-fA-F]+)>/g)]
            .map((match) => Buffer.from(match[1]!, "hex").toString("latin1"))
            .join("");

        assert.ok(extractedText.includes(seeded.candidateFullName));
        assert.ok(extractedText.includes(seeded.applicationId));
        assert.ok(extractedText.includes(seeded.examTitle));
        assert.ok(extractedText.includes(seeded.examCode));
        assert.ok(extractedText.includes(seeded.rollNumber));
        assert.ok(extractedText.includes(seeded.centreName));
        assert.ok(extractedText.includes(seeded.centreAddress));
        assert.ok(extractedText.includes(card.admitCardNumber));

        // 10. Verify AdmitCardGenerated OutboxEvent preserves traceId
        const outboxRes = await pool.query<{
            eventType: string;
            traceId: string;
            payload: { admitCardId: string; storageKey: string; rollNumber: string };
        }>(`SELECT "eventType", "traceId", "payload" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`, [
            traceId
        ]);
        assert.equal(outboxRes.rowCount, 1);
        assert.equal(outboxRes.rows[0]?.eventType, "AdmitCardGenerated");
        assert.equal(outboxRes.rows[0]?.traceId, traceId);
        assert.equal(outboxRes.rows[0]?.payload.admitCardId, card.id);
        assert.equal(outboxRes.rows[0]?.payload.storageKey, card.storageKey);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 0);
    } finally {
        await worker.close();
    }
});

test("5. Duplicate AdmitCardGenerationRequested events do not create another admit card or upload another PDF", async () => {
    const seeded = await seedAllocatedCandidate();
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    let putCount = 0;
    const countingStorage: ObjectStoragePort = {
        bucket: testBucket,
        ensureBucket: () => storage.ensureBucket(),
        headObject: (k) => storage.headObject(k),
        getObjectBuffer: (k) => storage.getObjectBuffer(k),
        close: () => {},
        async putPdfObject(params: PutPdfObjectParams) {
            putCount += 1;
            return storage.putPdfObject(params);
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AdmitCardWorker({
        pool,
        storage: countingStorage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-dup"
        }
    });

    try {
        await worker.init();
        const evt1 = createEvent({
            eventType: "AdmitCardGenerationRequested",
            traceId,
            payload: {
                requestId: randomUUID(),
                applicationId: seeded.applicationId,
                candidateId: seeded.candidateId,
                examId: seeded.examId,
                centerCode: seeded.centreCode,
                requestedAt: new Date().toISOString()
            }
        });

        await publisher.publish(evt1, { stream });
        await publisher.publish(evt1, { stream });
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId,
                payload: {
                    requestId: randomUUID(),
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    centerCode: seeded.centreCode,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.receivedCount, 3);
        assert.equal(batch.acknowledgedCount, 3);
        assert.equal(putCount, 1);

        const cardsRes = await pool.query(
            `SELECT "id" FROM "examination"."AdmitCard" WHERE "allocationId" = $1`,
            [seeded.allocationId]
        );
        assert.equal(cardsRes.rowCount, 1);

        const outboxRes = await pool.query(
            `SELECT "id" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 1);
    } finally {
        await worker.close();
    }
});

test("6. Invalid or cancelled allocation is rejected without creating PDF or DB records", async () => {
    const cancelled = await seedAllocatedCandidate({ allocationStatus: "CANCELLED" });
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `group-${randomUUID()}`;

    let putCount = 0;
    const trackingStorage: ObjectStoragePort = {
        bucket: testBucket,
        ensureBucket: () => storage.ensureBucket(),
        headObject: (k) => storage.headObject(k),
        getObjectBuffer: (k) => storage.getObjectBuffer(k),
        close: () => {},
        async putPdfObject(params: PutPdfObjectParams) {
            putCount += 1;
            return storage.putPdfObject(params);
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AdmitCardWorker({
        pool,
        storage: trackingStorage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-invalid"
        }
    });

    try {
        await worker.init();

        // 1) Cancelled allocation
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId: `trace-${randomUUID()}`,
                payload: {
                    requestId: randomUUID(),
                    applicationId: cancelled.applicationId,
                    candidateId: cancelled.candidateId,
                    examId: cancelled.examId,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        // 2) Missing allocation
        const missingAppId = randomUUID();
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId: `trace-${randomUUID()}`,
                payload: {
                    requestId: randomUUID(),
                    applicationId: missingAppId,
                    candidateId: randomUUID(),
                    examId: cancelled.examId,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.receivedCount, 2);
        assert.equal(batch.deadLetteredCount, 2);
        assert.equal(batch.acknowledgedCount, 2);
        assert.equal(putCount, 0);

        const dlqLen = await redisAdmin.xlen(`${stream}:dlq`);
        assert.equal(dlqLen, 2);

        const pendingAfter = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfter[0], 0);

        const cardsRes = await pool.query(
            `SELECT "id" FROM "examination"."AdmitCard" WHERE "examId" = $1`,
            [cancelled.examId]
        );
        assert.equal(cardsRes.rowCount, 0);
    } finally {
        await worker.close();
    }
});

test("7 & 9. Storage failure leaves message retryable and worker restart recovers pending messages", async () => {
    const seeded = await seedAllocatedCandidate();
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const failingStorage: ObjectStoragePort = {
        bucket: testBucket,
        ensureBucket: async () => {},
        headObject: async () => false,
        getObjectBuffer: async () => Buffer.alloc(0),
        close: () => {},
        async putPdfObject() {
            throw new Error("Simulated MinIO outage");
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });

    const workerBeforeCrash = new AdmitCardWorker({
        pool,
        storage: failingStorage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-crash-1"
        }
    });

    try {
        await workerBeforeCrash.init();
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId,
                payload: {
                    requestId: randomUUID(),
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const firstBatch = await workerBeforeCrash.readNewBatch();
        assert.equal(firstBatch.failedCount, 1);
        assert.equal(firstBatch.acknowledgedCount, 0);

        const pendingBeforeRestart = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingBeforeRestart[0], 1);

        const cardsBeforeRestart = await pool.query(
            `SELECT "id" FROM "examination"."AdmitCard" WHERE "allocationId" = $1`,
            [seeded.allocationId]
        );
        assert.equal(cardsBeforeRestart.rowCount, 0);
    } finally {
        await workerBeforeCrash.close();
    }

    // Worker restarts with healthy MinIO storage and claims stale pending message
    const workerAfterRestart = new AdmitCardWorker({
        pool,
        storage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-crash-2"
        }
    });

    try {
        await workerAfterRestart.init();
        const recovery = await workerAfterRestart.recoverPendingMessages(0);
        assert.equal(recovery.claimedCount, 1);
        assert.equal(recovery.claimedAcknowledgedCount, 1);
        assert.equal(recovery.claimedFailedCount, 0);

        const pendingAfterRestart = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfterRestart[0], 0);

        const cardRes = await pool.query<{ storageKey: string }>(
            `SELECT "storageKey" FROM "examination"."AdmitCard" WHERE "allocationId" = $1`,
            [seeded.allocationId]
        );
        assert.equal(cardRes.rowCount, 1);
        assert.equal(await storage.headObject(cardRes.rows[0]!.storageKey), true);
    } finally {
        await workerAfterRestart.close();
    }
});

test("8. Database failure rolls back AdmitCard + OutboxEvent atomically and does not acknowledge event", async () => {
    const seeded = await seedAllocatedCandidate();
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AdmitCardWorker({
        pool,
        storage,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            s3Bucket: testBucket,
            s3AccessKeyId: baseConfig.s3AccessKeyId,
            s3SecretAccessKey: baseConfig.s3SecretAccessKey,
            applicationServiceUrl: "",
            consumerGroup: group,
            consumerName: "ac-worker-db-fail"
        },
        beforeTransactionCommit: async () => {
            throw new Error("Simulated DB commit failure");
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId,
                payload: {
                    requestId: randomUUID(),
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.failedCount, 1);
        assert.equal(batch.acknowledgedCount, 0);

        const cardRes = await pool.query(
            `SELECT "id" FROM "examination"."AdmitCard" WHERE "allocationId" = $1`,
            [seeded.allocationId]
        );
        assert.equal(cardRes.rowCount, 0);

        const outboxRes = await pool.query(
            `SELECT "id" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 0);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 1);
    } finally {
        await worker.close();
    }
});
