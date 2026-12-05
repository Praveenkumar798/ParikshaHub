import {
    getStreamForEvent,
    RedisStreamConsumer,
    type ConsumedBatchSummary,
    type ParikshaEvent,
    type StreamMessageContext
} from "@parikshahub/shared";
import { Pool } from "pg";
import { HybridCandidateLookup, type CandidateLookupPort } from "./candidateLookup.js";
import { getAdmitCardWorkerConfigFromEnv, type AdmitCardWorkerConfig } from "./config.js";
import {
    AdmitCardProcessor,
    InvalidAllocationError,
    type AdmitCardProcessorOptions
} from "./processor.js";
import { S3ObjectStorage, type ObjectStoragePort } from "./storage.js";

export interface AdmitCardWorkerOptions {
    config?: Partial<AdmitCardWorkerConfig>;
    pool?: Pool;
    storage?: ObjectStoragePort;
    candidateLookup?: CandidateLookupPort;
    streamPrefix?: string;
    onError?: (error: unknown, context?: StreamMessageContext) => void;
    beforeTransactionCommit?: AdmitCardProcessorOptions["beforeTransactionCommit"];
}

export class AdmitCardWorker {
    private readonly config: AdmitCardWorkerConfig;
    private readonly pool: Pool;
    private readonly ownsPool: boolean;
    private readonly storage: ObjectStoragePort;
    private readonly ownsStorage: boolean;
    private readonly consumer: RedisStreamConsumer;
    private readonly processor: AdmitCardProcessor;
    private readonly onError: ((error: unknown, context?: StreamMessageContext) => void) | undefined;

    private recoveryTimer: ReturnType<typeof setInterval> | undefined;

    constructor(options: AdmitCardWorkerOptions = {}) {
        this.config = getAdmitCardWorkerConfigFromEnv(process.env, options.config);
        if (options.pool) {
            this.pool = options.pool;
            this.ownsPool = false;
        } else {
            this.pool = new Pool({ connectionString: this.config.databaseUrl });
            this.ownsPool = true;
        }

        if (options.storage) {
            this.storage = options.storage;
            this.ownsStorage = false;
        } else {
            this.storage = new S3ObjectStorage(this.config);
            this.ownsStorage = true;
        }

        const candidateLookup =
            options.candidateLookup ?? new HybridCandidateLookup(this.pool, this.config.applicationServiceUrl);

        this.processor = new AdmitCardProcessor({
            pool: this.pool,
            storage: this.storage,
            candidateLookup,
            consumerGroup: this.config.consumerGroup,
            schemaName: this.config.schemaName,
            ...(options.beforeTransactionCommit !== undefined
                ? { beforeTransactionCommit: options.beforeTransactionCommit }
                : {})
        });

        this.onError = options.onError;

        const stream = getStreamForEvent("AdmitCardGenerationRequested", options.streamPrefix ?? "");

        this.consumer = new RedisStreamConsumer({
            stream,
            group: this.config.consumerGroup,
            consumerName: this.config.consumerName,
            blockMs: this.config.pollBlockMs,
            malformedStrategy: "dead-letter",
            isPermanentError: (error) => error instanceof InvalidAllocationError,
            onError: (error, context) => {
                this.onError?.(error, context);
            }
        });
    }

    async init(): Promise<void> {
        await this.storage.ensureBucket();
        await this.consumer.init();
    }

    async handleEvent(event: ParikshaEvent): Promise<void> {
        // Ignore ExamScheduled / AdmitCardGenerated events on the shared examinations stream.
        if (event.eventType !== "AdmitCardGenerationRequested") {
            return;
        }
        await this.processor.processAdmitCardRequested(event);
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
        if (this.ownsStorage) {
            this.storage.close();
        }
        if (this.ownsPool) {
            await this.pool.end();
        }
    }
}
