import {
    getStreamForEvent,
    parseEventEnvelope,
    RedisEventPublisher,
    type ParikshaEvent,
    type PublishedEventResult,
    type PublishEventOptions
} from "@parikshahub/shared";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { prisma as defaultPrisma } from "../lib/prisma.js";

export interface EventPublisherPort {
    publish(event: ParikshaEvent | unknown, options?: PublishEventOptions): Promise<PublishedEventResult>;
    close?(): Promise<void>;
}

export interface EvaluationOutboxPublisherOptions {
    prisma?: PrismaClient;
    publisher?: EventPublisherPort;
    schemaName?: string;
    batchSize?: number;
    maxAttempts?: number;
    pollIntervalMs?: number;
    baseBackoffMs?: number;
    maxBackoffMs?: number;
    streamPrefix?: string;
    onError?: (error: unknown) => void;
}

export interface EvaluationOutboxBatchResult {
    fetchedCount: number;
    publishedCount: number;
    failedCount: number;
    publishedEventIds: string[];
    failedEventIds: string[];
}

interface LockedOutboxRow {
    id: string;
    eventId: string;
    eventType: string;
    schemaVersion: number;
    traceId: string;
    payload: unknown;
    attempts: number;
    createdAt: Date | string;
}

export class EvaluationOutboxPublisher {
    private readonly prisma: PrismaClient;
    private readonly publisher: EventPublisherPort;
    private readonly ownsPublisher: boolean;
    private readonly schemaName: string;
    private readonly batchSize: number;
    private readonly maxAttempts: number;
    private readonly pollIntervalMs: number;
    private readonly baseBackoffMs: number;
    private readonly maxBackoffMs: number;
    private readonly streamPrefix: string | undefined;
    private readonly onError: ((error: unknown) => void) | undefined;

    private running = false;
    private loopPromise: Promise<void> | undefined;

    constructor(options: EvaluationOutboxPublisherOptions = {}) {
        this.prisma = options.prisma ?? defaultPrisma;
        if (options.publisher) {
            this.publisher = options.publisher;
            this.ownsPublisher = false;
        } else {
            this.publisher = new RedisEventPublisher();
            this.ownsPublisher = true;
        }
        this.schemaName = options.schemaName ?? "evaluation";
        this.batchSize = options.batchSize ?? 20;
        this.maxAttempts = options.maxAttempts ?? 10;
        this.pollIntervalMs = options.pollIntervalMs ?? 1000;
        this.baseBackoffMs = options.baseBackoffMs ?? 1000;
        this.maxBackoffMs = options.maxBackoffMs ?? 60_000;
        this.streamPrefix = options.streamPrefix;
        this.onError = options.onError;
    }

    async publishPendingBatch(): Promise<EvaluationOutboxBatchResult> {
        const schemaIdent = Prisma.raw(`"${this.schemaName}"`);

        return this.prisma.$transaction(
            async (tx) => {
                const rows = await tx.$queryRaw<LockedOutboxRow[]>`
                    SELECT
                        "id",
                        "eventId",
                        "eventType",
                        "schemaVersion",
                        "traceId",
                        "payload",
                        "attempts",
                        "createdAt"
                    FROM ${schemaIdent}."OutboxEvent"
                    WHERE "status" = 'PENDING'::${schemaIdent}."OutboxStatus"
                      AND "nextAttemptAt" <= NOW()
                    ORDER BY "createdAt" ASC
                    LIMIT ${this.batchSize}
                    FOR UPDATE SKIP LOCKED
                `;

                const summary: EvaluationOutboxBatchResult = {
                    fetchedCount: rows.length,
                    publishedCount: 0,
                    failedCount: 0,
                    publishedEventIds: [],
                    failedEventIds: []
                };

                for (const row of rows) {
                    const nextAttempts = row.attempts + 1;
                    try {
                        const occurredAt =
                            row.createdAt instanceof Date
                                ? row.createdAt.toISOString()
                                : new Date(row.createdAt).toISOString();

                        const envelope = parseEventEnvelope({
                            eventId: row.eventId,
                            eventType: row.eventType,
                            schemaVersion: row.schemaVersion,
                            occurredAt,
                            traceId: row.traceId,
                            payload: row.payload
                        });

                        const publishOptions: PublishEventOptions = {};
                        if (this.streamPrefix) {
                            publishOptions.stream = getStreamForEvent(envelope.eventType, this.streamPrefix);
                        }

                        await this.publisher.publish(envelope, publishOptions);

                        await tx.outboxEvent.update({
                            where: { id: row.id },
                            data: {
                                status: "PUBLISHED",
                                publishedAt: new Date(),
                                attempts: nextAttempts,
                                lastError: null
                            }
                        });

                        summary.publishedCount += 1;
                        summary.publishedEventIds.push(row.eventId);
                    } catch (error) {
                        const errorMessage = error instanceof Error ? error.message : String(error);
                        const backoffMs = Math.min(this.baseBackoffMs * 2 ** row.attempts, this.maxBackoffMs);
                        const nextStatus = nextAttempts >= this.maxAttempts ? "FAILED" : "PENDING";

                        await tx.outboxEvent.update({
                            where: { id: row.id },
                            data: {
                                status: nextStatus,
                                attempts: nextAttempts,
                                lastError: errorMessage,
                                nextAttemptAt: new Date(Date.now() + backoffMs)
                            }
                        });

                        summary.failedCount += 1;
                        summary.failedEventIds.push(row.eventId);
                    }
                }

                return summary;
            },
            { timeout: 20_000 }
        );
    }

    start(): void {
        if (this.running) {
            return;
        }
        this.running = true;

        this.loopPromise = (async () => {
            while (this.running) {
                try {
                    const result = await this.publishPendingBatch();
                    if (result.fetchedCount >= this.batchSize) {
                        continue;
                    }
                } catch (error) {
                    this.onError?.(error);
                }

                if (!this.running) {
                    break;
                }
                await new Promise((resolve) => setTimeout(resolve, this.pollIntervalMs));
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
        if (this.ownsPublisher && this.publisher.close) {
            await this.publisher.close();
        }
    }
}
