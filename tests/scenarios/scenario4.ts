import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher
} from "@parikshahub/shared";
import { S3ObjectStorage } from "../../workers/admit-card-worker/dist/storage.js";
import { AdmitCardWorker } from "../../workers/admit-card-worker/dist/worker.js";
import {
    cleanupMinioBucket,
    cleanupRedisKeys,
    getS3CredentialsFromEnv,
    resetTestDatabase,
    type TestDbUrls
} from "./helpers/env.js";

export async function runScenario4(urls: TestDbUrls): Promise<string> {
    await resetTestDatabase(urls);

    const candidateCount = Number.parseInt(process.env["SCENARIO4_CANDIDATES"] ?? "12", 10);
    assert.ok(candidateCount >= 4, "SCENARIO4_CANDIDATES must be >= 4");

    const pool = new Pool({ connectionString: urls.examinationUrl });
    const redisAdmin = createRedisClient();
    const s3Creds = getS3CredentialsFromEnv();
    const testBucket = `parikshahub-s4-test-${randomUUID().slice(0, 8)}`;
    const storage = new S3ObjectStorage({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3Bucket: testBucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });

    const streamPrefix = `e2e:s4:${randomUUID()}:`;
    const stream = getStreamForEvent("AdmitCardGenerationRequested", streamPrefix);
    const group = `s4-group-${randomUUID()}`;
    const createdKeys = [stream, `${stream}:dlq`];

    const examId = randomUUID();
    const examCode = `SC4-${randomUUID().slice(0, 6).toUpperCase()}`;
    const centreId = randomUUID();
    const centreCode = "PUN-01";
    const batchTraceId = `trace-s4-${randomUUID()}`;

    try {
        await storage.ensureBucket();

        await pool.query(
            `INSERT INTO "examination"."Exam" ("id", "code", "title", "scheduledDate", "shiftCount", "status", "createdAt", "updatedAt")
             VALUES ($1, $2, 'Scaled-Down Admit Card Crash Recovery Exam', $3, 2, 'SCHEDULED'::"examination"."ExamStatus", NOW(), NOW())`,
            [examId, examCode, new Date("2026-12-29T09:00:00.000Z")]
        );
        await pool.query(
            `INSERT INTO "examination"."ExamCentre" ("id", "examId", "code", "name", "city", "district", "address", "accessibilitySupported", "capacity", "allocatedCount", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, 'Fergusson College', 'Pune', 'PUNE', 'FC Road', true, $4, $5, NOW(), NOW())`,
            [centreId, examId, centreCode, candidateCount + 10, candidateCount]
        );

        const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
        const allocations: Array<{ applicationId: string; candidateId: string; allocationId: string }> = [];

        for (let i = 0; i < candidateCount; i += 1) {
            const candidateId = randomUUID();
            const applicationId = randomUUID();
            const allocationId = randomUUID();
            const seatNumber = i + 1;
            const rollNumber = `${examCode}-${centreCode}-${String(seatNumber).padStart(4, "0")}`;

            await pool.query(
                `INSERT INTO "public"."Candidate" ("id", "fullName", "email", "phone", "createdAt", "updatedAt")
                 VALUES ($1, $2, $3, $4, NOW(), NOW())`,
                [candidateId, `Candidate S4-${seatNumber}`, `s4-${candidateId}@parikshahub.test`, "9800000004"]
            );

            await pool.query(
                `INSERT INTO "examination"."SeatAllocation"
                    ("id", "examId", "centreId", "applicationId", "candidateId", "paymentId", "shiftNumber", "seatNumber", "rollNumber", "status", "allocatedAt", "createdAt", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, 'ALLOCATED'::"examination"."AllocationStatus", NOW(), NOW(), NOW())`,
                [allocationId, examId, centreId, applicationId, candidateId, randomUUID(), seatNumber, rollNumber]
            );

            allocations.push({ applicationId, candidateId, allocationId });

            await publisher.publish(
                createEvent({
                    eventType: "AdmitCardGenerationRequested",
                    traceId: batchTraceId,
                    payload: {
                        requestId: randomUUID(),
                        applicationId,
                        candidateId,
                        examId,
                        centerCode: centreCode,
                        requestedAt: new Date().toISOString()
                    }
                }),
                { stream }
            );
        }

        // Worker 1 processes half, then crashes mid-batch (including 1 failed/unacked pending message)
        const half = Math.floor(candidateCount / 2);
        const worker1 = new AdmitCardWorker({
            pool,
            storage,
            streamPrefix,
            config: {
                databaseUrl: urls.examinationUrl,
                schemaName: "examination",
                s3Bucket: testBucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                applicationServiceUrl: "",
                consumerGroup: group,
                consumerName: "s4-worker-crash"
            }
        });

        try {
            await worker1.init();
            const b1 = await worker1.readNewBatch(half, 0);
            assert.equal(b1.acknowledgedCount, half);
        } finally {
            // Simulate worker kill/shutdown halfway
            await worker1.close();
        }

        // Also inject a failing read by worker 1b that leaves 1 pending message in PEL before dying
        let failOnce = true;
        const worker1b = new AdmitCardWorker({
            pool,
            storage: {
                bucket: testBucket,
                ensureBucket: () => storage.ensureBucket(),
                headObject: (k) => storage.headObject(k),
                getObjectBuffer: (k) => storage.getObjectBuffer(k),
                close: () => {},
                async putPdfObject(params) {
                    if (failOnce) {
                        failOnce = false;
                        throw new Error("Simulated crash mid-upload");
                    }
                    return storage.putPdfObject(params);
                }
            },
            streamPrefix,
            config: {
                databaseUrl: urls.examinationUrl,
                schemaName: "examination",
                s3Bucket: testBucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                applicationServiceUrl: "",
                consumerGroup: group,
                consumerName: "s4-worker-aborted"
            }
        });

        try {
            await worker1b.init();
            const failedOne = await worker1b.readNewBatch(1, 0);
            assert.equal(failedOne.failedCount, 1);
        } finally {
            await worker1b.close();
        }

        // Worker 2 starts up, recovers stale pending message via XAUTOCLAIM, and drains remaining jobs
        const worker2 = new AdmitCardWorker({
            pool,
            storage,
            streamPrefix,
            config: {
                databaseUrl: urls.examinationUrl,
                schemaName: "examination",
                s3Bucket: testBucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                applicationServiceUrl: "",
                consumerGroup: group,
                consumerName: "s4-worker-restarted"
            }
        });

        try {
            await worker2.init();
            const recovery = await worker2.recoverPendingMessages(0);
            assert.equal(recovery.claimedCount, 1);
            assert.equal(recovery.claimedAcknowledgedCount, 1);

            const rest = await worker2.readNewBatch(candidateCount, 0);
            assert.equal(rest.acknowledgedCount, candidateCount - half - 1);
        } finally {
            await worker2.close();
        }

        // Verify all candidates have exactly 1 AdmitCard, 0 missing, 0 duplicates, and valid MinIO PDFs
        const cardsRes = await pool.query<{
            allocationId: string;
            storageKey: string;
            checksumSha256: string;
            traceId: string;
        }>(
            `SELECT "allocationId", "storageKey", "checksumSha256", "traceId"
             FROM "examination"."AdmitCard"
             WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(cardsRes.rowCount, candidateCount);
        const uniqueAllocIds = new Set(cardsRes.rows.map((r) => r.allocationId));
        assert.equal(uniqueAllocIds.size, candidateCount);

        for (const card of cardsRes.rows) {
            assert.equal(card.traceId, batchTraceId);
            const buf = await storage.getObjectBuffer(card.storageKey);
            assert.ok(buf.toString("latin1").startsWith("%PDF-"));
            assert.equal(createHash("sha256").update(buf).digest("hex"), card.checksumSha256);
        }

        const pendingSummary = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingSummary[0], 0);

        return `Scaled-down local run (${candidateCount} candidates; NOT a 9-lakh benchmark): worker killed after ${half} + 1 crashed mid-upload, restarted worker recovered all pending & remaining jobs -> ${candidateCount}/${candidateCount} unique PDFs in MinIO & DB, 0 pending`;
    } finally {
        storage.close();
        await cleanupMinioBucket(testBucket);
        await cleanupRedisKeys(createdKeys);
        await closeRedisClient(redisAdmin);
        await pool.end();
    }
}
