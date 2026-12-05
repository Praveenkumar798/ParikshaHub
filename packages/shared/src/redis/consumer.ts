import type { Redis } from "ioredis";
import type { ZodError } from "zod";
import { safeParseEventEnvelope, type ParikshaEvent } from "../events/index.js";
import { closeRedisClient, createRedisClient } from "./client.js";
import type { RedisConnectionConfig } from "./config.js";

export type MalformedMessageStrategy = "leave-pending" | "ack" | "dead-letter";

export interface StreamMessageContext {
    stream: string;
    group: string;
    consumerName: string;
    messageId: string;
    rawFields: Record<string, string>;
}

export interface MalformedMessageContext extends StreamMessageContext {
    reason: string;
    validationError?: ZodError;
}

export interface ConsumedBatchSummary {
    receivedCount: number;
    processedCount: number;
    acknowledgedCount: number;
    malformedCount: number;
    failedCount: number;
    deadLetteredCount: number;
}

export interface ClaimedPendingMessage {
    messageId: string;
    rawFields: Record<string, string>;
}

export type StreamEventHandler = (event: ParikshaEvent, context: StreamMessageContext) => Promise<void> | void;

export interface EnsureConsumerGroupOptions {
    client: Redis;
    stream: string;
    group: string;
    startId?: string;
}

export async function ensureConsumerGroup(options: EnsureConsumerGroupOptions): Promise<void> {
    const startId = options.startId ?? "0";
    try {
        await options.client.xgroup("CREATE", options.stream, options.group, startId, "MKSTREAM");
    } catch (error) {
        if (error instanceof Error && error.message.includes("BUSYGROUP")) {
            return;
        }
        throw error;
    }
}

export function parseStreamFieldsToObject(fields: readonly string[]): Record<string, string> {
    const record: Record<string, string> = {};
    for (let i = 0; i + 1 < fields.length; i += 2) {
        const key = fields[i];
        const value = fields[i + 1];
        if (key !== undefined && value !== undefined) {
            record[key] = value;
        }
    }
    return record;
}

export type DecodedStreamEvent =
    | { ok: true; event: ParikshaEvent }
    | { ok: false; reason: string; validationError?: ZodError };

export function decodeStreamEvent(rawFields: Record<string, string>): DecodedStreamEvent {
    let candidate: unknown;

    if (typeof rawFields["envelope"] === "string") {
        try {
            candidate = JSON.parse(rawFields["envelope"]);
        } catch (error) {
            return {
                ok: false,
                reason: `Malformed JSON in envelope field: ${error instanceof Error ? error.message : String(error)}`
            };
        }
    } else {
        const schemaVersionRaw = rawFields["schemaVersion"];
        const parsedSchemaVersion =
            schemaVersionRaw !== undefined ? Number.parseInt(schemaVersionRaw, 10) : Number.NaN;

        let parsedPayload: unknown = undefined;
        if (typeof rawFields["payload"] === "string") {
            try {
                parsedPayload = JSON.parse(rawFields["payload"]);
            } catch (error) {
                return {
                    ok: false,
                    reason: `Malformed JSON in payload field: ${error instanceof Error ? error.message : String(error)}`
                };
            }
        }

        candidate = {
            eventId: rawFields["eventId"],
            eventType: rawFields["eventType"],
            schemaVersion: parsedSchemaVersion,
            occurredAt: rawFields["occurredAt"],
            traceId: rawFields["traceId"],
            payload: parsedPayload
        };
    }

    const validation = safeParseEventEnvelope(candidate);
    if (!validation.success) {
        return {
            ok: false,
            reason: "Event envelope failed Zod schema validation",
            validationError: validation.error
        };
    }

    return { ok: true, event: validation.data };
}

export interface RedisStreamConsumerOptions {
    client?: Redis;
    redisConfig?: Partial<RedisConnectionConfig>;
    stream: string;
    group: string;
    consumerName: string;
    startId?: string;
    batchSize?: number;
    blockMs?: number;
    malformedStrategy?: MalformedMessageStrategy;
    deadLetterStream?: string;
    isPermanentError?: (error: unknown) => boolean;
    onMalformedMessage?: (context: MalformedMessageContext) => Promise<void> | void;
    onError?: (error: unknown, context?: StreamMessageContext) => Promise<void> | void;
}

export interface ReadOnceOptions {
    readPending?: boolean;
    count?: number;
    blockMs?: number;
}

type RawXReadGroupResponse = Array<[string, Array<[string, string[]]>]> | null;

export class RedisStreamConsumer {
    private readonly client: Redis;
    private readonly ownsClient: boolean;
    private readonly stream: string;
    private readonly group: string;
    private readonly consumerName: string;
    private readonly startId: string;
    private readonly batchSize: number;
    private readonly blockMs: number;
    private readonly malformedStrategy: MalformedMessageStrategy;
    private readonly deadLetterStream: string;
    private readonly isPermanentError: ((error: unknown) => boolean) | undefined;
    private readonly onMalformedMessage: ((context: MalformedMessageContext) => Promise<void> | void) | undefined;
    private readonly onError: ((error: unknown, context?: StreamMessageContext) => Promise<void> | void) | undefined;

    private running = false;
    private loopPromise: Promise<void> | undefined;

    constructor(options: RedisStreamConsumerOptions) {
        if (options.client) {
            this.client = options.client;
            this.ownsClient = false;
        } else {
            this.client = createRedisClient(options.redisConfig);
            this.ownsClient = true;
        }

        this.stream = options.stream;
        this.group = options.group;
        this.consumerName = options.consumerName;
        this.startId = options.startId ?? "0";
        this.batchSize = options.batchSize ?? 10;
        this.blockMs = options.blockMs ?? 2000;
        this.malformedStrategy = options.malformedStrategy ?? "leave-pending";
        this.deadLetterStream = options.deadLetterStream ?? `${options.stream}:dlq`;
        this.isPermanentError = options.isPermanentError;
        this.onMalformedMessage = options.onMalformedMessage;
        this.onError = options.onError;
    }

    async init(): Promise<void> {
        await ensureConsumerGroup({
            client: this.client,
            stream: this.stream,
            group: this.group,
            startId: this.startId
        });
    }

    async acknowledge(messageId: string): Promise<number> {
        return this.client.xack(this.stream, this.group, messageId);
    }

    async readOnce(handler: StreamEventHandler, options: ReadOnceOptions = {}): Promise<ConsumedBatchSummary> {
        const count = options.count ?? this.batchSize;
        const blockMs = options.blockMs ?? 0;
        const readId = options.readPending ? "0" : ">";

        const rawResponse = (
            blockMs > 0
                ? await this.client.xreadgroup(
                      "GROUP",
                      this.group,
                      this.consumerName,
                      "COUNT",
                      String(count),
                      "BLOCK",
                      String(blockMs),
                      "STREAMS",
                      this.stream,
                      readId
                  )
                : await this.client.xreadgroup(
                      "GROUP",
                      this.group,
                      this.consumerName,
                      "COUNT",
                      String(count),
                      "STREAMS",
                      this.stream,
                      readId
                  )
        ) as RawXReadGroupResponse;

        const summary: ConsumedBatchSummary = {
            receivedCount: 0,
            processedCount: 0,
            acknowledgedCount: 0,
            malformedCount: 0,
            failedCount: 0,
            deadLetteredCount: 0
        };

        if (!rawResponse || rawResponse.length === 0) {
            return summary;
        }

        for (const [streamName, entries] of rawResponse) {
            for (const [messageId, flatFields] of entries) {
                summary.receivedCount += 1;
                const rawFields = parseStreamFieldsToObject(flatFields);
                const context: StreamMessageContext = {
                    stream: streamName,
                    group: this.group,
                    consumerName: this.consumerName,
                    messageId,
                    rawFields
                };

                const decoded = decodeStreamEvent(rawFields);
                if (!decoded.ok) {
                    summary.malformedCount += 1;
                    const deadLettered = await this.handleMalformed(context, decoded);
                    if (deadLettered) {
                        summary.deadLetteredCount += 1;
                    }
                    continue;
                }

                try {
                    // At-least-once guarantee: acknowledge ONLY after handler completes without throwing.
                    await handler(decoded.event, context);
                    summary.processedCount += 1;
                    await this.acknowledge(messageId);
                    summary.acknowledgedCount += 1;
                } catch (error) {
                    if (this.isPermanentError?.(error)) {
                        const reason = error instanceof Error ? error.message : String(error);
                        await this.publishToDeadLetterAndAck(context, reason, decoded.event);
                        summary.deadLetteredCount += 1;
                        summary.acknowledgedCount += 1;
                        await this.invokeOnError(error, context);
                    } else {
                        summary.failedCount += 1;
                        await this.invokeOnError(error, context);
                    }
                }
            }
        }

        return summary;
    }

    async recoverStaleMessages(
        handler: StreamEventHandler,
        minIdleTimeMs: number,
        count = 20
    ): Promise<{
        claimedCount: number;
        claimedAcknowledgedCount: number;
        claimedFailedCount: number;
        claimedDeadLetteredCount: number;
    }> {
        const claimed = await this.claimStaleMessages(minIdleTimeMs, count);
        let claimedAcknowledgedCount = 0;
        let claimedFailedCount = 0;
        let claimedDeadLetteredCount = 0;

        for (const entry of claimed) {
            const context: StreamMessageContext = {
                stream: this.stream,
                group: this.group,
                consumerName: this.consumerName,
                messageId: entry.messageId,
                rawFields: entry.rawFields
            };

            const decoded = decodeStreamEvent(entry.rawFields);
            if (!decoded.ok) {
                const deadLettered = await this.handleMalformed(context, decoded);
                if (deadLettered) {
                    claimedDeadLetteredCount += 1;
                    claimedAcknowledgedCount += 1;
                } else {
                    claimedFailedCount += 1;
                }
                continue;
            }

            try {
                await handler(decoded.event, context);
                await this.acknowledge(entry.messageId);
                claimedAcknowledgedCount += 1;
            } catch (error) {
                if (this.isPermanentError?.(error)) {
                    const reason = error instanceof Error ? error.message : String(error);
                    await this.publishToDeadLetterAndAck(context, reason, decoded.event);
                    claimedDeadLetteredCount += 1;
                    claimedAcknowledgedCount += 1;
                    await this.invokeOnError(error, context);
                } else {
                    claimedFailedCount += 1;
                    await this.invokeOnError(error, context);
                }
            }
        }

        return {
            claimedCount: claimed.length,
            claimedAcknowledgedCount,
            claimedFailedCount,
            claimedDeadLetteredCount
        };
    }

    async claimStaleMessages(minIdleTimeMs: number, count = 10, startId = "0-0"): Promise<ClaimedPendingMessage[]> {
        const raw = (await this.client.xautoclaim(
            this.stream,
            this.group,
            this.consumerName,
            minIdleTimeMs,
            startId,
            "COUNT",
            count
        )) as [string, Array<[string, string[] | null]>, ...unknown[]];

        const claimedEntries = raw[1] ?? [];
        const results: ClaimedPendingMessage[] = [];

        for (const [messageId, flatFields] of claimedEntries) {
            if (!flatFields) {
                continue;
            }
            results.push({
                messageId,
                rawFields: parseStreamFieldsToObject(flatFields)
            });
        }

        return results;
    }

    async start(handler: StreamEventHandler): Promise<void> {
        if (this.running) {
            return;
        }

        await this.init();
        this.running = true;

        this.loopPromise = (async () => {
            while (this.running) {
                try {
                    await this.readOnce(handler, {
                        readPending: false,
                        count: this.batchSize,
                        blockMs: this.blockMs
                    });
                } catch (error) {
                    if (!this.running) {
                        break;
                    }
                    await this.invokeOnError(error);
                }
            }
        })();
    }

    async stop(): Promise<void> {
        this.running = false;
        if (this.loopPromise) {
            await this.loopPromise;
            this.loopPromise = undefined;
        }
    }

    async close(): Promise<void> {
        await this.stop();
        if (this.ownsClient) {
            await closeRedisClient(this.client);
        }
    }

    private async publishToDeadLetterAndAck(
        context: StreamMessageContext,
        reason: string,
        event?: ParikshaEvent
    ): Promise<void> {
        await this.client.xadd(
            this.deadLetterStream,
            "*",
            "sourceStream",
            context.stream,
            "sourceGroup",
            context.group,
            "sourceMessageId",
            context.messageId,
            ...(event ? ["eventId", event.eventId, "traceId", event.traceId, "envelope", JSON.stringify(event)] : []),
            "reason",
            reason,
            "rawFields",
            JSON.stringify(context.rawFields),
            "failedAt",
            new Date().toISOString()
        );
        // Acknowledge ONLY after durable DLQ publication succeeds.
        await this.acknowledge(context.messageId);
    }

    private async handleMalformed(
        context: StreamMessageContext,
        decoded: Extract<DecodedStreamEvent, { ok: false }>
    ): Promise<boolean> {
        const malformedContext: MalformedMessageContext = {
            ...context,
            reason: decoded.reason
        };
        if (decoded.validationError !== undefined) {
            malformedContext.validationError = decoded.validationError;
        }

        if (this.onMalformedMessage) {
            try {
                await this.onMalformedMessage(malformedContext);
            } catch (callbackError) {
                await this.invokeOnError(callbackError, context);
            }
        }

        if (this.malformedStrategy === "dead-letter") {
            await this.publishToDeadLetterAndAck(context, decoded.reason);
            return true;
        }
        if (this.malformedStrategy === "ack") {
            await this.acknowledge(context.messageId);
        }
        return false;
    }

    private async invokeOnError(error: unknown, context?: StreamMessageContext): Promise<void> {
        if (!this.onError) {
            return;
        }
        try {
            await this.onError(error, context);
        } catch {
            // Avoid unhandled errors from error callbacks crashing the consumer loop.
        }
    }
}
