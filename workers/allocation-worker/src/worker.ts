import {
    getStreamForEvent,
    RedisStreamConsumer,
    type ConsumedBatchSummary,
    type ParikshaEvent,
    type StreamMessageContext
} from "@parikshahub/shared";
import { Pool } from "pg";
import { getAllocationWorkerConfigFromEnv, type AllocationWorkerConfig } from "./config.js";
import {
    AllocationProcessor,
    PermanentAllocationError,
    type AllocationProcessorOptions
} from "./processor.js";

export interface AllocationWorkerOptions {
    config?: Partial<AllocationWorkerConfig>;
    pool?: Pool;
    streamPrefix?: string;
    onError?: (error: unknown, context?: StreamMessageContext) => void;
    beforeTransactionCommit?: AllocationProcessorOptions["beforeTransactionCommit"];
}

export class AllocationWorker {
    private readonly config: AllocationWorkerConfig;
    private readonly pool: Pool;
    private readonly ownsPool: boolean;
    private readonly consumer: RedisStreamConsumer;
    private readonly processor: AllocationProcessor;
    private readonly onError: ((error: unknown, context?: StreamMessageContext) => void) | undefined;

    private recoveryTimer: ReturnType<typeof setInterval> | undefined;

    constructor(options: AllocationWorkerOptions = {}) {
        this.config = getAllocationWorkerConfigFromEnv(process.env, options.config);
        if (options.pool) {
            this.pool = options.pool;
            this.ownsPool = false;
        } else {
            this.pool = new Pool({ connectionString: this.config.databaseUrl });
            this.ownsPool = true;
        }

        this.processor = new AllocationProcessor({
            pool: this.pool,
            consumerGroup: this.config.consumerGroup,
            schemaName: this.config.schemaName,
            ...(options.beforeTransactionCommit !== undefined
                ? { beforeTransactionCommit: options.beforeTransactionCommit }
                : {})
        });

        this.onError = options.onError;

        const stream = getStreamForEvent("PaymentCompleted", options.streamPrefix ?? "");

        this.consumer = new RedisStreamConsumer({
            stream,
            group: this.config.consumerGroup,
            consumerName: this.config.consumerName,
            blockMs: this.config.pollBlockMs,
            malformedStrategy: "dead-letter",
            isPermanentError: (error) => error instanceof PermanentAllocationError,
            onError: (error, context) => {
                this.onError?.(error, context);
            }
        });
    }

    async init(): Promise<void> {
        await this.consumer.init();
    }

    async handleEvent(event: ParikshaEvent): Promise<void> {
        // Never allocate seats for failed payments or unrelated payment lifecycle events.
        if (event.eventType !== "PaymentCompleted") {
            return;
        }
        await this.processor.processPaymentCompleted(event);
    }

    async readNewBatch(count = 10, blockMs = 0): Promise<ConsumedBatchSummary> {
        return this.consumer.readOnce((event) => this.handleEvent(event), {
            readPending: false,
            count,
            blockMs
        });
    }

    async recoverPendingMessages(minIdleTimeMs = this.config.recoveryIdleMs): Promise<{
        ownPending: ConsumedBatchSummary;
        claimedCount: number;
        claimedAcknowledgedCount: number;
        claimedFailedCount: number;
        claimedDeadLetteredCount: number;
    }> {
        const ownPending = await this.consumer.readOnce((event) => this.handleEvent(event), {
            readPending: true,
            count: 20,
            blockMs: 0
        });

        const stale = await this.consumer.recoverStaleMessages(
            (event) => this.handleEvent(event),
            minIdleTimeMs,
            20
        );

        return {
            ownPending,
            ...stale
        };
    }

    async start(): Promise<void> {
        await this.init();
        await this.recoverPendingMessages();

        await this.consumer.start((event) => this.handleEvent(event));

        this.recoveryTimer = setInterval(() => {
            void this.recoverPendingMessages().catch((error) => {
                this.onError?.(error);
            });
        }, this.config.recoveryIdleMs);
        this.recoveryTimer.unref();
    }

    async stop(): Promise<void> {
        if (this.recoveryTimer) {
            clearInterval(this.recoveryTimer);
            this.recoveryTimer = undefined;
        }
        await this.consumer.stop();
    }

    async close(): Promise<void> {
        await this.stop();
        await this.consumer.close();
        if (this.ownsPool) {
            await this.pool.end();
        }
    }
}
