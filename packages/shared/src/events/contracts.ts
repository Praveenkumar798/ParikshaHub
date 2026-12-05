import { randomUUID } from "node:crypto";
import { z } from "zod";
import { BaseEventEnvelopeSchema, createEventEnvelopeSchema } from "./envelope.js";

export const EVENT_TYPES = [
    "ApplicationSubmitted",
    "ApplicationValidated",
    "PaymentRequested",
    "PaymentCompleted",
    "PaymentFailed",
    "ExamScheduled",
    "AdmitCardGenerationRequested",
    "AdmitCardGenerated",
    "AnswerSheetUploaded",
    "EvaluationRequested",
    "AnswerSheetScored",
    "ResultPublished"
] as const;

export type ParikshaEventType = (typeof EVENT_TYPES)[number];

// --- Payload Schemas (v1) ---

export const ApplicationSubmittedPayloadV1Schema = z.object({
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    category: z.enum(["GENERAL", "OBC", "SC", "ST", "EWS"]),
    submittedAt: z.iso.datetime()
});

export const ApplicationValidatedPayloadV1Schema = z.object({
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    isEligible: z.boolean(),
    validatedAt: z.iso.datetime(),
    validationNotes: z.string().min(1).optional()
});

export const PaymentRequestedPayloadV1Schema = z.object({
    paymentId: z.uuid(),
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    amountInPaise: z.number().int().positive(),
    currency: z.literal("INR"),
    requestedAt: z.iso.datetime()
});

export const PaymentCompletedPayloadV1Schema = z.object({
    paymentId: z.uuid(),
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    transactionRef: z.string().min(1),
    amountInPaise: z.number().int().positive(),
    paidAt: z.iso.datetime()
});

export const PaymentFailedPayloadV1Schema = z.object({
    paymentId: z.uuid(),
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    reason: z.string().min(1),
    errorCode: z.string().min(1).optional(),
    failedAt: z.iso.datetime()
});

export const ExamScheduledPayloadV1Schema = z.object({
    examId: z.uuid(),
    examCode: z.string().min(1),
    title: z.string().min(1),
    scheduledDate: z.iso.datetime(),
    shiftCount: z.number().int().positive(),
    scheduledAt: z.iso.datetime()
});

export const AdmitCardGenerationRequestedPayloadV1Schema = z.object({
    requestId: z.uuid(),
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    centerCode: z.string().min(1).optional(),
    requestedAt: z.iso.datetime()
});

export const AdmitCardGeneratedPayloadV1Schema = z.object({
    admitCardId: z.uuid(),
    applicationId: z.uuid(),
    candidateId: z.uuid(),
    examId: z.uuid(),
    rollNumber: z.string().min(1),
    centerCode: z.string().min(1),
    storageKey: z.string().min(1),
    generatedAt: z.iso.datetime()
});

export const AnswerSheetUploadedPayloadV1Schema = z.object({
    answerSheetId: z.uuid(),
    examId: z.uuid(),
    candidateId: z.uuid(),
    rollNumber: z.string().min(1),
    storageKey: z.string().min(1),
    uploadedAt: z.iso.datetime()
});

export const EvaluationRequestedPayloadV1Schema = z.object({
    evaluationJobId: z.uuid(),
    answerSheetId: z.uuid(),
    examId: z.uuid(),
    candidateId: z.uuid(),
    requestedAt: z.iso.datetime()
});

export const AnswerSheetScoredPayloadV1Schema = z.object({
    evaluationJobId: z.uuid(),
    answerSheetId: z.uuid(),
    examId: z.uuid(),
    candidateId: z.uuid(),
    rawScore: z.number().nonnegative(),
    maxScore: z.number().positive(),
    scoredAt: z.iso.datetime()
});

export const ResultPublishedPayloadV1Schema = z.object({
    examId: z.uuid(),
    resultBatchId: z.uuid(),
    totalCandidates: z.number().int().nonnegative(),
    publishedAt: z.iso.datetime()
});

// --- Versioned Envelope Schemas ---

export const ApplicationSubmittedEventV1Schema = createEventEnvelopeSchema(
    "ApplicationSubmitted",
    1,
    ApplicationSubmittedPayloadV1Schema
);
export const ApplicationValidatedEventV1Schema = createEventEnvelopeSchema(
    "ApplicationValidated",
    1,
    ApplicationValidatedPayloadV1Schema
);
export const PaymentRequestedEventV1Schema = createEventEnvelopeSchema(
    "PaymentRequested",
    1,
    PaymentRequestedPayloadV1Schema
);
export const PaymentCompletedEventV1Schema = createEventEnvelopeSchema(
    "PaymentCompleted",
    1,
    PaymentCompletedPayloadV1Schema
);
export const PaymentFailedEventV1Schema = createEventEnvelopeSchema(
    "PaymentFailed",
    1,
    PaymentFailedPayloadV1Schema
);
export const ExamScheduledEventV1Schema = createEventEnvelopeSchema(
    "ExamScheduled",
    1,
    ExamScheduledPayloadV1Schema
);
export const AdmitCardGenerationRequestedEventV1Schema = createEventEnvelopeSchema(
    "AdmitCardGenerationRequested",
    1,
    AdmitCardGenerationRequestedPayloadV1Schema
);
export const AdmitCardGeneratedEventV1Schema = createEventEnvelopeSchema(
    "AdmitCardGenerated",
    1,
    AdmitCardGeneratedPayloadV1Schema
);
export const AnswerSheetUploadedEventV1Schema = createEventEnvelopeSchema(
    "AnswerSheetUploaded",
    1,
    AnswerSheetUploadedPayloadV1Schema
);
export const EvaluationRequestedEventV1Schema = createEventEnvelopeSchema(
    "EvaluationRequested",
    1,
    EvaluationRequestedPayloadV1Schema
);
export const AnswerSheetScoredEventV1Schema = createEventEnvelopeSchema(
    "AnswerSheetScored",
    1,
    AnswerSheetScoredPayloadV1Schema
);
export const ResultPublishedEventV1Schema = createEventEnvelopeSchema(
    "ResultPublished",
    1,
    ResultPublishedPayloadV1Schema
);

// --- Types ---

export type ApplicationSubmittedEvent = z.infer<typeof ApplicationSubmittedEventV1Schema>;
export type ApplicationValidatedEvent = z.infer<typeof ApplicationValidatedEventV1Schema>;
export type PaymentRequestedEvent = z.infer<typeof PaymentRequestedEventV1Schema>;
export type PaymentCompletedEvent = z.infer<typeof PaymentCompletedEventV1Schema>;
export type PaymentFailedEvent = z.infer<typeof PaymentFailedEventV1Schema>;
export type ExamScheduledEvent = z.infer<typeof ExamScheduledEventV1Schema>;
export type AdmitCardGenerationRequestedEvent = z.infer<typeof AdmitCardGenerationRequestedEventV1Schema>;
export type AdmitCardGeneratedEvent = z.infer<typeof AdmitCardGeneratedEventV1Schema>;
export type AnswerSheetUploadedEvent = z.infer<typeof AnswerSheetUploadedEventV1Schema>;
export type EvaluationRequestedEvent = z.infer<typeof EvaluationRequestedEventV1Schema>;
export type AnswerSheetScoredEvent = z.infer<typeof AnswerSheetScoredEventV1Schema>;
export type ResultPublishedEvent = z.infer<typeof ResultPublishedEventV1Schema>;

export type ParikshaEvent =
    | ApplicationSubmittedEvent
    | ApplicationValidatedEvent
    | PaymentRequestedEvent
    | PaymentCompletedEvent
    | PaymentFailedEvent
    | ExamScheduledEvent
    | AdmitCardGenerationRequestedEvent
    | AdmitCardGeneratedEvent
    | AnswerSheetUploadedEvent
    | EvaluationRequestedEvent
    | AnswerSheetScoredEvent
    | ResultPublishedEvent;

export type EventByType<T extends ParikshaEventType> = Extract<ParikshaEvent, { eventType: T }>;
export type PayloadByType<T extends ParikshaEventType> = EventByType<T>["payload"];

// --- Versioned Schema Registry ---

export const EVENT_VERSION_REGISTRY: Record<ParikshaEventType, Record<number, z.ZodType<ParikshaEvent>>> = {
    ApplicationSubmitted: { 1: ApplicationSubmittedEventV1Schema },
    ApplicationValidated: { 1: ApplicationValidatedEventV1Schema },
    PaymentRequested: { 1: PaymentRequestedEventV1Schema },
    PaymentCompleted: { 1: PaymentCompletedEventV1Schema },
    PaymentFailed: { 1: PaymentFailedEventV1Schema },
    ExamScheduled: { 1: ExamScheduledEventV1Schema },
    AdmitCardGenerationRequested: { 1: AdmitCardGenerationRequestedEventV1Schema },
    AdmitCardGenerated: { 1: AdmitCardGeneratedEventV1Schema },
    AnswerSheetUploaded: { 1: AnswerSheetUploadedEventV1Schema },
    EvaluationRequested: { 1: EvaluationRequestedEventV1Schema },
    AnswerSheetScored: { 1: AnswerSheetScoredEventV1Schema },
    ResultPublished: { 1: ResultPublishedEventV1Schema }
};

export const LATEST_EVENT_VERSIONS: Record<ParikshaEventType, number> = {
    ApplicationSubmitted: 1,
    ApplicationValidated: 1,
    PaymentRequested: 1,
    PaymentCompleted: 1,
    PaymentFailed: 1,
    ExamScheduled: 1,
    AdmitCardGenerationRequested: 1,
    AdmitCardGenerated: 1,
    AnswerSheetUploaded: 1,
    EvaluationRequested: 1,
    AnswerSheetScored: 1,
    ResultPublished: 1
};

export function getEventSchema(eventType: string, schemaVersion: number): z.ZodType<ParikshaEvent> | undefined {
    const versions = (EVENT_VERSION_REGISTRY as Record<string, Record<number, z.ZodType<ParikshaEvent>> | undefined>)[
        eventType
    ];
    return versions?.[schemaVersion];
}

export function safeParseEventEnvelope(input: unknown): z.ZodSafeParseResult<ParikshaEvent> {
    const baseResult = BaseEventEnvelopeSchema.safeParse(input);
    if (!baseResult.success) {
        return baseResult as z.ZodSafeParseResult<ParikshaEvent>;
    }

    const { eventType, schemaVersion } = baseResult.data;
    const versions = (EVENT_VERSION_REGISTRY as Record<string, Record<number, z.ZodType<ParikshaEvent>> | undefined>)[
        eventType
    ];

    if (!versions) {
        return {
            success: false,
            error: new z.ZodError([
                {
                    code: "custom",
                    path: ["eventType"],
                    message: `Unsupported eventType: ${eventType}`
                }
            ]) as z.ZodError<ParikshaEvent>
        };
    }

    const schema = versions[schemaVersion];
    if (!schema) {
        return {
            success: false,
            error: new z.ZodError([
                {
                    code: "custom",
                    path: ["schemaVersion"],
                    message: `Unsupported schemaVersion ${schemaVersion} for eventType ${eventType}`
                }
            ]) as z.ZodError<ParikshaEvent>
        };
    }

    return schema.safeParse(input);
}

export function parseEventEnvelope(input: unknown): ParikshaEvent {
    const result = safeParseEventEnvelope(input);
    if (!result.success) {
        throw result.error;
    }
    return result.data;
}

export interface CreateEventInput<T extends ParikshaEventType> {
    eventType: T;
    payload: PayloadByType<T>;
    schemaVersion?: EventByType<T>["schemaVersion"];
    traceId?: string;
    eventId?: string;
    occurredAt?: string;
}

export function createEvent<T extends ParikshaEventType>(input: CreateEventInput<T>): EventByType<T> {
    const schemaVersion = input.schemaVersion ?? LATEST_EVENT_VERSIONS[input.eventType];
    const candidate = {
        eventId: input.eventId ?? randomUUID(),
        eventType: input.eventType,
        schemaVersion,
        occurredAt: input.occurredAt ?? new Date().toISOString(),
        traceId: input.traceId ?? randomUUID(),
        payload: input.payload
    };

    return parseEventEnvelope(candidate) as EventByType<T>;
}
