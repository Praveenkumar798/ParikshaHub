import { z } from "zod";

export const BaseEventEnvelopeSchema = z.object({
    eventId: z.uuid(),
    eventType: z.string().min(1),
    schemaVersion: z.number().int().positive(),
    occurredAt: z.iso.datetime(),
    traceId: z.string().min(1),
    payload: z.unknown()
});

export type BaseEventEnvelope = z.infer<typeof BaseEventEnvelopeSchema>;

export interface EventEnvelope<
    TEventType extends string = string,
    TSchemaVersion extends number = number,
    TPayload = unknown
> {
    eventId: string;
    eventType: TEventType;
    schemaVersion: TSchemaVersion;
    occurredAt: string;
    traceId: string;
    payload: TPayload;
}

export function createEventEnvelopeSchema<
    TEventType extends string,
    TSchemaVersion extends number,
    TPayloadSchema extends z.ZodType
>(
    eventType: TEventType,
    schemaVersion: TSchemaVersion,
    payloadSchema: TPayloadSchema
) {
    return z.object({
        eventId: z.uuid(),
        eventType: z.literal(eventType),
        schemaVersion: z.literal(schemaVersion),
        occurredAt: z.iso.datetime(),
        traceId: z.string().min(1),
        payload: payloadSchema
    });
}
