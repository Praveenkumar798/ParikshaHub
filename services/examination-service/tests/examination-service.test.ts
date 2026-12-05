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
import { createExaminationApp } from "../src/app.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createPrismaClient } from "../src/lib/prisma.js";
import { ExamOutboxPublisher, type EventPublisherPort } from "../src/outbox/outboxPublisher.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "examination");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env to derive isolated test database");
const testDatabaseUrl = process.env["TEST_EXAM_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

let testPrisma: PrismaClient;
let server: Server;
let baseUrl: string;
const testStreamPrefix = `test:exam:${randomUUID()}:`;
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

    const testPool = new Pool({ connectionString: testDatabaseUrl });
    try {
        await testPool.query('CREATE SCHEMA IF NOT EXISTS "examination"');
    } finally {
        await testPool.end();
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
        'TRUNCATE TABLE "examination"."AdmitCard", "examination"."ProcessedEvent", "examination"."OutboxEvent", "examination"."SeatAllocation", "examination"."ExamCentre", "examination"."Exam" CASCADE'
    );

    const app = createExaminationApp({ prisma: testPrisma });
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
    assert.equal(healthJson.service, "examination-service");

    const dbRes = await fetch(`${baseUrl}/health/db`);
    assert.equal(dbRes.status, 200);
    const dbJson = (await dbRes.json()) as { success: boolean; database: string };
    assert.equal(dbJson.success, true);
    assert.equal(dbJson.database, "connected");
});

test("1. Create an examination, reject invalid/duplicate codes, and save ExamScheduled outbox event", async () => {
    const code = `MPSC-${randomUUID().slice(0, 6).toUpperCase()}`;
    const traceId = `trace-${randomUUID()}`;
    const scheduledDate = new Date("2026-12-20T09:00:00.000Z").toISOString();

    const created = await postJson<{
        success: boolean;
        examId: string;
        traceId: string;
        data: { id: string; code: string; title: string; status: string };
    }>(
        "/api/exams",
        {
            code,
            title: "Maharashtra State Recruitment Exam 2026",
            description: "Combined Prelims",
            scheduledDate,
            shiftCount: 2
        },
        { "x-trace-id": traceId }
    );

    assert.equal(created.status, 201);
    assert.equal(created.json.success, true);
    assert.equal(created.json.traceId, traceId);
    assert.equal(created.json.data.code, code);
    assert.equal(created.json.data.status, "SCHEDULED");

    // Duplicate exam code -> 409
    const duplicate = await postJson<{ success: boolean }>("/api/exams", {
        code,
        title: "Duplicate Code Exam",
        scheduledDate
    });
    assert.equal(duplicate.status, 409);

    // Invalid input -> 400
    const invalid = await postJson<{ success: boolean }>("/api/exams", {
        code: "X",
        title: "No",
        scheduledDate: "not-a-date"
    });
    assert.equal(invalid.status, 400);

    // Outbox event saved
    const outbox = await testPrisma.outboxEvent.findFirst({
        where: { traceId, eventType: "ExamScheduled" }
    });
    assert.ok(outbox);
    assert.equal(outbox.status, "PENDING");
});

test("2. Create examination centres with defined capacities and retrieve exams/centres", async () => {
    const code = `UPSC-${randomUUID().slice(0, 6).toUpperCase()}`;
    const examRes = await postJson<{ examId: string }>("/api/exams", {
        code,
        title: "State Engineering Services 2026",
        scheduledDate: new Date("2026-12-28T09:30:00.000Z").toISOString(),
        shiftCount: 1
    });
    assert.equal(examRes.status, 201);
    const examId = examRes.json.examId;

    const centre1 = await postJson<{
        success: boolean;
        data: { id: string; code: string; capacity: number; allocatedCount: number; availableSeats: number };
    }>(`/api/exams/${examId}/centres`, {
        code: "PUNE-01",
        name: "Fergusson College Centre",
        city: "Pune",
        capacity: 120
    });
    assert.equal(centre1.status, 201);
    assert.equal(centre1.json.data.capacity, 120);
    assert.equal(centre1.json.data.allocatedCount, 0);
    assert.equal(centre1.json.data.availableSeats, 120);

    const centre2 = await postJson<{
        success: boolean;
        data: { id: string; code: string; capacity: number; availableSeats: number };
    }>(`/api/exams/${examId}/centres`, {
        code: "MUM-01",
        name: "Elphinstone College Centre",
        city: "Mumbai",
        capacity: 80
    });
    assert.equal(centre2.status, 201);

    // Invalid capacity <= 0 -> 400
    const invalidCapacity = await postJson<{ success: boolean }>(`/api/exams/${examId}/centres`, {
        code: "NAG-01",
        name: "Invalid Centre",
        city: "Nagpur",
        capacity: 0
    });
    assert.equal(invalidCapacity.status, 400);

    // Duplicate centre code in same exam -> 409
    const dupCentre = await postJson<{ success: boolean }>(`/api/exams/${examId}/centres`, {
        code: "PUNE-01",
        name: "Duplicate",
        city: "Pune",
        capacity: 50
    });
    assert.equal(dupCentre.status, 409);

    const getCentresRes = await fetch(`${baseUrl}/api/exams/${examId}/centres`);
    assert.equal(getCentresRes.status, 200);
    const getCentresJson = (await getCentresRes.json()) as {
        success: boolean;
        data: Array<{ code: string; capacity: number }>;
    };
    assert.equal(getCentresJson.data.length, 2);
    assert.equal(getCentresJson.data[0]?.code, "MUM-01");
    assert.equal(getCentresJson.data[1]?.code, "PUNE-01");

    const getExamRes = await fetch(`${baseUrl}/api/exams/${examId}`);
    assert.equal(getExamRes.status, 200);
    const getExamJson = (await getExamRes.json()) as {
        success: boolean;
        data: { totalCapacity: number; totalAllocated: number; availableSeats: number };
    };
    assert.equal(getExamJson.data.totalCapacity, 200);
    assert.equal(getExamJson.data.totalAllocated, 0);
    assert.equal(getExamJson.data.availableSeats, 200);

    const listRes = await fetch(`${baseUrl}/api/exams`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { success: boolean; data: Array<{ id: string }> };
    assert.ok(listJson.data.some((e) => e.id === examId));
});

test("ExamOutboxPublisher handles failure safely and preserves traceId on retry", async () => {
    await testPrisma.outboxEvent.updateMany({
        where: { status: "PENDING" },
        data: { status: "PUBLISHED", publishedAt: new Date() }
    });

    const traceId = `trace-${randomUUID()}`;
    const examRes = await postJson<{ examId: string }>(
        "/api/exams",
        {
            code: `OBX-${randomUUID().slice(0, 6).toUpperCase()}`,
            title: "Outbox Exam Test",
            scheduledDate: new Date("2026-12-30T10:00:00.000Z").toISOString()
        },
        { "x-trace-id": traceId }
    );
    assert.equal(examRes.status, 201);

    const failingPublisher: EventPublisherPort = {
        async publish() {
            throw new Error("Simulated Redis outage");
        }
    };
    const failingOutbox = new ExamOutboxPublisher({
        prisma: testPrisma,
        schemaName: "examination",
        publisher: failingPublisher,
        streamPrefix: testStreamPrefix
    });
    const failed = await failingOutbox.publishPendingBatch();
    assert.equal(failed.failedCount, 1);

    const pendingRow = await testPrisma.outboxEvent.findFirst({ where: { traceId } });
    assert.ok(pendingRow);
    assert.equal(pendingRow.status, "PENDING");
    assert.equal(pendingRow.publishedAt, null);

    await testPrisma.outboxEvent.update({
        where: { id: pendingRow.id },
        data: { nextAttemptAt: new Date(Date.now() - 1000) }
    });

    const targetStream = getStreamForEvent("ExamScheduled", testStreamPrefix);
    createdStreams.add(targetStream);

    const realPublisher = new RedisEventPublisher();
    const realOutbox = new ExamOutboxPublisher({
        prisma: testPrisma,
        schemaName: "examination",
        publisher: realPublisher,
        streamPrefix: testStreamPrefix
    });
    const consumer = new RedisStreamConsumer({
        stream: targetStream,
        group: `group-${randomUUID()}`,
        consumerName: "exam-outbox-test"
    });

    try {
        await consumer.init();
        const published = await realOutbox.publishPendingBatch();
        assert.equal(published.publishedCount, 1);

        const received: ParikshaEvent[] = [];
        const readSummary = await consumer.readOnce((evt) => {
            received.push(evt);
        });
        assert.equal(readSummary.acknowledgedCount, 1);
        assert.equal(received[0]?.traceId, traceId);
        assert.equal(received[0]?.eventType, "ExamScheduled");
    } finally {
        await consumer.close();
        await realPublisher.close();
    }
});
