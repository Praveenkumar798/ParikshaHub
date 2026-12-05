import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import { createSimulatorApp } from "../../../simulators/payment-gateway/src/app.js";
import type { GatewayChargeRequest, GatewayChargeResponse, PaymentGatewayPort } from "../src/gatewayClient.js";
import { PaymentWorker } from "../src/worker.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env to derive isolated test database");
const testDatabaseUrl = process.env["TEST_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

let pool: Pool;
let redisAdmin: ReturnType<typeof createRedisClient>;
let simServer: Server;
let simBaseUrl: string;
const createdStreams = new Set<string>();

function makeStreamPrefix(): string {
    const prefix = `test:pw:${randomUUID()}:`;
    createdStreams.add(getStreamForEvent("PaymentRequested", prefix));
    createdStreams.add(`${getStreamForEvent("PaymentRequested", prefix)}:dlq`);
    return prefix;
}

async function seedPendingPayment(amountInPaise = 50000): Promise<{
    candidateId: string;
    applicationId: string;
    examId: string;
    paymentId: string;
    idempotencyKey: string;
}> {
    const candidateId = randomUUID();
    const applicationId = randomUUID();
    const examId = randomUUID();
    const paymentId = randomUUID();
    const idempotencyKey = `pay-idem-${randomUUID()}`;

    await pool.query(
        `INSERT INTO "Candidate" ("id", "fullName", "email", "phone", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, NOW(), NOW())`,
        [candidateId, "Test Candidate", `candidate-${candidateId}@parikshahub.in`, "9876543210"]
    );

    await pool.query(
        `INSERT INTO "Application" ("id", "candidateId", "examId", "category", "status", "submittedAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, 'GENERAL'::"ApplicationCategory", 'SUBMITTED'::"ApplicationStatus", NOW(), NOW(), NOW())`,
        [applicationId, candidateId, examId]
    );

    await pool.query(
        `INSERT INTO "Payment" ("id", "applicationId", "amount", "currency", "status", "idempotencyKey", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, 'INR', 'PENDING'::"PaymentStatus", $4, NOW(), NOW())`,
        [paymentId, applicationId, amountInPaise, idempotencyKey]
    );

    return { candidateId, applicationId, examId, paymentId, idempotencyKey };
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

    const appServiceDir = path.resolve(process.cwd(), "../../services/application-service");
    const prismaEntrypoint = path.join(appServiceDir, "node_modules/prisma/build/index.js");
    execFileSync(process.execPath, [prismaEntrypoint, "migrate", "deploy"], {
        cwd: appServiceDir,
        env: {
            ...process.env,
            DATABASE_URL: testDatabaseUrl
        },
        stdio: "pipe"
    });

    pool = new Pool({ connectionString: testDatabaseUrl });
    await pool.query(
        'TRUNCATE TABLE "ProcessedEvent", "OutboxEvent", "Payment", "Application", "Candidate" CASCADE'
    );

    redisAdmin = createRedisClient();

    const { app } = createSimulatorApp({
        config: {
            defaultOutcome: "SUCCESS",
            failureRate: 0,
            delayMs: 10
        }
    });
    await new Promise<void>((resolve) => {
        simServer = app.listen(0, () => {
            const addr = simServer.address() as AddressInfo;
            simBaseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

after(async () => {
    if (createdStreams.size > 0 && redisAdmin) {
        await redisAdmin.del(...createdStreams);
    }
    if (redisAdmin) {
        await closeRedisClient(redisAdmin);
    }
    if (simServer) {
        await new Promise<void>((resolve, reject) => {
            simServer.close((err) => (err ? reject(err) : resolve()));
        });
    }
    if (pool) {
        await pool.end();
    }
});

test("1 & 7. Successful simulated payment updates DB to COMPLETED, creates PaymentCompleted outbox event, preserves traceId, and acknowledges Redis", async () => {
    const seeded = await seedPendingPayment(60000);
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new PaymentWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            paymentGatewayUrl: simBaseUrl,
            consumerGroup: group,
            consumerName: "worker-success"
        }
    });

    try {
        await worker.init();

        const event = createEvent({
            eventType: "PaymentRequested",
            traceId,
            payload: {
                paymentId: seeded.paymentId,
                applicationId: seeded.applicationId,
                candidateId: seeded.candidateId,
                examId: seeded.examId,
                amountInPaise: 60000,
                currency: "INR",
                requestedAt: new Date().toISOString()
            }
        });

        await publisher.publish(event, { stream });

        const batch = await worker.readNewBatch();
        assert.equal(batch.receivedCount, 1);
        assert.equal(batch.processedCount, 1);
        assert.equal(batch.acknowledgedCount, 1);

        const paymentRes = await pool.query<{
            status: string;
            gatewayTransactionRef: string | null;
        }>(`SELECT "status", "gatewayTransactionRef" FROM "Payment" WHERE "id" = $1`, [seeded.paymentId]);
        assert.equal(paymentRes.rows[0]?.status, "COMPLETED");
        assert.ok(paymentRes.rows[0]?.gatewayTransactionRef?.startsWith("PGW-"));

        const outboxRes = await pool.query<{
            eventType: string;
            traceId: string;
            status: string;
            payload: { transactionRef: string; paymentId: string };
        }>(`SELECT "eventType", "traceId", "status", "payload" FROM "OutboxEvent" WHERE "traceId" = $1`, [traceId]);
        assert.equal(outboxRes.rowCount, 1);
        assert.equal(outboxRes.rows[0]?.eventType, "PaymentCompleted");
        assert.equal(outboxRes.rows[0]?.traceId, traceId);
        assert.equal(outboxRes.rows[0]?.status, "PENDING");
        assert.equal(outboxRes.rows[0]?.payload.paymentId, seeded.paymentId);
        assert.equal(outboxRes.rows[0]?.payload.transactionRef, paymentRes.rows[0]?.gatewayTransactionRef);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 0);
    } finally {
        await worker.close();
    }
});

test("2. Failed simulated payment updates DB to FAILED, creates PaymentFailed outbox event, and preserves traceId", async () => {
    const seeded = await seedPendingPayment(45000);
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const failingGateway: PaymentGatewayPort = {
        async charge(req: GatewayChargeRequest): Promise<GatewayChargeResponse> {
            return {
                success: false,
                status: "FAILED",
                paymentId: req.paymentId,
                applicationId: req.applicationId,
                reason: "Insufficient funds in simulated account",
                errorCode: "INSUFFICIENT_FUNDS",
                processedAt: new Date().toISOString()
            };
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new PaymentWorker({
        pool,
        streamPrefix,
        gatewayClient: failingGateway,
        config: {
            databaseUrl: testDatabaseUrl,
            consumerGroup: group,
            consumerName: "worker-fail"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentRequested",
                traceId,
                payload: {
                    paymentId: seeded.paymentId,
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    amountInPaise: 45000,
                    currency: "INR",
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.acknowledgedCount, 1);

        const paymentRes = await pool.query<{ status: string; failureReason: string | null }>(
            `SELECT "status", "failureReason" FROM "Payment" WHERE "id" = $1`,
            [seeded.paymentId]
        );
        assert.equal(paymentRes.rows[0]?.status, "FAILED");
        assert.equal(paymentRes.rows[0]?.failureReason, "Insufficient funds in simulated account");

        const outboxRes = await pool.query<{
            eventType: string;
            traceId: string;
            payload: { reason: string; errorCode?: string; paymentId: string };
        }>(`SELECT "eventType", "traceId", "payload" FROM "OutboxEvent" WHERE "traceId" = $1`, [traceId]);
        assert.equal(outboxRes.rowCount, 1);
        assert.equal(outboxRes.rows[0]?.eventType, "PaymentFailed");
        assert.equal(outboxRes.rows[0]?.traceId, traceId);
        assert.equal(outboxRes.rows[0]?.payload.reason, "Insufficient funds in simulated account");
        assert.equal(outboxRes.rows[0]?.payload.errorCode, "INSUFFICIENT_FUNDS");
    } finally {
        await worker.close();
    }
});

test("4. Duplicate PaymentRequested events (same eventId and new eventId for same paymentId) are idempotent and emit no duplicate outbox events", async () => {
    const seeded = await seedPendingPayment(50000);
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    let gatewayCallCount = 0;
    const countingGateway: PaymentGatewayPort = {
        async charge(req) {
            gatewayCallCount += 1;
            return {
                success: true,
                status: "COMPLETED",
                paymentId: req.paymentId,
                applicationId: req.applicationId,
                transactionRef: `PGW-COUNT-${gatewayCallCount}`,
                processedAt: new Date().toISOString()
            };
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new PaymentWorker({
        pool,
        streamPrefix,
        gatewayClient: countingGateway,
        config: {
            databaseUrl: testDatabaseUrl,
            consumerGroup: group,
            consumerName: "worker-dedup"
        }
    });

    try {
        await worker.init();

        const firstEvent = createEvent({
            eventType: "PaymentRequested",
            traceId,
            payload: {
                paymentId: seeded.paymentId,
                applicationId: seeded.applicationId,
                candidateId: seeded.candidateId,
                examId: seeded.examId,
                amountInPaise: 50000,
                currency: "INR",
                requestedAt: new Date().toISOString()
            }
        });

        // Duplicate 1: exact same eventId
        await publisher.publish(firstEvent, { stream });
        await publisher.publish(firstEvent, { stream });

        // Duplicate 2: different eventId for the same paymentId
        const secondEventSamePayment = createEvent({
            eventType: "PaymentRequested",
            traceId,
            payload: {
                paymentId: seeded.paymentId,
                applicationId: seeded.applicationId,
                candidateId: seeded.candidateId,
                examId: seeded.examId,
                amountInPaise: 50000,
                currency: "INR",
                requestedAt: new Date().toISOString()
            }
        });
        await publisher.publish(secondEventSamePayment, { stream });

        const batch = await worker.readNewBatch(10, 0);
        assert.equal(batch.receivedCount, 3);
        assert.equal(batch.acknowledgedCount, 3);
        assert.equal(gatewayCallCount, 1);

        const outboxRes = await pool.query(
            `SELECT "id" FROM "OutboxEvent" WHERE "traceId" = $1`,
            [traceId]
        );
        assert.equal(outboxRes.rowCount, 1);
    } finally {
        await worker.close();
    }
});

test("5 & 8. Worker crash/transient gateway error leaves message unacknowledged; retry via pending recovery succeeds", async () => {
    const seeded = await seedPendingPayment(55000);
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    let shouldFailGateway = true;
    const flakyGateway: PaymentGatewayPort = {
        async charge(req) {
            if (shouldFailGateway) {
                throw new Error("Simulated 503 gateway unavailable");
            }
            const res = await fetch(`${simBaseUrl}/api/payments/process`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(req)
            });
            return (await res.json()) as GatewayChargeResponse;
        }
    };

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new PaymentWorker({
        pool,
        streamPrefix,
        gatewayClient: flakyGateway,
        config: {
            databaseUrl: testDatabaseUrl,
            consumerGroup: group,
            consumerName: "worker-crash-recovery"
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentRequested",
                traceId,
                payload: {
                    paymentId: seeded.paymentId,
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    amountInPaise: 55000,
                    currency: "INR",
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        // Attempt 1: gateway outage -> NO XACK, Payment stays PENDING
        const firstBatch = await worker.readNewBatch();
        assert.equal(firstBatch.failedCount, 1);
        assert.equal(firstBatch.acknowledgedCount, 0);

        const pendingBeforeRecovery = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingBeforeRecovery[0], 1);

        const paymentBeforeRecovery = await pool.query<{ status: string }>(
            `SELECT "status" FROM "Payment" WHERE "id" = $1`,
            [seeded.paymentId]
        );
        assert.equal(paymentBeforeRecovery.rows[0]?.status, "PENDING");

        // Attempt 2: gateway recovers, worker recovers pending message
        shouldFailGateway = false;
        const recovery = await worker.recoverPendingMessages(0);
        assert.equal(recovery.ownPending.processedCount, 1);
        assert.equal(recovery.ownPending.acknowledgedCount, 1);

        const pendingAfterRecovery = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingAfterRecovery[0], 0);

        const paymentAfterRecovery = await pool.query<{ status: string }>(
            `SELECT "status" FROM "Payment" WHERE "id" = $1`,
            [seeded.paymentId]
        );
        assert.equal(paymentAfterRecovery.rows[0]?.status, "COMPLETED");
    } finally {
        await worker.close();
    }
});

test("6. Payment status update and OutboxEvent insert roll back atomically on transaction failure and do not ACK", async () => {
    const seeded = await seedPendingPayment(50000);
    const streamPrefix = makeStreamPrefix();
    const stream = getStreamForEvent("PaymentRequested", streamPrefix);
    const group = `group-${randomUUID()}`;
    const traceId = `trace-${randomUUID()}`;

    const publisher = new RedisEventPublisher({ client: redisAdmin, streamPrefix });
    const worker = new PaymentWorker({
        pool,
        streamPrefix,
        config: {
            databaseUrl: testDatabaseUrl,
            paymentGatewayUrl: simBaseUrl,
            consumerGroup: group,
            consumerName: "worker-atomic-rollback"
        },
        beforeTransactionCommit: async () => {
            throw new Error("Simulated DB crash before COMMIT");
        }
    });

    try {
        await worker.init();
        await publisher.publish(
            createEvent({
                eventType: "PaymentRequested",
                traceId,
                payload: {
                    paymentId: seeded.paymentId,
                    applicationId: seeded.applicationId,
                    candidateId: seeded.candidateId,
                    examId: seeded.examId,
                    amountInPaise: 50000,
                    currency: "INR",
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream }
        );

        const batch = await worker.readNewBatch();
        assert.equal(batch.failedCount, 1);
        assert.equal(batch.acknowledgedCount, 0);

        // Payment must still be PENDING, no OutboxEvent, no ProcessedEvent
        const paymentRes = await pool.query<{ status: string; gatewayTransactionRef: string | null }>(
            `SELECT "status", "gatewayTransactionRef" FROM "Payment" WHERE "id" = $1`,
            [seeded.paymentId]
        );
        assert.equal(paymentRes.rows[0]?.status, "PENDING");
        assert.equal(paymentRes.rows[0]?.gatewayTransactionRef, null);

        const outboxRes = await pool.query(`SELECT "id" FROM "OutboxEvent" WHERE "traceId" = $1`, [traceId]);
        assert.equal(outboxRes.rowCount, 0);

        const processedRes = await pool.query(
            `SELECT "id" FROM "ProcessedEvent" WHERE "paymentId" = $1`,
            [seeded.paymentId]
        );
        assert.equal(processedRes.rowCount, 0);

        const pending = (await redisAdmin.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pending[0], 1);
    } finally {
        await worker.close();
    }
});
