import { z } from "zod";

export interface GatewayChargeRequest {
    paymentId: string;
    applicationId: string;
    amountInPaise: number;
    currency: "INR";
    idempotencyKey: string;
    traceId: string;
}

export const GatewayChargeResponseSchema = z.object({
    success: z.boolean(),
    idempotent: z.boolean().optional(),
    status: z.enum(["COMPLETED", "FAILED"]),
    paymentId: z.string(),
    applicationId: z.string(),
    transactionRef: z.string().min(1).optional(),
    reason: z.string().min(1).optional(),
    errorCode: z.string().min(1).optional(),
    processedAt: z.string()
});

export type GatewayChargeResponse = z.infer<typeof GatewayChargeResponseSchema>;

export class PermanentGatewayError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentGatewayError";
    }
}

export interface PaymentGatewayPort {
    charge(request: GatewayChargeRequest): Promise<GatewayChargeResponse>;
}

export class HttpPaymentGatewayClient implements PaymentGatewayPort {
    private readonly baseUrl: string;
    private readonly timeoutMs: number;

    constructor(baseUrl: string, timeoutMs = 10000) {
        this.baseUrl = baseUrl.replace(/\/+$/, "");
        this.timeoutMs = timeoutMs;
    }

    async charge(request: GatewayChargeRequest): Promise<GatewayChargeResponse> {
        const response = await fetch(`${this.baseUrl}/api/payments/process`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-trace-id": request.traceId
            },
            body: JSON.stringify(request),
            signal: AbortSignal.timeout(this.timeoutMs)
        });

        if (response.status >= 500 || response.status === 408 || response.status === 429) {
            const text = await response.text();
            throw new Error(`Payment gateway transient error (${response.status}): ${text}`);
        }

        if (!response.ok && response.status !== 402) {
            const text = await response.text();
            throw new PermanentGatewayError(`Payment gateway rejected request (${response.status}): ${text}`);
        }

        const rawJson: unknown = await response.json();
        return GatewayChargeResponseSchema.parse(rawJson);
    }
}
