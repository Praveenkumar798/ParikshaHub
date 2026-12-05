import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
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
import { ResultPublisher } from "../../services/evaluation-service/dist/results/resultPublisher.js";
import { createScanningHubApp } from "../../simulators/scanning-hub/dist/app.js";
import { ScanOutboxPublisher } from "../../simulators/scanning-hub/dist/outbox.js";
import { S3ScanStorage } from "../../simulators/scanning-hub/dist/storage.js";
import { S3ObjectStorage } from "../../workers/admit-card-worker/dist/storage.js";
import { AdmitCardWorker } from "../../workers/admit-card-worker/dist/worker.js";
import { AllocationWorker } from "../../workers/allocation-worker/dist/worker.js";
import { PaymentWorker } from "../../workers/payment-worker/dist/worker.js";
import { S3ScanReader } from "../../workers/scoring-worker/dist/storage.js";
import { ScoringWorker } from "../../workers/scoring-worker/dist/worker.js";
import {
    cleanupMinioBucket,
    cleanupRedisKeys,
    ensureTestInfrastructureReady,
    getS3CredentialsFromEnv,
    resetTestDatabase,
    startEphemeralServer,
    type TestDbUrls
} from "../scenarios/helpers/env.js";

function createSeededRng(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const INVARIANT_SEED = Number.parseInt(process.env["INVARIANT_SEED"] ?? "20261205", 10);

let urls: TestDbUrls;
let redisAdmin: ReturnType<typeof createRedisClient>;
const createdKeys: string[] = [];
const createdBuckets: string[] = [];

before(async () => {
    urls = await ensureTestInfrastructureReady();
    await resetTestDatabase(urls);
    redisAdmin = createRedisClient();
});

after(async () => {
    await cleanupRedisKeys(createdKeys);
    for (const bucket of createdBuckets) {
        await cleanupMinioBucket(bucket);
    }
    if (redisAdmin) {
        await closeRedisClient(redisAdmin);
    }
});

test("DLQ consistency across all 4 workers (malformed XAUTOCLAIM recovery and permanent domain failures)", async () => {
    const publicPool = new Pool({ connectionString: urls.publicUrl });
    const examPool = new Pool({ connectionString: urls.examinationUrl });
    const evalPool = new Pool({ connectionString: urls.evaluationUrl });
    const s3Creds = getS3CredentialsFromEnv();
    const bucket = `parikshahub-inv-dlq-${randomUUID().slice(0, 8)}`;
    createdBuckets.push(bucket);

    const acStorage = new S3ObjectStorage({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3Bucket: bucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });
    const scanReader = new S3ScanReader({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: bucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });

    try {
        await acStorage.ensureBucket();

        // 1) PaymentWorker: missing paymentId (permanent) + malformed stale XAUTOCLAIM
        const pPrefix = `inv:dlq:pay:${randomUUID()}:`;
        const pStream = getStreamForEvent("PaymentRequested", pPrefix);
        createdKeys.push(pStream, `${pStream}:dlq`);
        const pGroup = `g-${randomUUID()}`;
        const payPub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: pPrefix });
        const pw1 = new PaymentWorker({
            pool: publicPool,
            streamPrefix: pPrefix,
            config: { databaseUrl: urls.publicUrl, consumerGroup: pGroup, consumerName: "pw-1" },
            gatewayClient: {
                async charge() {
                    throw new Error("Should not call gateway for missing payment");
                }
            }
        });
        const pw2 = new PaymentWorker({
            pool: publicPool,
            streamPrefix: pPrefix,
            config: { databaseUrl: urls.publicUrl, consumerGroup: pGroup, consumerName: "pw-2" },
            gatewayClient: {
                async charge() {
                    throw new Error("Should not call gateway");
                }
            }
        });
        await pw1.init();
        await pw2.init();
        await payPub.publish(
            createEvent({
                eventType: "PaymentRequested",
                traceId: `trace-dlq-${randomUUID()}`,
                payload: {
                    paymentId: randomUUID(),
                    applicationId: randomUUID(),
                    candidateId: randomUUID(),
                    examId: randomUUID(),
                    amountInPaise: 50000,
                    currency: "INR",
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream: pStream }
        );
        // Simulate a stale malformed message claimed by another consumer via XAUTOCLAIM
        const badMsgId = await redisAdmin.xadd(pStream, "*", "envelope", "{corrupt-json");
        await redisAdmin.xreadgroup("GROUP", pGroup, "dead-consumer", "COUNT", "1", "STREAMS", pStream, ">");
        const pBatch = await pw1.readNewBatch();
        assert.equal(pBatch.deadLetteredCount, 1);
        const pRecovery = await pw2.recoverPendingMessages(0);
        assert.equal(pRecovery.claimedDeadLetteredCount, 1);
        assert.equal(await redisAdmin.xlen(`${pStream}:dlq`), 2);
        assert.equal(((await redisAdmin.xpending(pStream, pGroup)) as [number])[0], 0);
        assert.ok(badMsgId);
        await pw1.close();
        await pw2.close();

        // 2) AllocationWorker: CANCELLED exam (permanent) + malformed XAUTOCLAIM
        const cancelledExamId = randomUUID();
        await examPool.query(
            `INSERT INTO "examination"."Exam" ("id", "code", "title", "scheduledDate", "shiftCount", "status", "createdAt", "updatedAt")
             VALUES ($1, $2, 'Cancelled Exam', NOW(), 1, 'CANCELLED'::"examination"."ExamStatus", NOW(), NOW())`,
            [cancelledExamId, `CAN-${randomUUID().slice(0, 6).toUpperCase()}`]
        );
        const aPrefix = `inv:dlq:alloc:${randomUUID()}:`;
        const aStream = getStreamForEvent("PaymentCompleted", aPrefix);
        createdKeys.push(aStream, `${aStream}:dlq`);
        const aGroup = `g-${randomUUID()}`;
        const allocPub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: aPrefix });
        const aw1 = new AllocationWorker({
            pool: examPool,
            streamPrefix: aPrefix,
            config: { databaseUrl: urls.examinationUrl, schemaName: "examination", consumerGroup: aGroup, consumerName: "aw-1" }
        });
        const aw2 = new AllocationWorker({
            pool: examPool,
            streamPrefix: aPrefix,
            config: { databaseUrl: urls.examinationUrl, schemaName: "examination", consumerGroup: aGroup, consumerName: "aw-2" }
        });
        await aw1.init();
        await aw2.init();
        await allocPub.publish(
            createEvent({
                eventType: "PaymentCompleted",
                traceId: `trace-alloc-dlq-${randomUUID()}`,
                payload: {
                    paymentId: randomUUID(),
                    applicationId: randomUUID(),
                    candidateId: randomUUID(),
                    examId: cancelledExamId,
                    transactionRef: "PGW-CAN-1",
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            }),
            { stream: aStream }
        );
        await redisAdmin.xadd(aStream, "*", "envelope", "{corrupt-alloc");
        await redisAdmin.xreadgroup("GROUP", aGroup, "dead-consumer", "COUNT", "1", "STREAMS", aStream, ">");
        const aBatch = await aw1.readNewBatch();
        assert.equal(aBatch.deadLetteredCount, 1);
        const aRecovery = await aw2.recoverPendingMessages(0);
        assert.equal(aRecovery.claimedDeadLetteredCount, 1);
        assert.equal(await redisAdmin.xlen(`${aStream}:dlq`), 2);
        assert.equal(((await redisAdmin.xpending(aStream, aGroup)) as [number])[0], 0);
        await aw1.close();
        await aw2.close();

        // 3) AdmitCardWorker: missing allocation + malformed XAUTOCLAIM
        const acPrefix = `inv:dlq:ac:${randomUUID()}:`;
        const acStream = getStreamForEvent("AdmitCardGenerationRequested", acPrefix);
        createdKeys.push(acStream, `${acStream}:dlq`);
        const acGroup = `g-${randomUUID()}`;
        const acPub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: acPrefix });
        const ac1 = new AdmitCardWorker({
            pool: examPool,
            storage: acStorage,
            streamPrefix: acPrefix,
            config: {
                databaseUrl: urls.examinationUrl,
                schemaName: "examination",
                s3Bucket: bucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                applicationServiceUrl: "",
                consumerGroup: acGroup,
                consumerName: "ac-1"
            }
        });
        const ac2 = new AdmitCardWorker({
            pool: examPool,
            storage: acStorage,
            streamPrefix: acPrefix,
            config: {
                databaseUrl: urls.examinationUrl,
                schemaName: "examination",
                s3Bucket: bucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                applicationServiceUrl: "",
                consumerGroup: acGroup,
                consumerName: "ac-2"
            }
        });
        await ac1.init();
        await ac2.init();
        await acPub.publish(
            createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId: `trace-ac-dlq-${randomUUID()}`,
                payload: {
                    requestId: randomUUID(),
                    applicationId: randomUUID(),
                    candidateId: randomUUID(),
                    examId: cancelledExamId,
                    requestedAt: new Date().toISOString()
                }
            }),
            { stream: acStream }
        );
        await redisAdmin.xadd(acStream, "*", "envelope", "{corrupt-ac");
        await redisAdmin.xreadgroup("GROUP", acGroup, "dead-consumer", "COUNT", "1", "STREAMS", acStream, ">");
        const acBatch = await ac1.readNewBatch();
        assert.equal(acBatch.deadLetteredCount, 1);
        const acRecovery = await ac2.recoverPendingMessages(0);
        assert.equal(acRecovery.claimedDeadLetteredCount, 1);
        assert.equal(await redisAdmin.xlen(`${acStream}:dlq`), 2);
        assert.equal(((await redisAdmin.xpending(acStream, acGroup)) as [number])[0], 0);
        await ac1.close();
        await ac2.close();

        // 4) ScoringWorker: missing scan in S3 (ScanNotFoundError) + malformed XAUTOCLAIM
        const scExamId = randomUUID();
        const scKeyId = randomUUID();
        await evalPool.query(
            `INSERT INTO "evaluation"."AnswerKeyVersion" ("id", "examId", "version", "normalizationVersion", "normalizationRules", "status", "isFinal", "publishedAt", "createdAt")
             VALUES ($1, $2, 1, 'v1', '{"version":"v1","trim":true,"caseMode":"UPPER","collapseWhitespace":true,"emptyTokens":[""]}'::jsonb, 'PUBLISHED'::"evaluation"."AnswerKeyStatus", true, NOW(), NOW())`,
            [scKeyId, scExamId]
        );
        await evalPool.query(
            `INSERT INTO "evaluation"."AnswerKeyQuestion" ("id", "answerKeyVersionId", "shiftNumber", "questionNumber", "questionCode", "correctAnswer", "acceptedAnswers", "isDropped", "marksCorrect", "marksIncorrect", "marksUnattempted")
             VALUES ($1, $2, 1, 1, 'Q1', 'A', '["A"]'::jsonb, false, 1, 0.25, 0)`,
            [randomUUID(), scKeyId]
        );
        const scPrefix = `inv:dlq:sc:${randomUUID()}:`;
        const scStream = getStreamForEvent("AnswerSheetUploaded", scPrefix);
        createdKeys.push(scStream, `${scStream}:dlq`);
        const scGroup = `g-${randomUUID()}`;
        const scPub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: scPrefix });
        const sw1 = new ScoringWorker({
            pool: evalPool,
            scanReader,
            streamPrefix: scPrefix,
            config: {
                databaseUrl: urls.evaluationUrl,
                schemaName: "evaluation",
                s3ScanBucket: bucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                consumerGroup: scGroup,
                consumerName: "sw-1"
            }
        });
        const sw2 = new ScoringWorker({
            pool: evalPool,
            scanReader,
            streamPrefix: scPrefix,
            config: {
                databaseUrl: urls.evaluationUrl,
                schemaName: "evaluation",
                s3ScanBucket: bucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                consumerGroup: scGroup,
                consumerName: "sw-2"
            }
        });
        await sw1.init();
        await sw2.init();
        await scPub.publish(
            createEvent({
                eventType: "AnswerSheetUploaded",
                traceId: `trace-sc-dlq-${randomUUID()}`,
                payload: {
                    answerSheetId: randomUUID(),
                    examId: scExamId,
                    candidateId: randomUUID(),
                    rollNumber: "DLQ-001",
                    storageKey: "scans/does-not-exist.pdf",
                    uploadedAt: new Date().toISOString()
                }
            }),
            { stream: scStream }
        );
        await redisAdmin.xadd(scStream, "*", "envelope", "{corrupt-sc");
        await redisAdmin.xreadgroup("GROUP", scGroup, "dead-consumer", "COUNT", "1", "STREAMS", scStream, ">");
        const scBatch = await sw1.readNewBatch();
        assert.equal(scBatch.deadLetteredCount, 1);
        const scRecovery = await sw2.recoverPendingMessages(0);
        assert.equal(scRecovery.claimedDeadLetteredCount, 1);
        assert.equal(await redisAdmin.xlen(`${scStream}:dlq`), 2);
        assert.equal(((await redisAdmin.xpending(scStream, scGroup)) as [number])[0], 0);
        await sw1.close();
        await sw2.close();
    } finally {
        acStorage.close();
        scanReader.close();
        await publicPool.end();
        await examPool.end();
        await evalPool.end();
    }
});

test("Randomized concurrent allocations preserve Invariants 2 & 3 across seeded random action sequences", async () => {
    const rng = createSeededRng(INVARIANT_SEED);
    const examPool = new Pool({ connectionString: urls.examinationUrl });

    const examId = randomUUID();
    const examCode = `RND-${randomUUID().slice(0, 6).toUpperCase()}`;
    await examPool.query(
        `INSERT INTO "examination"."Exam" ("id", "code", "title", "scheduledDate", "shiftCount", "status", "createdAt", "updatedAt")
         VALUES ($1, $2, 'Randomized Allocation Invariant Exam', NOW(), 2, 'SCHEDULED'::"examination"."ExamStatus", NOW(), NOW())`,
        [examId, examCode]
    );

    const centres = [
        { id: randomUUID(), code: "C1", district: "PUNE", accessible: true, shiftCaps: [4, 4] },
        { id: randomUUID(), code: "C2", district: "PUNE", accessible: false, shiftCaps: [4, 4] },
        { id: randomUUID(), code: "C3", district: "MUMBAI", accessible: true, shiftCaps: [3, 3] },
        { id: randomUUID(), code: "C4", district: "NAGPUR", accessible: true, shiftCaps: [3, 3] }
    ];

    for (const c of centres) {
        const totalCap = c.shiftCaps.reduce((a, b) => a + b, 0);
        await examPool.query(
            `INSERT INTO "examination"."ExamCentre" ("id", "examId", "code", "name", "city", "district", "accessibilitySupported", "capacity", "allocatedCount", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $3, $4, $4, $5, $6, 0, NOW(), NOW())`,
            [c.id, examId, c.code, c.district, c.accessible, totalCap]
        );
        for (let s = 0; s < c.shiftCaps.length; s += 1) {
            await examPool.query(
                `INSERT INTO "examination"."ExamCentreShift" ("id", "centreId", "shiftNumber", "capacity", "allocatedCount")
                 VALUES ($1, $2, $3, $4, 0)`,
                [randomUUID(), c.id, s + 1, c.shiftCaps[s]!]
            );
        }
    }

    const prefix = `inv:rnd:alloc:${randomUUID()}:`;
    const stream = getStreamForEvent("PaymentCompleted", prefix);
    createdKeys.push(stream, `${stream}:dlq`);
    const group = `rnd-alloc-group-${randomUUID()}`;

    const pub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: prefix });
    const w1 = new AllocationWorker({
        pool: examPool,
        streamPrefix: prefix,
        config: { databaseUrl: urls.examinationUrl, schemaName: "examination", consumerGroup: group, consumerName: "rnd-w1" }
    });
    const w2 = new AllocationWorker({
        pool: examPool,
        streamPrefix: prefix,
        config: { databaseUrl: urls.examinationUrl, schemaName: "examination", consumerGroup: group, consumerName: "rnd-w2" }
    });

    try {
        await w1.init();
        await w2.init();

        const applicantPool = Array.from({ length: 34 }, () => ({
            applicationId: randomUUID(),
            candidateId: randomUUID()
        }));
        const createdEvents = applicantPool.map((a) =>
            createEvent({
                eventType: "PaymentCompleted",
                traceId: `trace-rnd-${a.applicationId}`,
                payload: {
                    paymentId: randomUUID(),
                    applicationId: a.applicationId,
                    candidateId: a.candidateId,
                    examId,
                    transactionRef: `PGW-RND-${a.applicationId.slice(-6)}`,
                    amountInPaise: 50000,
                    paidAt: new Date().toISOString()
                }
            })
        );

        // Execute 80 randomized actions: new events, duplicate events, concurrent worker reads, and recoveries
        const totalActions = 80;
        let cursor = 0;
        for (let step = 0; step < totalActions; step += 1) {
            const roll = rng();
            if (roll < 0.45 && cursor < createdEvents.length) {
                await pub.publish(createdEvents[cursor]!, { stream });
                cursor += 1;
            } else if (roll < 0.65 && cursor > 0) {
                // Random duplicate delivery (same or new eventId for previously seen application)
                const idx = Math.floor(rng() * cursor);
                const orig = createdEvents[idx]!;
                const replay =
                    rng() < 0.5
                        ? orig
                        : createEvent({
                              eventType: "PaymentCompleted",
                              traceId: orig.traceId,
                              payload: orig.payload
                          });
                await pub.publish(replay, { stream });
            } else if (roll < 0.9) {
                // Concurrent reads from two competing workers in the same consumer group
                await Promise.allSettled([w1.readNewBatch(2, 0), w2.readNewBatch(2, 0)]);
            } else {
                await Promise.allSettled([w1.recoverPendingMessages(0), w2.recoverPendingMessages(0)]);
            }
        }

        // Flush remaining queued events
        while (cursor < createdEvents.length) {
            await pub.publish(createdEvents[cursor]!, { stream });
            cursor += 1;
        }
        for (let i = 0; i < 20; i += 1) {
            const [b1, b2] = await Promise.all([w1.readNewBatch(5, 0), w2.readNewBatch(5, 0)]);
            if (b1.receivedCount === 0 && b2.receivedCount === 0) {
                break;
            }
        }

        // Invariant 2: No centre or shift exceeded capacity
        const badShifts = await examPool.query(
            `SELECT ecs."id"
             FROM "examination"."ExamCentreShift" ecs
             INNER JOIN "examination"."ExamCentre" ec ON ec."id" = ecs."centreId"
             WHERE ec."examId" = $1 AND ecs."allocatedCount" > ecs."capacity"`,
            [examId]
        );
        assert.equal(badShifts.rowCount, 0);

        const badCentres = await examPool.query(
            `SELECT "id" FROM "examination"."ExamCentre" WHERE "examId" = $1 AND "allocatedCount" > "capacity"`,
            [examId]
        );
        assert.equal(badCentres.rowCount, 0);

        // Invariant 3: Each candidate holds at most 1 seat and allocated counts match SeatAllocation count
        const dupSeats = await examPool.query(
            `SELECT "applicationId", COUNT(*)::int AS cnt
             FROM "examination"."SeatAllocation"
             WHERE "examId" = $1
             GROUP BY "applicationId"
             HAVING COUNT(*) > 1`,
            [examId]
        );
        assert.equal(dupSeats.rowCount, 0);

        const allocCountRes = await examPool.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM "examination"."SeatAllocation" WHERE "examId" = $1`,
            [examId]
        );
        const centreSumRes = await examPool.query<{ total: number }>(
            `SELECT COALESCE(SUM("allocatedCount"), 0)::int AS total FROM "examination"."ExamCentre" WHERE "examId" = $1`,
            [examId]
        );
        assert.equal(allocCountRes.rows[0]?.cnt, centreSumRes.rows[0]?.total);
        // Total capacity across all 4 centres = 8 + 8 + 6 + 6 = 28, applicants = 34 -> exactly 28 allocated, 0 overfill
        assert.equal(allocCountRes.rows[0]?.cnt, 28);

        console.log(
            `[Randomized Allocation Invariants] seed=${INVARIANT_SEED} actions=${totalActions} allocated=${allocCountRes.rows[0]?.cnt}/28 capacity_exceeded=0 duplicates=0`
        );
    } finally {
        await w1.close();
        await w2.close();
        await examPool.end();
    }
});

test("Randomized duplicate, interrupted uploads, scoring & worker restarts preserve Invariant 4", async () => {
    const rng = createSeededRng(INVARIANT_SEED + 1);
    const evalPrisma = createEvalPrisma(urls.evaluationUrl);
    const scanPool = new Pool({ connectionString: urls.scanningUrl });
    const evalPool = new Pool({ connectionString: urls.evaluationUrl });
    const s3Creds = getS3CredentialsFromEnv();
    const bucket = `parikshahub-inv-rnd-scan-${randomUUID().slice(0, 8)}`;
    createdBuckets.push(bucket);

    const storage = new S3ScanStorage({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: bucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });
    const scanReader = new S3ScanReader({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: bucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });

    const evalServer = await startEphemeralServer(createEvaluationApp({ prisma: evalPrisma }));
    const scanApp = createScanningHubApp({
        pool: scanPool,
        storage,
        config: {
            databaseUrl: urls.scanningUrl,
            schemaName: "scanning",
            s3ScanBucket: bucket,
            delayMs: 0
        }
    });
    const scanServer = await startEphemeralServer(scanApp.app);

    const prefix = `inv:rnd:scan:${randomUUID()}:`;
    const stream = getStreamForEvent("AnswerSheetUploaded", prefix);
    const dlqStream = `${stream}:dlq`;
    createdKeys.push(stream, dlqStream);
    const group = `rnd-score-group-${randomUUID()}`;

    const outbox = new ScanOutboxPublisher({
        pool: scanPool,
        schemaName: "scanning",
        publisher: new RedisEventPublisher({ client: redisAdmin, streamPrefix: prefix }),
        streamPrefix: prefix
    });

    const examId = randomUUID();
    let transientFailureEnabled = false;
    const flakyReader = {
        bucket,
        close: () => {},
        async getScanBuffer(key: string) {
            if (transientFailureEnabled && rng() < 0.5) {
                throw new Error("Simulated transient storage glitch");
            }
            return scanReader.getScanBuffer(key);
        }
    };

    const makeWorker = (name: string) =>
        new ScoringWorker({
            pool: evalPool,
            scanReader: flakyReader,
            streamPrefix: prefix,
            config: {
                databaseUrl: urls.evaluationUrl,
                schemaName: "evaluation",
                s3ScanBucket: bucket,
                s3AccessKeyId: s3Creds.accessKeyId,
                s3SecretAccessKey: s3Creds.secretAccessKey,
                consumerGroup: group,
                consumerName: name
            }
        });

    let activeWorker = makeWorker("rnd-sw-0");

    try {
        await storage.ensureBucket();
        await activeWorker.init();

        await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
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

        const validSheets = Array.from({ length: 12 }, (_, idx) => ({
            examId,
            applicationId: randomUUID(),
            candidateId: randomUUID(),
            allocationId: randomUUID(),
            rollNumber: `RND-SHEET-${idx + 1}`,
            idempotencyKey: `rnd-idem-${idx}-${randomUUID()}`,
            answers: [
                { questionNumber: 1, rawAnswer: idx % 2 === 0 ? "A" : "C" },
                { questionNumber: 2, rawAnswer: "B" }
            ],
            uploaded: false
        }));

        const totalActions = 60;
        let corruptInjected = 0;
        let restartCount = 0;

        for (let step = 0; step < totalActions; step += 1) {
            const roll = rng();
            if (roll < 0.35) {
                const pending = validSheets.filter((s) => !s.uploaded);
                if (pending.length > 0) {
                    const sheet = pending[0]!;
                    // 30% chance of interrupted upload before clean retry
                    const failFirst = rng() < 0.3;
                    const res = await fetch(`${scanServer.baseUrl}/api/scans`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({
                            ...sheet,
                            ...(failFirst ? { simulatedOutcome: "FAIL" } : {})
                        })
                    });
                    if (res.status === 201) {
                        sheet.uploaded = true;
                    }
                }
            } else if (roll < 0.55) {
                const uploaded = validSheets.filter((s) => s.uploaded);
                if (uploaded.length > 0) {
                    const sheet = uploaded[Math.floor(rng() * uploaded.length)]!;
                    const dupRes = await fetch(`${scanServer.baseUrl}/api/scans`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify(sheet)
                    });
                    assert.equal(dupRes.status, 200);
                }
            } else if (roll < 0.65 && corruptInjected < 2) {
                corruptInjected += 1;
                const s3Direct = new S3Client({
                    endpoint: s3Creds.endpoint,
                    region: s3Creds.region,
                    forcePathStyle: s3Creds.forcePathStyle,
                    credentials: { accessKeyId: s3Creds.accessKeyId, secretAccessKey: s3Creds.secretAccessKey }
                });
                const badKey = `scans/${examId}/rnd-corrupt-${corruptInjected}.bin`;
                await s3Direct.send(new PutObjectCommand({ Bucket: bucket, Key: badKey, Body: Buffer.from("BAD") }));
                s3Direct.destroy();
                const pub = new RedisEventPublisher({ client: redisAdmin, streamPrefix: prefix });
                await pub.publish(
                    createEvent({
                        eventType: "AnswerSheetUploaded",
                        traceId: `trace-rnd-bad-${corruptInjected}`,
                        payload: {
                            answerSheetId: randomUUID(),
                            examId,
                            candidateId: randomUUID(),
                            rollNumber: `CORRUPT-${corruptInjected}`,
                            storageKey: badKey,
                            uploadedAt: new Date().toISOString()
                        }
                    }),
                    { stream }
                );
            } else if (roll < 0.85) {
                await outbox.publishPendingBatch();
                transientFailureEnabled = rng() < 0.4;
                await activeWorker.readNewBatch(3, 0);
            } else {
                // Worker restart + XAUTOCLAIM recovery
                await activeWorker.close();
                restartCount += 1;
                activeWorker = makeWorker(`rnd-sw-${restartCount}`);
                await activeWorker.init();
                transientFailureEnabled = false;
                await activeWorker.recoverPendingMessages(0);
            }
        }

        // Complete all remaining valid uploads and drain cleanly with healthy storage
        transientFailureEnabled = false;
        for (const sheet of validSheets.filter((s) => !s.uploaded)) {
            const res = await fetch(`${scanServer.baseUrl}/api/scans`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(sheet)
            });
            assert.equal(res.status, 201);
            sheet.uploaded = true;
        }
        await outbox.publishPendingBatch();
        await activeWorker.recoverPendingMessages(0);
        for (let i = 0; i < 10; i += 1) {
            const b = await activeWorker.readNewBatch(10, 0);
            if (b.receivedCount === 0) {
                break;
            }
        }

        // Verify Invariant 4: every valid sheet scored once, 0 duplicates, 0 lost, corrupt isolated to DLQ
        const scores = await evalPrisma.answerSheetScore.findMany({ where: { examId } });
        assert.equal(scores.length, validSheets.length);
        const uniqueSheetIds = new Set(scores.map((s) => s.answerSheetId));
        assert.equal(uniqueSheetIds.size, validSheets.length);
        assert.equal(await redisAdmin.xlen(dlqStream), corruptInjected);
        assert.equal(((await redisAdmin.xpending(stream, group)) as [number])[0], 0);

        // Verify ResultPublisher only publishes once all required sheets are scored
        await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/config`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ expectedAnswerSheetCount: validSheets.length })
        });
        const resultPub = new ResultPublisher({ prisma: evalPrisma, schemaName: "evaluation" });
        const pubRes = await resultPub.publishReadyResults();
        assert.equal(pubRes.publishedExams.includes(examId), true);

        console.log(
            `[Randomized Upload & Scoring Invariants] seed=${INVARIANT_SEED + 1} actions=${totalActions} restarts=${restartCount} validScored=${scores.length}/${validSheets.length} dlq=${corruptInjected} duplicates=0`
        );
    } finally {
        await activeWorker.close();
        await outbox.close();
        await scanServer.close();
        await evalServer.close();
        storage.close();
        scanReader.close();
        await scanPool.end();
        await evalPool.end();
        await evalPrisma.$disconnect();
    }
});
