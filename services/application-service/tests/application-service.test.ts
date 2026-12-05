import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import "dotenv/config";
import { Pool } from "pg";
import {
    closeRedisClient,
    createRedisClient,
    getStreamForEvent,
    RedisEventPublisher,
    RedisStreamConsumer,
    type ParikshaEvent
} from "@parikshahub/shared";
import { createApp } from "../src/app.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createPrismaClient } from "../src/lib/prisma.js";
import { OutboxPublisher, type EventPublisherPort } from "../src/outbox/outboxPublisher.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env to derive isolated test database");
const testDatabaseUrl = process.env["TEST_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

let testPrisma: PrismaClient;
let server: Server;
let baseUrl: string;
const testStreamPrefix = `test:${randomUUID()}:`;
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

    execFileSync(process.execPath, ["./node_modules/prisma/build/index.js", "migrate", "deploy"], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            DATABASE_URL: testDatabaseUrl
        },
        stdio: "pipe"
    });

    testPrisma = createPrismaClient(testDatabaseUrl);
    await testPrisma.$executeRawUnsafe(
        'TRUNCATE TABLE "ProcessedEvent", "OutboxEvent", "Payment", "Application", "Candidate" CASCADE'
    );

    const app = createApp({ prisma: testPrisma });
    await new Promise<void>((resolve) => {
        server = app.listen(0, () => {
            const addr = server.address() as AddressInfo;
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

after(async () => {
    if (createdStreams.size > 0) {
        const redis = createRedisClient();
        try {
            await redis.del(...createdStreams);
        } finally {
            await closeRedisClient(redis);
        }
    }

    if (server) {
        await new Promise<void>((resolve, reject) => {
            server.close((err) => (err ? reject(err) : resolve()));
        });
    }
    if (testPrisma) {
        await testPrisma.$disconnect();
    }
});

async function postJson<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{
    status: number;
    json: T;
}> {
    const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: {
            "content-type": "application/json",
            ...headers
        },
        body: JSON.stringify(body)
    });
    const json = (await response.json()) as T;
    return { status: response.status, json };
}

test("GET /health and GET /health/db return healthy responses", async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { success: boolean; service: string };
    assert.equal(healthJson.success, true);
    assert.equal(healthJson.service, "application-service");

    const dbHealthRes = await fetch(`${baseUrl}/health/db`);
    assert.equal(dbHealthRes.status, 200);
    const dbHealthJson = (await dbHealthRes.json()) as { success: boolean; database: string };
    assert.equal(dbHealthJson.success, true);
    assert.equal(dbHealthJson.database, "connected");
});

test("1. Candidate creation succeeds and rejects duplicate email", async () => {
    const email = `candidate-${randomUUID()}@parikshahub.in`;
    const first = await postJson<{ success: boolean; data: { id: string; email: string } }>("/api/candidates", {
        fullName: "Aarav Sharma",
        email,
        phone: "9876543210"
    });
    assert.equal(first.status, 201);
    assert.equal(first.json.success, true);
    assert.ok(first.json.data.id);
    assert.equal(first.json.data.email, email);

    const duplicate = await postJson<{ success: boolean; message: string }>("/api/candidates", {
        fullName: "Aarav Duplicate",
        email,
        phone: "9876543211"
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.success, false);
});

test("2 & 7. Application submission saves Application and OutboxEvent atomically and GET returns details", async () => {
    const candidateRes = await postJson<{ success: boolean; data: { id: string } }>("/api/candidates", {
        fullName: "Priya Deshmukh",
        email: `priya-${randomUUID()}@parikshahub.in`,
        phone: "9876501234"
    });
    assert.equal(candidateRes.status, 201);
    const candidateId = candidateRes.json.data.id;
    const examId = randomUUID();
    const traceId = `trace-${randomUUID()}`;

    const appRes = await postJson<{
        success: boolean;
        applicationId: string;
        status: string;
        traceId: string;
        data: { id: string; status: string };
    }>(
        "/api/applications",
        {
            candidateId,
            examId,
            category: "OBC"
        },
        { "x-trace-id": traceId }
    );

    assert.equal(appRes.status, 201);
    assert.equal(appRes.json.success, true);
    assert.equal(appRes.json.status, "SUBMITTED");
    assert.equal(appRes.json.traceId, traceId);
    assert.ok(appRes.json.applicationId);

    const outboxRows = await testPrisma.outboxEvent.findMany({
        where: { traceId }
    });
    assert.equal(outboxRows.length, 1);
    const outbox = outboxRows[0];
    assert.ok(outbox);
    assert.equal(outbox.eventType, "ApplicationSubmitted");
    assert.equal(outbox.schemaVersion, 1);
    assert.equal(outbox.status, "PENDING");
    assert.equal(outbox.traceId, traceId);

    const getRes = await fetch(`${baseUrl}/api/applications/${appRes.json.applicationId}`);
    assert.equal(getRes.status, 200);
    const getJson = (await getRes.json()) as {
        success: boolean;
        data: { id: string; candidateId: string; examId: string; candidate: { id: string } };
    };
    assert.equal(getJson.success, true);
    assert.equal(getJson.data.id, appRes.json.applicationId);
    assert.equal(getJson.data.candidate.id, candidateId);
});

test("3. Duplicate application for same candidate and exam is rejected with 409", async () => {
    const candidateRes = await postJson<{ data: { id: string } }>("/api/candidates", {
        fullName: "Rohan Verma",
        email: `rohan-${randomUUID()}@parikshahub.in`,
        phone: "9811122233"
    });
    const candidateId = candidateRes.json.data.id;
    const examId = randomUUID();

    const first = await postJson<{ applicationId: string }>("/api/applications", {
        candidateId,
        examId,
        category: "GENERAL"
    });
    assert.equal(first.status, 201);

    const duplicate = await postJson<{ success: boolean; message: string }>("/api/applications", {
        candidateId,
        examId,
        category: "GENERAL"
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.json.success, false);
});

test("4. Invalid application input is rejected with 400", async () => {
    const invalid = await postJson<{ success: boolean; message: string }>("/api/applications", {
        candidateId: "not-a-uuid",
        examId: "also-invalid",
        category: "INVALID_CATEGORY"
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.json.success, false);
});

test("5 & 6. Payment request creates PENDING payment + outbox event and enforces idempotency", async () => {
    const candidateRes = await postJson<{ data: { id: string } }>("/api/candidates", {
        fullName: "Meera Nair",
        email: `meera-${randomUUID()}@parikshahub.in`,
        phone: "9822233344"
    });
    const candidateId = candidateRes.json.data.id;
    const examId = randomUUID();

    const appRes = await postJson<{ applicationId: string }>("/api/applications", {
        candidateId,
        examId,
        category: "EWS"
    });
    assert.equal(appRes.status, 201);
    const applicationId = appRes.json.applicationId;

    const idempotencyKey = `pay-key-${randomUUID()}`;
    const paymentTraceId = `trace-${randomUUID()}`;

    const firstPayment = await postJson<{
        success: boolean;
        idempotent: boolean;
        paymentId: string;
        status: string;
        data: { id: string; status: string; amount: number; currency: string };
    }>(
        "/api/payments/request",
        {
            applicationId,
            idempotencyKey,
            amount: 75000
        },
        { "x-trace-id": paymentTraceId }
    );

    assert.equal(firstPayment.status, 201);
    assert.equal(firstPayment.json.success, true);
    assert.equal(firstPayment.json.idempotent, false);
    assert.equal(firstPayment.json.status, "PENDING");
    assert.equal(firstPayment.json.data.amount, 75000);
    assert.equal(firstPayment.json.data.currency, "INR");

    // Duplicate payment request with same idempotencyKey + applicationId
    const replayPayment = await postJson<{
        success: boolean;
        idempotent: boolean;
        paymentId: string;
        status: string;
    }>("/api/payments/request", {
        applicationId,
        idempotencyKey,
        amount: 75000
    });

    assert.equal(replayPayment.status, 200);
    assert.equal(replayPayment.json.success, true);
    assert.equal(replayPayment.json.idempotent, true);
    assert.equal(replayPayment.json.paymentId, firstPayment.json.paymentId);
    assert.equal(replayPayment.json.status, "PENDING");

    // Verify only 1 Payment and 1 PaymentRequested OutboxEvent exist
    const payments = await testPrisma.payment.findMany({ where: { idempotencyKey } });
    assert.equal(payments.length, 1);

    const paymentOutbox = await testPrisma.outboxEvent.findMany({
        where: { traceId: paymentTraceId, eventType: "PaymentRequested" }
    });
    assert.equal(paymentOutbox.length, 1);

    // Reusing same idempotencyKey for a different applicationId must fail with 409
    const otherAppConflict = await postJson<{ success: boolean }>("/api/payments/request", {
        applicationId: randomUUID(),
        idempotencyKey
    });
    assert.equal(otherAppConflict.status, 409);
    assert.equal(otherAppConflict.json.success, false);
});

test("7b. Transaction rollback ensures Application is NOT saved if OutboxEvent creation fails", async () => {
    const candidateRes = await postJson<{ data: { id: string } }>("/api/candidates", {
        fullName: "Rollback Tester",
        email: `rollback-${randomUUID()}@parikshahub.in`,
        phone: "9833344455"
    });
    const candidateId = candidateRes.json.data.id;
    const examId = randomUUID();
    const duplicateEventId = randomUUID();

    // Seed an existing OutboxEvent to force a unique constraint failure on eventId inside transaction
    await testPrisma.outboxEvent.create({
        data: {
            eventId: duplicateEventId,
            eventType: "ApplicationSubmitted",
            schemaVersion: 1,
            traceId: `trace-${randomUUID()}`,
            payload: {},
            status: "PUBLISHED",
            attempts: 1,
            publishedAt: new Date()
        }
    });

    await assert.rejects(async () => {
        await testPrisma.$transaction(async (tx) => {
            await tx.application.create({
                data: {
                    candidateId,
                    examId,
                    category: "SC",
                    status: "SUBMITTED"
                }
            });
            await tx.outboxEvent.create({
                data: {
                    eventId: duplicateEventId, // triggers P2002
                    eventType: "ApplicationSubmitted",
                    schemaVersion: 1,
                    traceId: `trace-${randomUUID()}`,
                    payload: {},
                    status: "PENDING"
                }
            });
        });
    });

    const appAfterRollback = await testPrisma.application.findUnique({
        where: { candidateId_examId: { candidateId, examId } }
    });
    assert.equal(appAfterRollback, null);
});

test("8. Failed publication keeps OutboxEvent unpublished; retry publishes to Redis and preserves eventId & traceId", async () => {
    // Clear any prior PENDING outbox events from earlier tests so batch assertions are exact
    await testPrisma.outboxEvent.updateMany({
        where: { status: "PENDING" },
        data: { status: "PUBLISHED", publishedAt: new Date() }
    });

    const candidateRes = await postJson<{ data: { id: string } }>("/api/candidates", {
        fullName: "Outbox Tester",
        email: `outbox-${randomUUID()}@parikshahub.in`,
        phone: "9844455566"
    });
    const candidateId = candidateRes.json.data.id;
    const examId = randomUUID();
    const traceId = `trace-${randomUUID()}`;

    const appRes = await postJson<{ applicationId: string }>(
        "/api/applications",
        { candidateId, examId, category: "ST" },
        { "x-trace-id": traceId }
    );
    assert.equal(appRes.status, 201);

    const pendingBefore = await testPrisma.outboxEvent.findFirst({
        where: { traceId, eventType: "ApplicationSubmitted" }
    });
    assert.ok(pendingBefore);
    assert.equal(pendingBefore.status, "PENDING");
    assert.equal(pendingBefore.publishedAt, null);

    // 1. Failing publisher must NOT mark event as PUBLISHED and must NOT delete it
    const failingPublisher: EventPublisherPort = {
        async publish() {
            throw new Error("Simulated Redis outage");
        }
    };

    const failingOutbox = new OutboxPublisher({
        prisma: testPrisma,
        publisher: failingPublisher,
        baseBackoffMs: 10,
        maxBackoffMs: 50,
        streamPrefix: testStreamPrefix
    });

    const failedBatch = await failingOutbox.publishPendingBatch();
    assert.equal(failedBatch.fetchedCount, 1);
    assert.equal(failedBatch.publishedCount, 0);
    assert.equal(failedBatch.failedCount, 1);

    const afterFailure = await testPrisma.outboxEvent.findUnique({
        where: { id: pendingBefore.id }
    });
    assert.ok(afterFailure);
    assert.equal(afterFailure.status, "PENDING");
    assert.equal(afterFailure.publishedAt, null);
    assert.equal(afterFailure.attempts, 1);
    assert.ok(afterFailure.lastError?.includes("Simulated Redis outage"));

    // Reset nextAttemptAt so retry runs immediately without waiting
    await testPrisma.outboxEvent.update({
        where: { id: pendingBefore.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) }
    });

    // 2. Retry with real RedisEventPublisher publishes to Redis Stream and preserves eventId + traceId
    const targetStream = getStreamForEvent("ApplicationSubmitted", testStreamPrefix);
    createdStreams.add(targetStream);

    const realPublisher = new RedisEventPublisher();
    const realOutbox = new OutboxPublisher({
        prisma: testPrisma,
        publisher: realPublisher,
        streamPrefix: testStreamPrefix
    });

    const consumer = new RedisStreamConsumer({
        stream: targetStream,
        group: `group-${randomUUID()}`,
        consumerName: "outbox-verify-consumer"
    });

    try {
        await consumer.init();
        const successBatch = await realOutbox.publishPendingBatch();
        assert.equal(successBatch.fetchedCount, 1);
        assert.equal(successBatch.publishedCount, 1);
        assert.equal(successBatch.failedCount, 0);

        const afterSuccess = await testPrisma.outboxEvent.findUnique({
            where: { id: pendingBefore.id }
        });
        assert.ok(afterSuccess);
        assert.equal(afterSuccess.status, "PUBLISHED");
        assert.ok(afterSuccess.publishedAt instanceof Date);
        assert.equal(afterSuccess.attempts, 2);
        assert.equal(afterSuccess.lastError, null);

        const consumedEvents: ParikshaEvent[] = [];
        const readSummary = await consumer.readOnce(async (evt) => {
            consumedEvents.push(evt);
        });
        assert.equal(readSummary.acknowledgedCount, 1);
        assert.equal(consumedEvents.length, 1);
        assert.equal(consumedEvents[0]?.eventId, pendingBefore.eventId);
        assert.equal(consumedEvents[0]?.traceId, traceId);
    } finally {
        await consumer.close();
        await realPublisher.close();
    }
});
