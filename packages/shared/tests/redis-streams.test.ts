import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Redis } from "ioredis";
import { ZodError } from "zod";
import {
    closeRedisClient,
    createEvent,
    createRedisClient,
    pingRedis,
    RedisEventPublisher,
    RedisStreamConsumer,
    type MalformedMessageContext,
    type ParikshaEvent
} from "../src/index.js";

let adminClient: Redis;
const createdKeys: string[] = [];

function makeTestStream(label: string): string {
    const stream = `parikshahub:test:${label}:${randomUUID()}`;
    createdKeys.push(stream);
    return stream;
}

before(async () => {
    adminClient = createRedisClient();
    const pong = await pingRedis(adminClient);
    assert.equal(pong, "PONG");
});

after(async () => {
    if (createdKeys.length > 0) {
        await adminClient.del(...createdKeys);
    }
    await closeRedisClient(adminClient);
});

test("publishes valid event, consumes via consumer group, preserves eventId & traceId, and acknowledges after processing", async () => {
    const stream = makeTestStream("valid-roundtrip");
    const group = `group-${randomUUID()}`;
    const consumerName = "consumer-1";

    const explicitEventId = randomUUID();
    const explicitTraceId = `trace-${randomUUID()}`;
    const now = new Date().toISOString();

    const event = createEvent({
        eventId: explicitEventId,
        traceId: explicitTraceId,
        eventType: "ApplicationSubmitted",
        payload: {
            applicationId: randomUUID(),
            candidateId: randomUUID(),
            examId: randomUUID(),
            category: "OBC",
            submittedAt: now
        }
    });

    const publisher = new RedisEventPublisher();
    const consumer = new RedisStreamConsumer({
        stream,
        group,
        consumerName
    });

    try {
        await consumer.init();

        const published = await publisher.publish(event, { stream });
        assert.equal(published.stream, stream);
        assert.ok(published.messageId.length > 0);
        assert.equal(published.eventId, explicitEventId);
        assert.equal(published.traceId, explicitTraceId);

        const receivedEvents: ParikshaEvent[] = [];
        const summary = await consumer.readOnce(async (consumedEvent) => {
            receivedEvents.push(consumedEvent);
        });

        assert.equal(summary.receivedCount, 1);
        assert.equal(summary.processedCount, 1);
        assert.equal(summary.acknowledgedCount, 1);
        assert.equal(summary.malformedCount, 0);
        assert.equal(summary.failedCount, 0);

        assert.equal(receivedEvents.length, 1);
        const consumed = receivedEvents[0];
        assert.ok(consumed);
        assert.equal(consumed.eventId, explicitEventId);
        assert.equal(consumed.traceId, explicitTraceId);
        assert.equal(consumed.eventType, "ApplicationSubmitted");
        assert.equal(consumed.schemaVersion, 1);

        // Verify XPENDING is 0 after acknowledgement
        const pendingSummary = (await adminClient.xpending(stream, group)) as [number, ...unknown[]];
        assert.equal(pendingSummary[0], 0);
    } finally {
        await consumer.close();
        await publisher.close();
    }
});

test("rejects invalid event payloads before publishing to Redis", async () => {
    const stream = makeTestStream("invalid-publish");
    const publisher = new RedisEventPublisher({ client: adminClient });

    await assert.rejects(
        () =>
            publisher.publish(
                {
                    eventId: randomUUID(),
                    eventType: "AnswerSheetScored",
                    schemaVersion: 1,
                    occurredAt: new Date().toISOString(),
                    traceId: `trace-${randomUUID()}`,
                    payload: {
                        evaluationJobId: randomUUID(),
                        answerSheetId: randomUUID(),
                        examId: randomUUID(),
                        candidateId: randomUUID(),
                        rawScore: -10, // invalid: negative score
                        maxScore: 100,
                        scoredAt: new Date().toISOString()
                    }
                },
                { stream }
            ),
        ZodError
    );

    const streamLength = await adminClient.xlen(stream);
    assert.equal(streamLength, 0);
});

test("does not acknowledge when handler fails (at-least-once) and succeeds on pending retry", async () => {
    const stream = makeTestStream("retry-unacked");
    const group = `group-${randomUUID()}`;
    const consumerName = "consumer-retry";

    const publisher = new RedisEventPublisher({ client: adminClient });
    const consumer = new RedisStreamConsumer({
        client: adminClient,
        stream,
        group,
        consumerName
    });

    await consumer.init();

    const event = createEvent({
        eventType: "EvaluationRequested",
        traceId: `trace-${randomUUID()}`,
        payload: {
            evaluationJobId: randomUUID(),
            answerSheetId: randomUUID(),
            examId: randomUUID(),
            candidateId: randomUUID(),
            requestedAt: new Date().toISOString()
        }
    });

    await publisher.publish(event, { stream });

    // First attempt throws: message must NOT be acknowledged
    const firstAttempt = await consumer.readOnce(async () => {
        throw new Error("Simulated transient downstream failure");
    });
    assert.equal(firstAttempt.receivedCount, 1);
    assert.equal(firstAttempt.failedCount, 1);
    assert.equal(firstAttempt.acknowledgedCount, 0);

    const pendingAfterFailure = (await adminClient.xpending(stream, group)) as [number, ...unknown[]];
    assert.equal(pendingAfterFailure[0], 1);

    // Second attempt reads pending message ("0") and succeeds -> acknowledged
    let retriedEvent: ParikshaEvent | undefined;
    const secondAttempt = await consumer.readOnce(
        async (consumed) => {
            retriedEvent = consumed;
        },
        { readPending: true }
    );
    assert.equal(secondAttempt.receivedCount, 1);
    assert.equal(secondAttempt.processedCount, 1);
    assert.equal(secondAttempt.acknowledgedCount, 1);
    assert.equal(retriedEvent?.eventId, event.eventId);
    assert.equal(retriedEvent?.traceId, event.traceId);

    const pendingAfterRetry = (await adminClient.xpending(stream, group)) as [number, ...unknown[]];
    assert.equal(pendingAfterRetry[0], 0);
});

test("handles malformed Redis stream messages safely without crashing or invoking handler", async () => {
    const stream = makeTestStream("malformed-dlq");
    const dlqStream = `${stream}:dlq`;
    createdKeys.push(dlqStream);

    const group = `group-${randomUUID()}`;
    const malformedReports: MalformedMessageContext[] = [];

    const consumer = new RedisStreamConsumer({
        client: adminClient,
        stream,
        group,
        consumerName: "consumer-malformed",
        malformedStrategy: "dead-letter",
        deadLetterStream: dlqStream,
        onMalformedMessage: (info) => {
            malformedReports.push(info);
        }
    });

    await consumer.init();

    // Inject malformed entry directly into Redis Stream bypassing publisher
    await adminClient.xadd(stream, "*", "envelope", "{not-valid-json");

    let handlerCalled = false;
    const summary = await consumer.readOnce(async () => {
        handlerCalled = true;
    });

    assert.equal(handlerCalled, false);
    assert.equal(summary.receivedCount, 1);
    assert.equal(summary.malformedCount, 1);
    assert.equal(summary.acknowledgedCount, 0);
    assert.equal(malformedReports.length, 1);
    assert.ok(malformedReports[0]?.reason.includes("Malformed JSON"));

    // Dead-letter stream should contain the quarantined entry, and PEL should be cleared
    const dlqLength = await adminClient.xlen(dlqStream);
    assert.equal(dlqLength, 1);

    const pendingAfterDlq = (await adminClient.xpending(stream, group)) as [number, ...unknown[]];
    assert.equal(pendingAfterDlq[0], 0);
});
