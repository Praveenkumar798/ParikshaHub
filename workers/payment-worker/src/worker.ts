import {
    getStreamForEvent,
    RedisStreamConsumer,
    type ConsumedBatchSummary,
    type ParikshaEvent,
    type StreamMessageContext
} from "@parikshahub/shared";
import { Pool } from "pg";
import { getPaymentWorkerConfigFromEnv, type PaymentWorkerConfig } from "./config.js";
import { HttpPaymentGatewayClient, type PaymentGatewayPort } from "./gatewayClient.js";
import { PaymentProcessor, PermanentPaymentError } from "./processor.js";

export interface PaymentWorkerOptions {
    config?: Partial<PaymentWorkerConfig>;
    pool?: Pool;
    gatewayClient?: PaymentGatewayPort;
    streamPrefix?: string;
    onError?: (error: unknown, context?: StreamMessageContext) => void;
    beforeTransactionCommit?: Parameters<typeof PaymentProcessor.prototype.processPaymentRequested> extends never
        ? never
        : NonNullable<ConstructorParameters<typeof PaymentProcessor>[0]["beforeTransactionCommit"]>;
}

export class PaymentWorker {
    private readonly config: PaymentWorkerConfig;
    private readonly pool: Pool;
    private readonly ownsPool: boolean;
    private readonly consumer: RedisStreamConsumer;
    private readonly processor: PaymentProcessor;
    private readonly onError: ((error: unknown, context?: StreamMessageContext) => void) | undefined;

    private recoveryTimer: ReturnType<typeof setInterval> | undefined;

    constructor(options: PaymentWorkerOptions = {}) {
        this.config = getPaymentWorkerConfigFromEnv(process.env, options.config);
        if (options.pool) {
            this.pool = options.pool;
            this.ownsPool = false;
        } else {
            this.pool = new Pool({ connectionString: this.config.databaseUrl });
            this.ownsPool = true;
        }

        const gatewayClient =
            options.gatewayClient ??
            new HttpPaymentGatewayClient(this.config.paymentGatewayUrl, this.config.gatewayTimeoutMs);

        this.processor = new PaymentProcessor({
            pool: this.pool,
            gatewayClient,
            consumerGroup: this.config.consumerGroup,
            ...(options.beforeTransactionCommit !== undefined
                ? { beforeTransactionCommit: options.beforeTransactionCommit }
                : {})
        });

        this.onError = options.onError;

        const stream = getStreamForEvent("PaymentRequested", options.streamPrefix ?? "");

        this.consumer = new RedisStreamConsumer({
            stream,
            group: this.config.consumerGroup,
            consumerName: this.config.consumerName,
            blockMs: this.config.pollBlockMs,
            malformedStrategy: "dead-letter",
            isPermanentError: (error) => error instanceof PermanentPaymentError,
            onError: (error, context) => {
                this.onError?.(error, context);
            }
        });
    }

    async init(): Promise<void> {
        await this.consumer.init();
    }

    async handleEvent(event: ParikshaEvent): Promise<void> {
        if (event.eventType !== "PaymentRequested") {
            // Ignore non-PaymentRequested events (e.g., PaymentCompleted/PaymentFailed) on the shared payments stream.
            return;
        }
        await this.processor.processPaymentRequested(event);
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
