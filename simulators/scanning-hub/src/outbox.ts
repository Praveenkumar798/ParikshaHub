import {
    getStreamForEvent,
    parseEventEnvelope,
    RedisEventPublisher,
    type ParikshaEvent,
    type PublishedEventResult,
    type PublishEventOptions
} from "@parikshahub/shared";
import type { Pool } from "pg";
import { quoteIdent } from "./db.js";

export interface EventPublisherPort {
    publish(event: ParikshaEvent | unknown, options?: PublishEventOptions): Promise<PublishedEventResult>;
    close?(): Promise<void>;
}

export interface ScanOutboxPublisherOptions {
    pool: Pool;
    schemaName?: string;
    publisher?: EventPublisherPort;
    batchSize?: number;
    maxAttempts?: number;
    pollIntervalMs?: number;
    streamPrefix?: string;
    onError?: (error: unknown) => void;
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

export class ScanOutboxPublisher {
    private readonly pool: Pool;
    private readonly schemaIdent: string;
    private readonly publisher: EventPublisherPort;
    private readonly ownsPublisher: boolean;
    private readonly batchSize: number;
    private readonly maxAttempts: number;
    private readonly pollIntervalMs: number;
    private readonly streamPrefix: string | undefined;
    private readonly onError: ((error: unknown) => void) | undefined;

    private running = false;
    private loopPromise: Promise<void> | undefined;

    constructor(options: ScanOutboxPublisherOptions) {
        this.pool = options.pool;
        this.schemaIdent = quoteIdent(options.schemaName ?? "scanning");
        if (options.publisher) {
            this.publisher = options.publisher;
            this.ownsPublisher = false;
        } else {
            this.publisher = new RedisEventPublisher();
            this.ownsPublisher = true;
        }
        this.batchSize = options.batchSize ?? 20;
        this.maxAttempts = options.maxAttempts ?? 10;
        this.pollIntervalMs = options.pollIntervalMs ?? 1000;
        this.streamPrefix = options.streamPrefix;
        this.onError = options.onError;
    }

    async publishPendingBatch(): Promise<{
        fetchedCount: number;
        publishedCount: number;
        failedCount: number;
    }> {
        const s = this.schemaIdent;
        const client = await this.pool.connect();

        try {
            await client.query("BEGIN");

            const rowsRes = await client.query<LockedOutboxRow>(
                `SELECT "id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "attempts", "createdAt"
                 FROM ${s}."OutboxEvent"
                 WHERE "status" = 'PENDING' AND "nextAttemptAt" <= NOW()
                 ORDER BY "createdAt" ASC
                 LIMIT $1
                 FOR UPDATE SKIP LOCKED`,
                [this.batchSize]
            );

            let publishedCount = 0;
            let failedCount = 0;

            for (const row of rowsRes.rows) {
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

                    await client.query(
                        `UPDATE ${s}."OutboxEvent"
                         SET "status" = 'PUBLISHED',
                             "publishedAt" = NOW(),
                             "attempts" = $2,
                             "lastError" = NULL
                         WHERE "id" = $1`,
                        [row.id, nextAttempts]
                    );
                    publishedCount += 1;
                } catch (error) {
                    const message = error instanceof Error ? error.message : String(error);
                    const backoffMs = Math.min(1000 * 2 ** row.attempts, 60_000);
                    const nextStatus = nextAttempts >= this.maxAttempts ? "FAILED" : "PENDING";
                    await client.query(
                        `UPDATE ${s}."OutboxEvent"
                         SET "status" = $2,
                             "attempts" = $3,
                             "lastError" = $4,
                             "nextAttemptAt" = $5
                         WHERE "id" = $1`,
                        [row.id, nextStatus, nextAttempts, message, new Date(Date.now() + backoffMs)]
                    );
                    failedCount += 1;
                }
            }

            await client.query("COMMIT");
            return {
                fetchedCount: rowsRes.rows.length,
                publishedCount,
                failedCount
            };
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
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
