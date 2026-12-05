import { randomUUID } from "node:crypto";
import { createEvent, type EventByType } from "@parikshahub/shared";
import type { Pool, PoolClient } from "pg";
import { PermanentGatewayError, type GatewayChargeResponse, type PaymentGatewayPort } from "./gatewayClient.js";

export class PermanentPaymentError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentPaymentError";
    }
}

export type PaymentRequestedEvent = EventByType<"PaymentRequested">;

export interface PaymentProcessingOutcome {
    outcome: "COMPLETED" | "FAILED" | "DUPLICATE_SKIPPED";
    paymentId: string;
    eventId: string;
    traceId: string;
    outgoingEventId?: string;
    transactionRef?: string;
    reason?: string;
}

interface PaymentRow {
    id: string;
    applicationId: string;
    amount: number;
    currency: string;
    status: "PENDING" | "COMPLETED" | "FAILED";
    idempotencyKey: string;
}

export interface PaymentProcessorOptions {
    pool: Pool;
    gatewayClient: PaymentGatewayPort;
    consumerGroup: string;
    beforeTransactionCommit?: (client: PoolClient) => Promise<void>;
}

export class PaymentProcessor {
    private readonly pool: Pool;
    private readonly gatewayClient: PaymentGatewayPort;
    private readonly consumerGroup: string;
    private readonly beforeTransactionCommit: ((client: PoolClient) => Promise<void>) | undefined;

    constructor(options: PaymentProcessorOptions) {
        this.pool = options.pool;
        this.gatewayClient = options.gatewayClient;
        this.consumerGroup = options.consumerGroup;
        this.beforeTransactionCommit = options.beforeTransactionCommit;
    }

    async processPaymentRequested(event: PaymentRequestedEvent): Promise<PaymentProcessingOutcome> {
        const { paymentId, applicationId, candidateId, examId, amountInPaise } = event.payload;

        // Fast pre-check avoids redundant gateway calls on duplicate redeliveries.
        const preProcessed = await this.pool.query<{ id: string }>(
            `SELECT "id" FROM "ProcessedEvent" WHERE "eventId" = $1 LIMIT 1`,
            [event.eventId]
        );
        if (preProcessed.rowCount && preProcessed.rowCount > 0) {
            return {
                outcome: "DUPLICATE_SKIPPED",
                paymentId,
                eventId: event.eventId,
                traceId: event.traceId
            };
        }

        const prePaymentRes = await this.pool.query<PaymentRow>(
            `SELECT "id", "applicationId", "amount", "currency", "status", "idempotencyKey"
             FROM "Payment"
             WHERE "id" = $1
             LIMIT 1`,
            [paymentId]
        );

        const existingPayment = prePaymentRes.rows[0];
        if (!existingPayment) {
            throw new PermanentPaymentError(`Payment record not found for paymentId="${paymentId}"`);
        }

        if (existingPayment.status !== "PENDING") {
            await this.recordProcessedEventOnly(event.eventId, paymentId);
            return {
                outcome: "DUPLICATE_SKIPPED",
                paymentId,
                eventId: event.eventId,
                traceId: event.traceId
            };
        }

        // Call external gateway simulator using the persisted payment idempotencyKey.
        let gatewayResponse: GatewayChargeResponse;
        try {
            gatewayResponse = await this.gatewayClient.charge({
                paymentId: existingPayment.id,
                applicationId: existingPayment.applicationId,
                amountInPaise,
                currency: "INR",
                idempotencyKey: existingPayment.idempotencyKey,
                traceId: event.traceId
            });
        } catch (error) {
            if (error instanceof PermanentGatewayError) {
                throw new PermanentPaymentError(error.message);
            }
            throw error;
        }

        // Persist Payment status update, ProcessedEvent marker, and outgoing OutboxEvent atomically.
        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");

            const lockedRes = await client.query<PaymentRow>(
                `SELECT "id", "applicationId", "amount", "currency", "status", "idempotencyKey"
                 FROM "Payment"
                 WHERE "id" = $1
                 FOR UPDATE`,
                [paymentId]
            );
            const lockedPayment = lockedRes.rows[0];
            if (!lockedPayment) {
                throw new Error(`Payment record disappeared for paymentId="${paymentId}"`);
            }

            const markerRes = await client.query<{ id: string }>(
                `INSERT INTO "ProcessedEvent" ("id", "eventId", "consumerGroup", "paymentId")
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT ("eventId") DO NOTHING
                 RETURNING "id"`,
                [randomUUID(), event.eventId, this.consumerGroup, paymentId]
            );

            if (markerRes.rowCount === 0 || lockedPayment.status !== "PENDING") {
                await client.query("COMMIT");
                return {
                    outcome: "DUPLICATE_SKIPPED",
                    paymentId,
                    eventId: event.eventId,
                    traceId: event.traceId
                };
            }

            const outcome = await this.applyGatewayOutcome(client, {
                event,
                payment: lockedPayment,
                candidateId,
                examId,
                applicationId,
                gatewayResponse
            });

            if (this.beforeTransactionCommit) {
                await this.beforeTransactionCommit(client);
            }

            await client.query("COMMIT");
            return outcome;
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    }

    private async recordProcessedEventOnly(eventId: string, paymentId: string): Promise<void> {
        await this.pool.query(
            `INSERT INTO "ProcessedEvent" ("id", "eventId", "consumerGroup", "paymentId")
             VALUES ($1, $2, $3, $4)
             ON CONFLICT ("eventId") DO NOTHING`,
            [randomUUID(), eventId, this.consumerGroup, paymentId]
        );
    }

    private async applyGatewayOutcome(
        client: PoolClient,
        params: {
            event: PaymentRequestedEvent;
            payment: PaymentRow;
            candidateId: string;
            examId: string;
            applicationId: string;
            gatewayResponse: GatewayChargeResponse;
        }
    ): Promise<PaymentProcessingOutcome> {
        const { event, payment, candidateId, examId, applicationId, gatewayResponse } = params;

        if (gatewayResponse.status === "COMPLETED") {
            const transactionRef = gatewayResponse.transactionRef;
            if (!transactionRef) {
                throw new Error("Gateway returned COMPLETED status without transactionRef");
            }

            await client.query(
                `UPDATE "Payment"
                 SET "status" = 'COMPLETED'::"PaymentStatus",
                     "gatewayTransactionRef" = $2,
                     "failureReason" = NULL,
                     "updatedAt" = NOW()
                 WHERE "id" = $1`,
                [payment.id, transactionRef]
            );

            const outgoingEvent = createEvent({
                eventType: "PaymentCompleted",
                traceId: event.traceId,
                occurredAt: gatewayResponse.processedAt,
                payload: {
                    paymentId: payment.id,
                    applicationId,
                    candidateId,
                    examId,
                    transactionRef,
                    amountInPaise: payment.amount,
                    paidAt: gatewayResponse.processedAt
                }
            });

            await client.query(
                `INSERT INTO "OutboxEvent"
                    ("id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "status", "attempts", "nextAttemptAt", "createdAt")
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING'::"OutboxStatus", 0, NOW(), NOW())`,
                [
                    randomUUID(),
                    outgoingEvent.eventId,
                    outgoingEvent.eventType,
                    outgoingEvent.schemaVersion,
                    outgoingEvent.traceId,
                    JSON.stringify(outgoingEvent.payload)
                ]
            );

            return {
                outcome: "COMPLETED",
                paymentId: payment.id,
                eventId: event.eventId,
                traceId: event.traceId,
                outgoingEventId: outgoingEvent.eventId,
                transactionRef
            };
        }

        const reason = gatewayResponse.reason ?? "Payment declined by gateway";
        await client.query(
            `UPDATE "Payment"
             SET "status" = 'FAILED'::"PaymentStatus",
                 "failureReason" = $2,
                 "updatedAt" = NOW()
             WHERE "id" = $1`,
            [payment.id, reason]
        );

        const outgoingEvent = createEvent({
            eventType: "PaymentFailed",
            traceId: event.traceId,
            occurredAt: gatewayResponse.processedAt,
            payload: {
                paymentId: payment.id,
                applicationId,
                candidateId,
                examId,
                reason,
                ...(gatewayResponse.errorCode !== undefined ? { errorCode: gatewayResponse.errorCode } : {}),
                failedAt: gatewayResponse.processedAt
            }
        });

        await client.query(
            `INSERT INTO "OutboxEvent"
                ("id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "status", "attempts", "nextAttemptAt", "createdAt")
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING'::"OutboxStatus", 0, NOW(), NOW())`,
            [
                randomUUID(),
                outgoingEvent.eventId,
                outgoingEvent.eventType,
                outgoingEvent.schemaVersion,
                outgoingEvent.traceId,
                JSON.stringify(outgoingEvent.payload)
            ]
        );

        return {
            outcome: "FAILED",
            paymentId: payment.id,
            eventId: event.eventId,
            traceId: event.traceId,
            outgoingEventId: outgoingEvent.eventId,
            reason
        };
    }
}
