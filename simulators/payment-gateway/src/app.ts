import { createCorsOriginValidator } from "@parikshahub/shared";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { getSimulatorConfigFromEnv, type SimulatorConfig } from "./config.js";
import {
    GatewayConflictError,
    GatewayTimeoutError,
    PaymentGatewayService,
    type GatewayChargeInput
} from "./simulator.js";

const ProcessPaymentSchema = z.object({
    paymentId: z.uuid("paymentId must be a valid UUID"),
    applicationId: z.uuid("applicationId must be a valid UUID"),
    amountInPaise: z.number().int().positive("amountInPaise must be a positive integer"),
    currency: z.literal("INR").optional().default("INR"),
    idempotencyKey: z.string().trim().min(1).max(255).optional(),
    traceId: z.string().trim().min(1).max(255).optional(),
    simulatedOutcome: z.enum(["SUCCESS", "FAIL", "TIMEOUT"]).optional(),
    timeoutLedgerOutcome: z.enum(["COMPLETED", "FAILED"]).optional(),
    failureReason: z.string().trim().min(1).max(255).optional(),
    failureCode: z.string().trim().min(1).max(64).optional(),
    delayMs: z.number().int().min(0).max(30000).optional()
});

export interface CreateSimulatorAppOptions {
    config?: Partial<SimulatorConfig>;
    service?: PaymentGatewayService;
}

export function createSimulatorApp(options: CreateSimulatorAppOptions = {}): {
    app: Express;
    config: SimulatorConfig;
    service: PaymentGatewayService;
} {
    const config = getSimulatorConfigFromEnv(process.env, options.config);
    const service = options.service ?? new PaymentGatewayService(config);
    const app = express();

    app.use(cors({ origin: createCorsOriginValidator() }));
    app.use(express.json());

    app.get("/health", (_req, res) => {
        res.status(200).json({
            success: true,
            service: "payment-gateway-simulator",
            defaultOutcome: config.defaultOutcome,
            failureRate: config.failureRate,
            delayMs: config.delayMs,
            timestamp: new Date().toISOString()
        });
    });

    const handleProcess = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const parsed = ProcessPaymentSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsed.error.issues
                });
                return;
            }

            const headerOutcome = req.header("x-simulate-outcome")?.trim().toUpperCase();
            const parsedHeaderOutcome =
                headerOutcome === "SUCCESS" || headerOutcome === "FAIL" || headerOutcome === "TIMEOUT"
                    ? headerOutcome
                    : undefined;
            const headerTraceId = req.header("x-trace-id")?.trim() || undefined;

            const chargeInput: GatewayChargeInput = {
                paymentId: parsed.data.paymentId,
                applicationId: parsed.data.applicationId,
                amountInPaise: parsed.data.amountInPaise,
                currency: parsed.data.currency
            };

            if (parsed.data.idempotencyKey !== undefined) {
                chargeInput.idempotencyKey = parsed.data.idempotencyKey;
            }
            const traceId = parsed.data.traceId ?? headerTraceId;
            if (traceId !== undefined) {
                chargeInput.traceId = traceId;
            }
            const simulatedOutcome = parsed.data.simulatedOutcome ?? parsedHeaderOutcome;
            if (simulatedOutcome !== undefined) {
                chargeInput.simulatedOutcome = simulatedOutcome;
            }
            if (parsed.data.timeoutLedgerOutcome !== undefined) {
                chargeInput.timeoutLedgerOutcome = parsed.data.timeoutLedgerOutcome;
            }
            if (parsed.data.failureReason !== undefined) {
                chargeInput.failureReason = parsed.data.failureReason;
            }
            if (parsed.data.failureCode !== undefined) {
                chargeInput.failureCode = parsed.data.failureCode;
            }
            if (parsed.data.delayMs !== undefined) {
                chargeInput.delayMs = parsed.data.delayMs;
            }

            const result = await service.processPayment(chargeInput);
            res.status(200).json(result);
        } catch (error) {
            if (error instanceof GatewayTimeoutError) {
                res.status(504).json({
                    success: false,
                    status: "TIMEOUT",
                    message: error.message
                });
                return;
            }
            if (error instanceof GatewayConflictError) {
                res.status(409).json({
                    success: false,
                    message: error.message
                });
                return;
            }
            next(error);
        }
    };

    app.get("/api/payments/:paymentId/status", (req: Request, res: Response) => {
        const paymentId = req.params["paymentId"];
        if (typeof paymentId !== "string" || paymentId.length === 0) {
            res.status(400).json({ success: false, message: "paymentId is required" });
            return;
        }
        const record = service.getPaymentStatus(paymentId);
        if (!record) {
            res.status(404).json({ success: false, message: "Payment record not found in gateway" });
            return;
        }
        res.status(200).json({ success: true, data: record });
    });

    app.post("/api/payments/process", handleProcess);
    app.post("/api/payments/charge", handleProcess);

    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof SyntaxError && "body" in err) {
            res.status(400).json({
                success: false,
                message: "Invalid JSON request body"
            });
            return;
        }
        console.error("Unhandled simulator error:", err);
        res.status(500).json({
            success: false,
            message: "Internal simulator error"
        });
    });

    return { app, config, service };
}
