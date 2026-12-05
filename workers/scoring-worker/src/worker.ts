import {
    getStreamForEvent,
    RedisStreamConsumer,
    type ConsumedBatchSummary,
    type ParikshaEvent,
    type StreamMessageContext
} from "@parikshahub/shared";
import { Pool } from "pg";
import { getScoringWorkerConfigFromEnv, type ScoringWorkerConfig } from "./config.js";
import { MockStructuredAnswerExtractor, type AnswerExtractorPort } from "./extractor.js";
import { ScoringProcessor, type ScoringProcessorOptions } from "./processor.js";
import { PermanentScoringError, S3ScanReader, type ScanReaderPort } from "./storage.js";

export interface ScoringWorkerOptions {
    config?: Partial<ScoringWorkerConfig>;
    pool?: Pool;
    scanReader?: ScanReaderPort;
    extractor?: AnswerExtractorPort;
    streamPrefix?: string;
    onError?: (error: unknown, context?: StreamMessageContext) => void;
    beforeTransactionCommit?: ScoringProcessorOptions["beforeTransactionCommit"];
}

export class ScoringWorker {
    private readonly config: ScoringWorkerConfig;
    private readonly pool: Pool;
    private readonly ownsPool: boolean;
    private readonly scanReader: ScanReaderPort;
    private readonly ownsScanReader: boolean;
    private readonly stream: string;
    private readonly deadLetterStream: string;
    private readonly consumer: RedisStreamConsumer;
    private readonly processor: ScoringProcessor;
    private readonly onError: ((error: unknown, context?: StreamMessageContext) => void) | undefined;

    private recoveryTimer: ReturnType<typeof setInterval> | undefined;

    constructor(options: ScoringWorkerOptions = {}) {
        this.config = getScoringWorkerConfigFromEnv(process.env, options.config);
        if (options.pool) {
            this.pool = options.pool;
            this.ownsPool = false;
        } else {
            this.pool = new Pool({ connectionString: this.config.databaseUrl });
            this.ownsPool = true;
        }

        if (options.scanReader) {
            this.scanReader = options.scanReader;
            this.ownsScanReader = false;
        } else {
            this.scanReader = new S3ScanReader(this.config);
            this.ownsScanReader = true;
        }

        const extractor = options.extractor ?? new MockStructuredAnswerExtractor();

        this.processor = new ScoringProcessor({
            pool: this.pool,
            scanReader: this.scanReader,
            extractor,
            consumerGroup: this.config.consumerGroup,
            schemaName: this.config.schemaName,
            ...(options.beforeTransactionCommit !== undefined
                ? { beforeTransactionCommit: options.beforeTransactionCommit }
                : {})
        });

        this.onError = options.onError;
        this.stream = getStreamForEvent("AnswerSheetUploaded", options.streamPrefix ?? "");
        this.deadLetterStream = `${this.stream}:dlq`;

        this.consumer = new RedisStreamConsumer({
            stream: this.stream,
            group: this.config.consumerGroup,
            consumerName: this.config.consumerName,
            blockMs: this.config.pollBlockMs,
            malformedStrategy: "dead-letter",
            deadLetterStream: this.deadLetterStream,
            isPermanentError: (error) => error instanceof PermanentScoringError,
            onError: (error, context) => {
                this.onError?.(error, context);
            }
        });
    }

    async init(): Promise<void> {
        await this.consumer.init();
    }

    async handleEvent(event: ParikshaEvent, _context?: StreamMessageContext): Promise<void> {
        if (event.eventType !== "AnswerSheetUploaded") {
            return;
        }
        await this.processor.processAnswerSheetUploaded(event);
    }

    async readNewBatch(count = 10, blockMs = 0): Promise<ConsumedBatchSummary> {
        return this.consumer.readOnce((event, ctx) => this.handleEvent(event, ctx), {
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
        const ownPending = await this.consumer.readOnce((event, ctx) => this.handleEvent(event, ctx), {
            readPending: true,
            count: 20,
            blockMs: 0
        });

        const stale = await this.consumer.recoverStaleMessages(
            (event, ctx) => this.handleEvent(event, ctx),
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

        await this.consumer.start((event, ctx) => this.handleEvent(event, ctx));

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
        if (this.ownsScanReader) {
            this.scanReader.close();
        }
        if (this.ownsPool) {
            await this.pool.end();
        }
    }
}
