import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import {
    closeRedisClient,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher,
    RedisStreamConsumer,
    type ParikshaEvent
} from "@parikshahub/shared";
import { createApp as createApplicationApp } from "../../services/application-service/dist/app.js";
import { createPrismaClient as createAppPrisma } from "../../services/application-service/dist/lib/prisma.js";
import { OutboxPublisher as AppOutboxPublisher } from "../../services/application-service/dist/outbox/outboxPublisher.js";
import { createSimulatorApp as createGatewayApp } from "../../simulators/payment-gateway/dist/app.js";
import { PaymentWorker } from "../../workers/payment-worker/dist/worker.js";
import {
    cleanupRedisKeys,
    resetTestDatabase,
    startEphemeralServer,
    type TestDbUrls
} from "./helpers/env.js";

export async function runScenario1(urls: TestDbUrls): Promise<string> {
    await resetTestDatabase(urls);

    const appPrisma = createAppPrisma(urls.publicUrl);
    const workerPool = new Pool({ connectionString: urls.publicUrl });
    const redisAdmin = createRedisClient();
    const streamPrefix = `e2e:s1:${randomUUID()}:`;
    const paymentsStream = getStreamForEvent("PaymentRequested", streamPrefix);
    const createdKeys = [paymentsStream, `${paymentsStream}:dlq`];

    const appServer = await startEphemeralServer(createApplicationApp({ prisma: appPrisma }));
    const gw = createGatewayApp({
        config: {
            defaultOutcome: "TIMEOUT" as "SUCCESS",
            delayMs: 25
        }
    });
    // Force simulated timeout with COMPLETED behind the scenes for reconciliation verification
    const gwServer = await startEphemeralServer(gw.app);

    const traceId = `trace-s1-${randomUUID()}`;
    const examId = randomUUID();
    const idempotencyKey = `s1-pay-${randomUUID()}`;

    const outbox = new AppOutboxPublisher({
        prisma: appPrisma,
        publisher: new RedisEventPublisher({ client: redisAdmin, streamPrefix }),
        streamPrefix
    });

    const worker = new PaymentWorker({
        pool: workerPool,
        streamPrefix,
        config: {
            databaseUrl: urls.publicUrl,
            paymentGatewayUrl: gwServer.baseUrl,
            gatewayTimeoutMs: 500,
            consumerGroup: `s1-group-${randomUUID()}`,
            consumerName: "s1-payment-worker"
        },
        gatewayClient: {
            async charge(req) {
                const res = await fetch(`${gwServer.baseUrl}/api/payments/process`, {
                    method: "POST",
                    headers: { "content-type": "application/json", "x-trace-id": req.traceId },
                    body: JSON.stringify({
                        ...req,
                        simulatedOutcome: "TIMEOUT",
                        timeoutLedgerOutcome: "COMPLETED"
                    })
                });
                if (!res.ok) {
                    throw new Error(`Gateway timeout (${res.status})`);
                }
                return (await res.json()) as never;
            }
        }
    });

    const downstreamConsumer = new RedisStreamConsumer({
        stream: paymentsStream,
        group: `s1-downstream-${randomUUID()}`,
        consumerName: "s1-observer"
    });

    try {
        await worker.init();
        await downstreamConsumer.init();

        // 1. Candidate + Application + Payment Request
        const candRes = await fetch(`${appServer.baseUrl}/api/candidates`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                fullName: "Scenario One Applicant",
                email: `s1-${randomUUID()}@parikshahub.test`,
                phone: "9800000001"
            })
        });
        assert.equal(candRes.status, 201);
        const candJson = (await candRes.json()) as { data: { id: string } };

        const appRes = await fetch(`${appServer.baseUrl}/api/applications`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-trace-id": traceId },
            body: JSON.stringify({
                candidateId: candJson.data.id,
                examId,
                category: "GENERAL"
            })
        });
        assert.equal(appRes.status, 201);
        const appJson = (await appRes.json()) as { applicationId: string };

        const payReqRes = await fetch(`${appServer.baseUrl}/api/payments/request`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-trace-id": traceId },
            body: JSON.stringify({
                applicationId: appJson.applicationId,
                idempotencyKey,
                amount: 50000
            })
        });
        assert.equal(payReqRes.status, 201);
        const payReqJson = (await payReqRes.json()) as { paymentId: string; status: string };
        assert.equal(payReqJson.status, "PENDING");

        // 2. Publish PaymentRequested and trigger gateway timeout inside worker
        await outbox.publishPendingBatch();
        const timedOutBatch = await worker.readNewBatch();
        assert.equal(timedOutBatch.failedCount, 1);
        assert.equal(timedOutBatch.acknowledgedCount, 0);

        // Verify timeout did NOT mark payment as FAILED or COMPLETED
        const afterTimeout = await appPrisma.payment.findUnique({ where: { id: payReqJson.paymentId } });
        assert.equal(afterTimeout?.status, "PENDING");

        // Verify gateway recorded the transaction behind the timeout so status query works
        const gwStatusRes = await fetch(`${gwServer.baseUrl}/api/payments/${payReqJson.paymentId}/status`);
        assert.equal(gwStatusRes.status, 200);
        const gwStatusJson = (await gwStatusRes.json()) as {
            data: { transactionRef: string; status: string; traceId: string };
        };
        assert.equal(gwStatusJson.data.status, "COMPLETED");
        assert.equal(gwStatusJson.data.traceId, traceId);
        const txRef = gwStatusJson.data.transactionRef;

        // 3. Gateway sends first success callback
        const paidAt = new Date().toISOString();
        const cb1Res = await fetch(`${appServer.baseUrl}/api/payments/callback`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                paymentId: payReqJson.paymentId,
                status: "COMPLETED",
                transactionRef: txRef,
                paidAt
            })
        });
        assert.equal(cb1Res.status, 200);
        const cb1 = (await cb1Res.json()) as { idempotent: boolean; status: string; traceId: string };
        assert.equal(cb1.idempotent, false);
        assert.equal(cb1.status, "COMPLETED");
        assert.equal(cb1.traceId, traceId);

        // 4. Gateway sends second success callback 1 hour late
        const oneHourLater = new Date(Date.now() + 3600_000).toISOString();
        const cb2Res = await fetch(`${appServer.baseUrl}/api/payments/callback`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                paymentId: payReqJson.paymentId,
                status: "COMPLETED",
                transactionRef: txRef,
                paidAt: oneHourLater
            })
        });
        assert.equal(cb2Res.status, 200);
        const cb2 = (await cb2Res.json()) as { idempotent: boolean; status: string };
        assert.equal(cb2.idempotent, true);
        assert.equal(cb2.status, "COMPLETED");

        // 5. Reconcile via gateway status query endpoint
        const recRes = await fetch(`${appServer.baseUrl}/api/payments/${payReqJson.paymentId}/reconcile`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ gatewayUrl: gwServer.baseUrl })
        });
        assert.equal(recRes.status, 200);
        const recJson = (await recRes.json()) as { status: string; transactionRef: string; idempotent: boolean };
        assert.equal(recJson.status, "COMPLETED");
        assert.equal(recJson.transactionRef, txRef);
        assert.equal(recJson.idempotent, true);

        // 6. Verify worker recovers pending PaymentRequested safely without creating duplicate payment/events
        const recovery = await worker.recoverPendingMessages(0);
        assert.equal(recovery.ownPending.acknowledgedCount, 1);

        // Publish outbox and verify exactly 1 PaymentCompleted event on Redis with preserved traceId
        await outbox.publishPendingBatch();
        const events: ParikshaEvent[] = [];
        await downstreamConsumer.readOnce((e) => {
            events.push(e);
        });
        const completedEvents = events.filter((e) => e.eventType === "PaymentCompleted");
        assert.equal(completedEvents.length, 1);
        assert.equal(completedEvents[0]?.traceId, traceId);

        const paymentCount = await appPrisma.payment.count({ where: { applicationId: appJson.applicationId } });
        assert.equal(paymentCount, 1);

        const outboxCompletedCount = await appPrisma.outboxEvent.count({
            where: { eventType: "PaymentCompleted", traceId }
        });
        assert.equal(outboxCompletedCount, 1);

        return `1 payment (${payReqJson.paymentId}), timeout kept PENDING, duplicate+late callbacks idempotent, reconciled via gateway (${txRef}), 1 PaymentCompleted event with traceId preserved`;
    } finally {
        await downstreamConsumer.close();
        await worker.close();
        await outbox.close();
        await gwServer.close();
        await appServer.close();
        await workerPool.end();
        await appPrisma.$disconnect();
        await cleanupRedisKeys(createdKeys);
        await closeRedisClient(redisAdmin);
    }
}
