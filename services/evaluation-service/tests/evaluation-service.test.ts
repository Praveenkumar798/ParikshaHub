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
import { createEvaluationApp } from "../src/app.js";
import { DEFAULT_NORMALIZATION_RULES_V1, normalizeAnswer } from "../src/domain/normalization.js";
import type { PrismaClient } from "../src/generated/prisma/client.js";
import { createPrismaClient } from "../src/lib/prisma.js";
import { EvaluationOutboxPublisher } from "../src/outbox/outboxPublisher.js";
import { ResultPublisher } from "../src/results/resultPublisher.js";

function buildTestDatabaseUrl(devUrl: string): string {
    const url = new URL(devUrl);
    url.pathname = "/parikshahub_test";
    url.searchParams.set("schema", "evaluation");
    return url.toString();
}

const devDatabaseUrl = process.env["DATABASE_URL"];
assert.ok(devDatabaseUrl, "DATABASE_URL must be set in .env");
const testDatabaseUrl = process.env["TEST_EVAL_DATABASE_URL"] ?? buildTestDatabaseUrl(devDatabaseUrl);

let testPrisma: PrismaClient;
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

    const setupPool = new Pool({ connectionString: testDatabaseUrl });
    try {
        await setupPool.query('CREATE SCHEMA IF NOT EXISTS "evaluation"');
    } finally {
        await setupPool.end();
    }

    execFileSync(process.execPath, ["./node_modules/prisma/build/index.js", "migrate", "deploy"], {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: testDatabaseUrl },
        stdio: "pipe"
    });

    testPrisma = createPrismaClient(testDatabaseUrl);
    await testPrisma.$executeRawUnsafe(
        'TRUNCATE TABLE "evaluation"."ResultBatch", "evaluation"."ExamEvaluationConfig", "evaluation"."AnswerSheetScore", "evaluation"."AnswerKeyQuestion", "evaluation"."AnswerKeyVersion", "evaluation"."ProcessedEvent", "evaluation"."OutboxEvent" CASCADE'
    );

    const app = createEvaluationApp({ prisma: testPrisma });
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
    if (testPrisma) {
        await testPrisma.$disconnect();
    }
});

test("GET /health and GET /health/db return healthy responses", async () => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    const dbHealth = await fetch(`${baseUrl}/health/db`);
    assert.equal(dbHealth.status, 200);
    const dbJson = (await dbHealth.json()) as { database: string };
    assert.equal(dbJson.database, "connected");
});

test("3. Answer-key version creation preserves immutable history across updates", async () => {
    const examId = randomUUID();

    const v1Res = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            normalizationVersion: "v1",
            questions: [
                { questionNumber: 1, correctAnswer: " a ", marksCorrect: 2, marksIncorrect: 0.5 },
                { questionNumber: 2, correctAnswer: "b", marksCorrect: 2, marksIncorrect: 0.5 }
            ]
        })
    });
    assert.equal(v1Res.status, 201);
    const v1 = (await v1Res.json()) as {
        data: { version: number; status: string; questions: Array<{ correctAnswer: string }> };
    };
    assert.equal(v1.data.version, 1);
    assert.equal(v1.data.status, "PUBLISHED");
    assert.equal(v1.data.questions[0]?.correctAnswer, "A");

    // Publish updated answer key v2 -> must create v2 and mark v1 SUPERSEDED without overwriting v1!
    const v2Res = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            isFinal: true,
            normalizationVersion: "v1",
            questions: [
                { questionNumber: 1, correctAnswer: "A", marksCorrect: 2, marksIncorrect: 0.5 },
                { questionNumber: 2, correctAnswer: "C", acceptedAnswers: ["B", "C"], marksCorrect: 2, marksIncorrect: 0.5 }
            ]
        })
    });
    assert.equal(v2Res.status, 201);
    const v2 = (await v2Res.json()) as { data: { version: number; isFinal: boolean; status: string } };
    assert.equal(v2.data.version, 2);
    assert.equal(v2.data.isFinal, true);

    const listRes = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/answer-keys`);
    assert.equal(listRes.status, 200);
    const list = (await listRes.json()) as {
        data: Array<{ version: number; status: string; questions: Array<{ correctAnswer: string }> }>;
    };
    assert.equal(list.data.length, 2);
    assert.equal(list.data[0]?.version, 2);
    assert.equal(list.data[0]?.status, "PUBLISHED");
    assert.equal(list.data[1]?.version, 1);
    assert.equal(list.data[1]?.status, "SUPERSEDED");
    assert.equal(list.data[1]?.questions[1]?.correctAnswer, "B");
});

test("4. Answer normalization applies trim, case folding, whitespace collapse, empty tokens, and aliases", () => {
    assert.equal(normalizeAnswer("  b  ", DEFAULT_NORMALIZATION_RULES_V1), "B");
    assert.equal(normalizeAnswer("   ", DEFAULT_NORMALIZATION_RULES_V1), null);
    assert.equal(normalizeAnswer("N/A", DEFAULT_NORMALIZATION_RULES_V1), null);
    assert.equal(normalizeAnswer("-", DEFAULT_NORMALIZATION_RULES_V1), null);
    assert.equal(
        normalizeAnswer(" option   a ", {
            ...DEFAULT_NORMALIZATION_RULES_V1,
            aliases: { "OPTION A": "A" }
        }),
        "A"
    );
});

test("12 & 13. Partial results are never published; final results publish when complete + publishAt reached and remain readable", async () => {
    const examId = randomUUID();
    const traceId = `trace-${randomUUID()}`;

    // Create final answer key
    const keyRes = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            isFinal: true,
            normalizationVersion: "v1",
            questions: [{ questionNumber: 1, correctAnswer: "A", marksCorrect: 4, marksIncorrect: 1 }]
        })
    });
    const keyJson = (await keyRes.json()) as { data: { id: string; version: number } };

    // Configure expected 2 answer sheets and future publishAt
    const futurePublishAt = new Date(Date.now() + 60_000).toISOString();
    const cfgRes = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/config`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
            expectedAnswerSheetCount: 2,
            publishAt: futurePublishAt
        })
    });
    assert.equal(cfgRes.status, 200);

    // Score 1 of 2 sheets (partial)
    const sheet1Id = randomUUID();
    await testPrisma.answerSheetScore.create({
        data: {
            evaluationJobId: randomUUID(),
            answerSheetId: sheet1Id,
            examId,
            candidateId: randomUUID(),
            rollNumber: "EXM-0001",
            storageKey: `scans/${examId}/1.pdf`,
            answerKeyVersionId: keyJson.data.id,
            answerKeyVersionNumber: keyJson.data.version,
            normalizationVersion: "v1",
            rawScore: 4,
            netScore: 4,
            maxScore: 4,
            correctCount: 1,
            incorrectCount: 0,
            unattemptedCount: 0,
            questionBreakdown: [],
            traceId
        }
    });

    const resultPublisher = new ResultPublisher({ prisma: testPrisma, schemaName: "evaluation" });

    // Even if we pass a timestamp past publishAt, 1/2 scored must NOT publish partial results!
    const partialAttempt = await resultPublisher.publishReadyResults(new Date(Date.now() + 120_000), traceId);
    assert.equal(partialAttempt.publishedExams.includes(examId), false);

    // Score 2nd sheet
    await testPrisma.answerSheetScore.create({
        data: {
            evaluationJobId: randomUUID(),
            answerSheetId: randomUUID(),
            examId,
            candidateId: randomUUID(),
            rollNumber: "EXM-0002",
            storageKey: `scans/${examId}/2.pdf`,
            answerKeyVersionId: keyJson.data.id,
            answerKeyVersionNumber: keyJson.data.version,
            normalizationVersion: "v1",
            rawScore: 0,
            netScore: -1,
            maxScore: 4,
            correctCount: 0,
            incorrectCount: 1,
            unattemptedCount: 0,
            questionBreakdown: [],
            traceId
        }
    });

    // Before publishAt -> must still wait
    const earlyAttempt = await resultPublisher.publishReadyResults(new Date(), traceId);
    assert.equal(earlyAttempt.publishedExams.includes(examId), false);

    // After publishAt with 2/2 scored -> publishes ResultBatch + ResultPublished outbox event
    const readyAttempt = await resultPublisher.publishReadyResults(new Date(Date.now() + 120_000), traceId);
    assert.equal(readyAttempt.publishedExams.includes(examId), true);

    // Verify ResultPublished event via outbox
    const streamPrefix = `test:res:${randomUUID()}:`;
    const targetStream = getStreamForEvent("ResultPublished", streamPrefix);
    createdStreams.add(targetStream);
    const outbox = new EvaluationOutboxPublisher({
        prisma: testPrisma,
        schemaName: "evaluation",
        publisher: new RedisEventPublisher({ client: redisAdmin, streamPrefix }),
        streamPrefix
    });
    const consumer = new RedisStreamConsumer({
        stream: targetStream,
        group: `group-${randomUUID()}`,
        consumerName: "result-test-consumer"
    });
    try {
        await consumer.init();
        await outbox.publishPendingBatch();
        const events: ParikshaEvent[] = [];
        await consumer.readOnce((e) => {
            events.push(e);
        });
        assert.equal(events.some((e) => e.eventType === "ResultPublished" && e.traceId === traceId), true);
    } finally {
        await consumer.close();
        await outbox.close();
    }

    // 13. Results & status remain readable via HTTP API (scoring worker offline)
    const statusRes = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
        data: { resultPublished: boolean; scoredForActiveKey: number };
    };
    assert.equal(statusJson.data.resultPublished, true);
    assert.equal(statusJson.data.scoredForActiveKey, 2);

    const resultsRes = await fetch(`${baseUrl}/api/evaluations/exams/${examId}/results`);
    assert.equal(resultsRes.status, 200);
    const resultsJson = (await resultsRes.json()) as {
        data: { resultPublished: boolean; scores: Array<{ answerKeyVersionNumber: number; normalizationVersion: string }> };
    };
    assert.equal(resultsJson.data.resultPublished, true);
    assert.equal(resultsJson.data.scores.length, 2);
    assert.equal(resultsJson.data.scores[0]?.answerKeyVersionNumber, 1);
    assert.equal(resultsJson.data.scores[0]?.normalizationVersion, "v1");

    const sheetRes = await fetch(`${baseUrl}/api/evaluations/sheets/${sheet1Id}`);
    assert.equal(sheetRes.status, 200);
});
