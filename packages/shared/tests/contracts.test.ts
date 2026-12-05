import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { ZodError } from "zod";
import {
    createEvent,
    EVENT_TYPES,
    getStreamForEvent,
    parseEventEnvelope,
    safeParseEventEnvelope,
    type ParikshaEvent
} from "../src/index.js";

test("all 12 ParikshaHub event contracts can be created, validated, and mapped to streams", () => {
    const now = new Date().toISOString();
    const traceId = `trace-${randomUUID()}`;

    const events: ParikshaEvent[] = [
        createEvent({
            eventType: "ApplicationSubmitted",
            traceId,
            payload: {
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                category: "GENERAL",
                submittedAt: now
            }
        }),
        createEvent({
            eventType: "ApplicationValidated",
            traceId,
            payload: {
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                isEligible: true,
                validatedAt: now,
                validationNotes: "Documents verified"
            }
        }),
        createEvent({
            eventType: "PaymentRequested",
            traceId,
            payload: {
                paymentId: randomUUID(),
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                amountInPaise: 50000,
                currency: "INR",
                requestedAt: now
            }
        }),
        createEvent({
            eventType: "PaymentCompleted",
            traceId,
            payload: {
                paymentId: randomUUID(),
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                transactionRef: "TXN-2026-0001",
                amountInPaise: 50000,
                paidAt: now
            }
        }),
        createEvent({
            eventType: "PaymentFailed",
            traceId,
            payload: {
                paymentId: randomUUID(),
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                reason: "Insufficient funds",
                errorCode: "ERR_FUNDS",
                failedAt: now
            }
        }),
        createEvent({
            eventType: "ExamScheduled",
            traceId,
            payload: {
                examId: randomUUID(),
                examCode: "MPSC-2026",
                title: "State Recruitment Prelims 2026",
                scheduledDate: now,
                shiftCount: 2,
                scheduledAt: now
            }
        }),
        createEvent({
            eventType: "AdmitCardGenerationRequested",
            traceId,
            payload: {
                requestId: randomUUID(),
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                centerCode: "PUNE-04",
                requestedAt: now
            }
        }),
        createEvent({
            eventType: "AdmitCardGenerated",
            traceId,
            payload: {
                admitCardId: randomUUID(),
                applicationId: randomUUID(),
                candidateId: randomUUID(),
                examId: randomUUID(),
                rollNumber: "PH202600123",
                centerCode: "PUNE-04",
                storageKey: "admit-cards/2026/PH202600123.pdf",
                generatedAt: now
            }
        }),
        createEvent({
            eventType: "AnswerSheetUploaded",
            traceId,
            payload: {
                answerSheetId: randomUUID(),
                examId: randomUUID(),
                candidateId: randomUUID(),
                rollNumber: "PH202600123",
                storageKey: "sheets/2026/PH202600123.pdf",
                uploadedAt: now
            }
        }),
        createEvent({
            eventType: "EvaluationRequested",
            traceId,
            payload: {
                evaluationJobId: randomUUID(),
                answerSheetId: randomUUID(),
                examId: randomUUID(),
                candidateId: randomUUID(),
                requestedAt: now
            }
        }),
        createEvent({
            eventType: "AnswerSheetScored",
            traceId,
            payload: {
                evaluationJobId: randomUUID(),
                answerSheetId: randomUUID(),
                examId: randomUUID(),
                candidateId: randomUUID(),
                rawScore: 142.5,
                maxScore: 200,
                scoredAt: now
            }
        }),
        createEvent({
            eventType: "ResultPublished",
            traceId,
            payload: {
                examId: randomUUID(),
                resultBatchId: randomUUID(),
                totalCandidates: 1500,
                publishedAt: now
            }
        })
    ];

    assert.equal(events.length, EVENT_TYPES.length);

    for (const evt of events) {
        const parsed = parseEventEnvelope(evt);
        assert.equal(parsed.eventId, evt.eventId);
        assert.equal(parsed.traceId, traceId);
        assert.equal(parsed.schemaVersion, 1);
        assert.ok(getStreamForEvent(parsed.eventType).startsWith("parikshahub:events:"));
    }
});

test("invalid event payloads, unknown event types, and unsupported schema versions are rejected", () => {
    const invalidPayloadResult = safeParseEventEnvelope({
        eventId: randomUUID(),
        eventType: "PaymentRequested",
        schemaVersion: 1,
        occurredAt: new Date().toISOString(),
        traceId: "trace-invalid-payload",
        payload: {
            paymentId: randomUUID(),
            applicationId: randomUUID(),
            candidateId: randomUUID(),
            examId: randomUUID(),
            amountInPaise: -100, // invalid: must be positive integer
            currency: "INR",
            requestedAt: new Date().toISOString()
        }
    });
    assert.equal(invalidPayloadResult.success, false);

    assert.throws(
        () =>
            parseEventEnvelope({
                eventId: randomUUID(),
                eventType: "UnknownEvent",
                schemaVersion: 1,
                occurredAt: new Date().toISOString(),
                traceId: "trace-unknown-event",
                payload: {}
            }),
        ZodError
    );

    const unsupportedVersionResult = safeParseEventEnvelope({
        eventId: randomUUID(),
        eventType: "ApplicationSubmitted",
        schemaVersion: 99,
        occurredAt: new Date().toISOString(),
        traceId: "trace-bad-version",
        payload: {}
    });
    assert.equal(unsupportedVersionResult.success, false);
});
