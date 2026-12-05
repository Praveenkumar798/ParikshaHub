export interface PaymentWorkerConfig {
    databaseUrl: string;
    paymentGatewayUrl: string;
    gatewayTimeoutMs: number;
    consumerGroup: string;
    consumerName: string;
    recoveryIdleMs: number;
    pollBlockMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
    if (!value || value.trim() === "") {
        return fallback;
    }
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getPaymentWorkerConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<PaymentWorkerConfig> = {}
): PaymentWorkerConfig {
    const databaseUrl = overrides.databaseUrl ?? env["DATABASE_URL"]?.trim();
    if (!databaseUrl) {
        throw new Error("DATABASE_URL environment variable is not set");
    }

    return {
        databaseUrl,
        paymentGatewayUrl:
            overrides.paymentGatewayUrl ?? (env["PAYMENT_GATEWAY_URL"]?.trim() || "http://127.0.0.1:4101"),
        gatewayTimeoutMs:
            overrides.gatewayTimeoutMs ?? parsePositiveInt(env["PAYMENT_GATEWAY_TIMEOUT_MS"], 10000),
        consumerGroup:
            overrides.consumerGroup ?? (env["PAYMENT_CONSUMER_GROUP"]?.trim() || "payment-worker-group"),
        consumerName:
            overrides.consumerName ?? (env["PAYMENT_CONSUMER_NAME"]?.trim() || "payment-worker-1"),
        recoveryIdleMs:
            overrides.recoveryIdleMs ?? parsePositiveInt(env["PAYMENT_RECOVERY_IDLE_MS"], 30000),
        pollBlockMs: overrides.pollBlockMs ?? parsePositiveInt(env["PAYMENT_POLL_BLOCK_MS"], 2000)
    };
}
