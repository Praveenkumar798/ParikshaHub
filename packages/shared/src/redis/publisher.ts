import type { Redis } from "ioredis";
import {
    getStreamForEvent,
    parseEventEnvelope,
    type ParikshaEvent,
    type ParikshaEventType
} from "../events/index.js";
import { closeRedisClient, createRedisClient } from "./client.js";
import type { RedisConnectionConfig } from "./config.js";

export interface RedisEventPublisherOptions {
    client?: Redis;
    redisConfig?: Partial<RedisConnectionConfig>;
    streamPrefix?: string;
}

export interface PublishEventOptions {
    stream?: string;
    maxLen?: number;
}

export interface PublishedEventResult {
    stream: string;
    messageId: string;
    eventId: string;
    eventType: ParikshaEventType;
    schemaVersion: number;
    traceId: string;
}

export class RedisEventPublisher {
    private readonly client: Redis;
    private readonly ownsClient: boolean;
    private readonly streamPrefix: string;

    constructor(options: RedisEventPublisherOptions = {}) {
        if (options.client) {
            this.client = options.client;
            this.ownsClient = false;
        } else {
            this.client = createRedisClient(options.redisConfig);
            this.ownsClient = true;
        }
        this.streamPrefix = options.streamPrefix ?? "";
    }

    async publish(event: ParikshaEvent | unknown, options: PublishEventOptions = {}): Promise<PublishedEventResult> {
        const validated = parseEventEnvelope(event);
        const stream = options.stream ?? getStreamForEvent(validated.eventType, this.streamPrefix);

        const fields: string[] = [
            "eventId",
            validated.eventId,
            "eventType",
            validated.eventType,
            "schemaVersion",
            String(validated.schemaVersion),
            "traceId",
            validated.traceId,
            "occurredAt",
            validated.occurredAt,
            "payload",
            JSON.stringify(validated.payload),
            "envelope",
            JSON.stringify(validated)
        ];

        const messageId =
            options.maxLen !== undefined
                ? await this.client.xadd(stream, "MAXLEN", "~", String(options.maxLen), "*", ...fields)
                : await this.client.xadd(stream, "*", ...fields);

        if (!messageId) {
            throw new Error(`Redis XADD did not return a message ID for stream "${stream}"`);
        }

        return {
            stream,
            messageId,
            eventId: validated.eventId,
            eventType: validated.eventType,
            schemaVersion: validated.schemaVersion,
            traceId: validated.traceId
        };
    }

    async close(): Promise<void> {
        if (this.ownsClient) {
            await closeRedisClient(this.client);
        }
    }
}
