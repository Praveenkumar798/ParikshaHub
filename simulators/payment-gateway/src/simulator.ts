import { randomUUID } from "node:crypto";
import type { SimulatorConfig } from "./config.js";

export interface GatewayChargeInput {
    paymentId: string;
    applicationId: string;
    amountInPaise: number;
    currency: "INR";
    idempotencyKey?: string;
    traceId?: string;
    simulatedOutcome?: "SUCCESS" | "FAIL" | "TIMEOUT";
    timeoutLedgerOutcome?: "COMPLETED" | "FAILED";
    failureReason?: string;
    failureCode?: string;
    delayMs?: number;
}

export interface GatewayChargeResult {
    success: boolean;
    idempotent: boolean;
    status: "COMPLETED" | "FAILED";
    paymentId: string;
    applicationId: string;
    idempotencyKey: string;
    amountInPaise: number;
    currency: "INR";
    transactionRef?: string;
    reason?: string;
    errorCode?: string;
    traceId?: string;
    processedAt: string;
}

export class GatewayConflictError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "GatewayConflictError";
    }
}

export class GatewayTimeoutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "GatewayTimeoutError";
    }
}

export class PaymentGatewayService {
    private readonly config: SimulatorConfig;
    private readonly processedByKey = new Map<string, GatewayChargeResult>();
    private readonly processedByPaymentId = new Map<string, GatewayChargeResult>();
    private readonly inFlightByKey = new Map<string, Promise<GatewayChargeResult>>();

    constructor(config: SimulatorConfig) {
        this.config = config;
    }

    getPaymentStatus(paymentId: string): GatewayChargeResult | undefined {
        return this.processedByPaymentId.get(paymentId);
    }

    async processPayment(input: GatewayChargeInput): Promise<GatewayChargeResult> {
        const key = input.idempotencyKey ?? input.paymentId;

        const existing = this.processedByKey.get(key);
        if (existing) {
            if (existing.paymentId !== input.paymentId) {
                throw new GatewayConflictError(
                    `Idempotency key "${key}" has already been used for payment "${existing.paymentId}"`
                );
            }
            return {
                ...existing,
                idempotent: true
            };
        }

        const inFlight = this.inFlightByKey.get(key);
        if (inFlight) {
            const awaited = await inFlight;
            if (awaited.paymentId !== input.paymentId) {
                throw new GatewayConflictError(
                    `Idempotency key "${key}" has already been used for payment "${awaited.paymentId}"`
                );
            }
            return {
                ...awaited,
                idempotent: true
            };
        }

        const promise = this.executeCharge(key, input);
        this.inFlightByKey.set(key, promise);

        try {
            return await promise;
        } finally {
            this.inFlightByKey.delete(key);
        }
    }

    private async executeCharge(key: string, input: GatewayChargeInput): Promise<GatewayChargeResult> {
        const delayMs = input.delayMs ?? this.config.delayMs;
        if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
        }

        if (input.simulatedOutcome === "TIMEOUT") {
            if (input.timeoutLedgerOutcome) {
                const processedAt = new Date().toISOString();
                const ledgerEntry: GatewayChargeResult =
                    input.timeoutLedgerOutcome === "COMPLETED"
                        ? {
                              success: true,
                              idempotent: false,
                              status: "COMPLETED",
                              paymentId: input.paymentId,
                              applicationId: input.applicationId,
                              idempotencyKey: key,
                              amountInPaise: input.amountInPaise,
                              currency: input.currency,
                              transactionRef: `PGW-${randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`,
                              processedAt,
                              ...(input.traceId !== undefined ? { traceId: input.traceId } : {})
                          }
                        : {
                              success: false,
                              idempotent: false,
                              status: "FAILED",
                              paymentId: input.paymentId,
                              applicationId: input.applicationId,
                              idempotencyKey: key,
                              amountInPaise: input.amountInPaise,
                              currency: input.currency,
                              reason: input.failureReason ?? "Simulated gateway failure",
                              errorCode: input.failureCode ?? "GATEWAY_DECLINED",
                              processedAt,
                              ...(input.traceId !== undefined ? { traceId: input.traceId } : {})
                          };
                this.processedByKey.set(key, ledgerEntry);
                this.processedByPaymentId.set(input.paymentId, ledgerEntry);
            }
            throw new GatewayTimeoutError(`Simulated gateway timeout for payment "${input.paymentId}"`);
        }

        const shouldSucceed = this.resolveOutcome(input.simulatedOutcome);
        const processedAt = new Date().toISOString();

        const base = {
            idempotent: false,
            paymentId: input.paymentId,
            applicationId: input.applicationId,
            idempotencyKey: key,
            amountInPaise: input.amountInPaise,
            currency: input.currency,
            processedAt,
            ...(input.traceId !== undefined ? { traceId: input.traceId } : {})
        };

        const result: GatewayChargeResult = shouldSucceed
            ? {
                  ...base,
                  success: true,
                  status: "COMPLETED",
                  transactionRef: `PGW-${randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`
              }
            : {
                  ...base,
                  success: false,
                  status: "FAILED",
                  reason: input.failureReason ?? "Simulated payment gateway decline",
                  errorCode: input.failureCode ?? "GATEWAY_DECLINED"
              };

        this.processedByKey.set(key, result);
        this.processedByPaymentId.set(input.paymentId, result);
        return result;
    }

    private resolveOutcome(override?: "SUCCESS" | "FAIL"): boolean {
        if (override === "SUCCESS") {
            return true;
        }
        if (override === "FAIL") {
            return false;
        }

        if (this.config.defaultOutcome === "FAIL") {
            return false;
        }
        if (this.config.defaultOutcome === "RANDOM") {
            return Math.random() >= this.config.failureRate;
        }
        return true;
    }
}
