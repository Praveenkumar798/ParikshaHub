import type { ParikshaEventType } from "./contracts.js";

export const PARIKSHA_STREAMS = {
    APPLICATIONS: "parikshahub:events:applications",
    PAYMENTS: "parikshahub:events:payments",
    EXAMINATIONS: "parikshahub:events:examinations",
    EVALUATIONS: "parikshahub:events:evaluations"
} as const;

export type ParikshaStreamName = (typeof PARIKSHA_STREAMS)[keyof typeof PARIKSHA_STREAMS];

export const EVENT_STREAM_MAP: Record<ParikshaEventType, ParikshaStreamName> = {
    ApplicationSubmitted: PARIKSHA_STREAMS.APPLICATIONS,
    ApplicationValidated: PARIKSHA_STREAMS.APPLICATIONS,
    PaymentRequested: PARIKSHA_STREAMS.PAYMENTS,
    PaymentCompleted: PARIKSHA_STREAMS.PAYMENTS,
    PaymentFailed: PARIKSHA_STREAMS.PAYMENTS,
    ExamScheduled: PARIKSHA_STREAMS.EXAMINATIONS,
    AdmitCardGenerationRequested: PARIKSHA_STREAMS.EXAMINATIONS,
    AdmitCardGenerated: PARIKSHA_STREAMS.EXAMINATIONS,
    AnswerSheetUploaded: PARIKSHA_STREAMS.EVALUATIONS,
    EvaluationRequested: PARIKSHA_STREAMS.EVALUATIONS,
    AnswerSheetScored: PARIKSHA_STREAMS.EVALUATIONS,
    ResultPublished: PARIKSHA_STREAMS.EVALUATIONS
};

export function getStreamForEvent(eventType: ParikshaEventType, prefix = ""): string {
    const baseStream = EVENT_STREAM_MAP[eventType];
    return prefix ? `${prefix}${baseStream}` : baseStream;
}
