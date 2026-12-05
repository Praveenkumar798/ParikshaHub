import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher
} from "@parikshahub/shared";
import { AllocationWorker } from "../src/worker.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "examination");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env to derive isolated test database");
const testDatabaseUrl = process.env["TEST_EXAM_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

let pool: Pool;
let redisAdmin: ReturnType<typeof createRedisClient>;
const createdStreams = new Set<string>();

function makeStreamPrefix(): string {
    const prefix = `test:alloc:${randomUUID()}:`;
    createdStreams.add(getStreamForEvent("PaymentCompleted", prefix));
    createdStreams.add(`${getStreamForEvent("PaymentCompleted", prefix)}:dlq`);
    return prefix;
}

async function seedExamWithCentres(
    centres: Array<{ code: string; name: string; city: string; capacity: number }>
): Promise<{ examId: string; examCode: string; centreIds: string[] }> {
    const examId = randomUUID();
    const examCode = `EXM-${randomUUID().slice(0, 6).toUpperCase()}`;

    await pool.query(
        `INSERT INTO "examination"."Exam" ("id", "code", "title", "scheduledDate", "shiftCount", "status", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, 1, 'SCHEDULED'::"examination"."ExamStatus", NOW(), NOW())`,
        [examId, examCode, `Exam ${examCode}`, new Date("2026-12-25T09:00:00.000Z")]
    );

    const centreIds: string[] = [];
    for (const c of centres) {
        const centreId = randomUUID();
        centreIds.push(centreId);
        await pool.query(
            `INSERT INTO "examination"."ExamCentre" ("id", "examId", "code", "name", "city", "capacity", "allocatedCount", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, 0, NOW(), NOW())`,
            [centreId, examId, c.code, c.name, c.city, c.capacity]
        );
    }

    return { examId, examCode, centreIds };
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
    const setupPool = new Pool({ connectionString: testDatabaseUrl });
    try {
        await setupPool.query('CREATE SCHEMA IF NOT EXISTS "examination"');
    } finally {
        await setupPool.end();
    }

    const prismaEntrypoint = path.join(examServiceDir, "node_modules/prisma/build/index.js");
    execFileSync(process.execPath, [prismaEntrypoint, "migrate", "deploy"], {
        cwd: examServiceDir,
        env: {
            ...process.env,
            DATABASE_URL: testDatabaseUrl
        },
        stdio: "pipe"
    });

    pool = new Pool({ connectionString: testDatabaseUrl });
    await pool.query(
        'TRUNCATE TABLE "examination"."AdmitCard", "examination"."ProcessedEvent", "examination"."OutboxEvent", "examination"."SeatAllocation", "examination"."ExamCentre", "examination"."Exam" CASCADE'
    );

    redisAdmin = createRedisClient();
});

after(async () => {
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

test("3 & 10. Successful payment triggers deterministic seat allocation, updates capacity, writes outbox event, and preserves traceId", async () => {
    const { examId, examCode } = await seedExamWithCentres([
        { code: "CENTRE-B", name: "Beta Centre", city: "Mumbai", capacity: 10 },
        { code: "CENTRE-A", name: "Alpha Centre", city: "Pune", capacity: 10 }
    ]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentCompleted", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;
    const applicationId = randomUUID();
    const candidateId = randomUUID();
    const paymentId = randomUUID();

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-worker-1"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId,
                payload: {
                    paymentId,
                    applicationId,
                    candidateId,
                    examId,
                    transactionRef: "PGW-SUCCESS-001",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.receivedCount, 1);
        assert.equal(batch.processedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        // Deterministic allocation picks CENTRE-A (lexicographically before CENTRE-B) seat #1
        const allocRes = await pool.query<{
            centreId: string;
            seatNumber: number;
            rollNumber: string;
            status: string;
        }>(
            `SELECT "centreId", "seatNumber", "rollNumber", "status"
             FROM "examination"."SeatAllocation"
             WHERE "examId" = $1 AND "applicationId" = $2`,
            [examId, applicationId]
        );
        assert.equal(allocRes.rowCount, 1);
        assert.equal(allocRes.rows[0]?.seatNumber, 1);
        assert.equal(allocRes.rows[0]?.rollNumber, `${examCode}-CENTRE-A-0001`);
        assert.equal(allocRes.rows[0]?.status, "ALLOCATED");

        const centreRes = await pool.query<{ allocatedCount: number }>(
            `SELECT "allocatedCount" FROM "examination"."ExamCentre" WHERE "examId" = $1 AND "code" = 'CENTRE-A'`,
            [examId]
        );
        assert.equal(centreRes.rows[0]?.allocatedCount, 1);

        const outboxRes = await pool.query<{
            eventType: string;
            traceId: string;
            status: string;
            payload: { applicationId: string; centerCode: string };
        }>(`SELECT "eventType", "traceId", "status", "payload" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`, [
            traceId
        ]);
        assert.equal(outboxRes.rowCount, 1);
        assert.equal(outboxRes.rows[0]?.eventType, "AdmitCardGenerationRequested");
        assert.equal(outboxRes.rows[0]?.traceId, traceId);
        assert.equal(outboxRes.rows[0]?.status, "PENDING");
        assert.equal(outboxRes.rows[0]?.payload.applicationId, applicationId);
        assert.equal(outboxRes.rows[0]?.payload.centerCode, "CENTRE-A");

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 0);
    } finally {
        await worker.close();
    }
});

test("4. Failed payment event does not trigger seat allocation", async () => {
    const { examId } = await seedExamWithCentres([
        { code: "FAIL-C1", name: "Fail Test Centre", city: "Nagpur", capacity: 5 }
    ]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentFailed", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;
    const applicationId = randomUUID();

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-worker-fail-check"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentFailed",
                traceId,
                payload: {
                    paymentId: randomUUID(),
                    applicationId,
                    candidateId: randomUUID(),
                    examId,
                    reason: "Gateway declined",
                    failedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.receivedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        const allocRes = await pool.query(
            `SELECT "id" FROM "examination"."SeatAllocation" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(allocRes.rowCount, 0);

        const centreRes = await pool.query<{ allocatedCount: number }>(
            `SELECT "allocatedCount" FROM "examination"."ExamCentre" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(centreRes.rows[0]?.allocatedCount, 0);

        const outboxRes = await pool.query(
            `SELECT "id" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 0);
    } finally {
        await worker.close();
    }
});

test("5. Duplicate PaymentCompleted events (same eventId and new eventId) do not create duplicate allocations", async () => {
    const { examId } = await seedExamWithCentres([
        { code: "DUP-C1", name: "Dup Centre", city: "Nashik", capacity: 5 }
    ]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentCompleted", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;
    const applicationId = randomUUID();
    const candidateId = randomUUID();

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-worker-dup"
        }
    });

    try {
        await worker.init();

        const evt1 = createEvent({
            eventType: "PaymentCompleted",
            traceId,
            payload: {
                paymentId: randomUUID(),
                applicationId,
                candidateId,
                examId,
                transactionRef: "PGW-DUP-1",
                amountInPaise: 50000,
                paidAt: new Date().toISOString()
            }
        });

        // Duplicate same eventId + duplicate new eventId for same applicationId
        await publisher.publish(evt1, { stream });
        await publisher.publish(evt1, { stream });
        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId,
                payload: {
                    paymentId: randomUUID(),
                    applicationId,
                    candidateId,
                    examId,
                    transactionRef: "PGW-DUP-2",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.receivedCount, 3);
        assert.equal(batch.acknowledgedCount, 3);

        const allocRes = await pool.query(
            `SELECT "id" FROM "examination"."SeatAllocation" WHERE "examId" = $1 AND "applicationId" = $2`,
            [examId, applicationId]
        );
        assert.equal(allocRes.rowCount, 1);

        const centreRes = await pool.query<{ allocatedCount: number }>(
            `SELECT "allocatedCount" FROM "examination"."ExamCentre" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(centreRes.rows[0]?.allocatedCount, 1);

        const outboxRes = await pool.query(
            `SELECT "id" FROM "examination"."OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 1);
    } finally {
        await worker.close();
    }
});

test("6. Two simultaneous allocation requests cannot exceed centre capacity", async () => {
    const { examId } = await seedExamWithCentres([
        { code: "CAP-1", name: "Single Seat Centre", city: "Aurangabad", capacity: 1 }
    ]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentCompleted", streamPrefix);
    const group = `group-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker1 = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-race-1"
        }
    });
    const worker2 = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-race-2"
        }
    });

    try {
        await worker1.init();
        await worker2.init();

        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId: `trace-${randomUUID()}`,
                payload: {
                    paymentId: randomUUID(),
                    applicationId: randomUUID(),
                    candidateId: randomUUID(),
                    examId,
                    transactionRef: "PGW-RACE-1",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );
        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId: `trace-${randomUUID()}`,
                payload: {
                    paymentId: randomUUID(),
                    applicationId: randomUUID(),
                    candidateId: randomUUID(),
                    examId,
                    transactionRef: "PGW-RACE-2",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const [batch1, batch2] = await Promise.all([worker1.readNewBatch(1, 0), worker2.readNewBatch(1, 0)]);
        const totalAcked = batch1.acknowledgedCount + batch2.acknowledgedCount;
        const totalFailed = batch1.failedCount + batch2.failedCount;
        assert.equal(totalAcked, 1);
        assert.equal(totalFailed, 1);

        const allocRes = await pool.query(
            `SELECT "id" FROM "examination"."SeatAllocation" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(allocRes.rowCount, 1);

        const centreRes = await pool.query<{ allocatedCount: number; capacity: number }>(
            `SELECT "allocatedCount", "capacity" FROM "examination"."ExamCentre" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(centreRes.rows[0]?.allocatedCount, 1);
        assert.equal(centreRes.rows[0]?.capacity, 1);
    } finally {
        await worker1.close();
        await worker2.close();
    }
});

test("7. Allocation and outbox creation roll back together on transaction failure and do not ACK", async () => {
    const { examId } = await seedExamWithCentres([
        { code: "RB-C1", name: "Rollback Centre", city: "Thane", capacity: 5 }
    ]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentCompleted", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;
    const applicationId = randomUUID();

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-rollback"
        },
        beforeTransactionCommit: async () => {
            throw new Error("Simulated DB crash before COMMIT");
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId,
                payload: {
                    paymentId: randomUUID(),
                    applicationId,
                    candidateId: randomUUID(),
                    examId,
                    transactionRef: "PGW-RB-1",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.failedCount, 1);
        assert.equal(batch.acknowledgedCount, 0);

        const allocRes = await pool.query(
            `SELECT "id" FROM "examination"."SeatAllocation" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(allocRes.rowCount, 0);

        const centreRes = await pool.query<{ allocatedCount: number }>(
            `SELECT "allocatedCount" FROM "examination"."ExamCentre" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(centreRes.rows[0]?.allocatedCount, 0);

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

test("8 & 9. Failed processing stays pending for retry and worker restart recovers pending messages", async () => {
    // Exam starts with NO centres -> temporary lack of capacity leaves message pending
    const { examId, examCode } = await seedExamWithCentres([]);

    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentCompleted", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;
    const applicationId = randomUUID();
    const candidateId = randomUUID();

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });

    // Worker instance 1 tries and fails (no centres yet), then shuts down ("crashes")
    const workerBeforeRestart = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-worker-restart"
        }
    });

    try {
        await workerBeforeRestart.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId,
                payload: {
                    paymentId: randomUUID(),
                    applicationId,
                    candidateId,
                    examId,
                    transactionRef: "PGW-RETRY-1",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const firstBatch = await workerBeforeRestart.readNewBatch();
        assert.equal(firstBatch.failedCount, 1);
        assert.equal(firstBatch.acknowledgedCount, 0);

        const pendingBeforeRestart = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingBeforeRestart[0], 1);
    } finally {
        await workerBeforeRestart.close();
    }

    // Admin adds capacity before worker restarts
    await pool.query(
        `INSERT INTO "examination"."ExamCentre" ("id", "examId", "code", "name", "city", "capacity", "allocatedCount", "createdAt", "updatedAt")
         VALUES ($1, $2, 'REC-01', 'Recovery Centre', 'Kolhapur', 10, 0, NOW(), NOW())`,
        [randomUUID(), examId]
    );

    // Worker instance 2 restarts with the same consumerName (or claims stale pending via XAUTOCLAIM)
    const workerAfterRestart = new AllocationWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            schemaName: "examination",
            consumerGroup: group,
            consumerName: "alloc-worker-restart-new-instance"
        }
    });

    try {
        await workerAfterRestart.init();
        // minIdleTimeMs = 0 claims pending message from previous crashed consumer
        const recovery = await workerAfterRestart.recoverPendingMessages(0);
        assert.equal(recovery.claimedCount, 1);
        assert.equal(recovery.claimedAcknowledgedCount, 1);
        assert.equal(recovery.claimedFailedCount, 0);

        const pendingAfterRestart = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfterRestart[0], 0);

        const allocRes = await pool.query<{ rollNumber: string }>(
            `SELECT "rollNumber" FROM "examination"."SeatAllocation" WHERE "examId" = $1 AND "applicationId" = $2`,
            [examId, applicationId]
        );
        assert.equal(allocRes.rowCount, 1);
        assert.equal(allocRes.rows[0]?.rollNumber, `${examCode}-REC-01-0001`);
    } finally {
        await workerAfterRestart.close();
    }
});
