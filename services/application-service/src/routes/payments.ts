import { randomUUID } from "node:crypto";
import { createEvent } from "@parikshahub/shared";
import { Router } from "express";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { HttpError } from "../lib/errors.js";
import { isPrismaUniqueConstraintError } from "../lib/prisma.js";
import {
    PaymentCallbackSchema,
    PaymentIdParamSchema,
    RequestPaymentSchema
} from "../validation/schemas.js";

const DEFAULT_APPLICATION_FEE_PAISE = (() => {
    const raw = process.env["DEFAULT_APPLICATION_FEE_PAISE"];
    if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isInteger(parsed) && parsed > 0) {
            return parsed;
        }
    }
    return 50000;
})();

export function createPaymentsRouter(prismaClient: PrismaClient): Router {
    const router = Router();

    router.post("/request", async (req, res, next) => {
        const parsed = RequestPaymentSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                message: "Validation failed",
                errors: parsed.error.issues
            });
            return;
        }

        const { applicationId, idempotencyKey } = parsed.data;
        const amount = parsed.data.amount ?? DEFAULT_APPLICATION_FEE_PAISE;
        const currency = parsed.data.currency ?? "INR";
        const traceIdHeader = req.header("x-trace-id")?.trim();
        const traceId = traceIdHeader && traceIdHeader.length > 0 ? traceIdHeader : randomUUID();

        try {
            const result = await prismaClient.$transaction(async (tx) => {
                const existingPayment = await tx.payment.findUnique({
                    where: { idempotencyKey }
                });

                if (existingPayment) {
                    if (existingPayment.applicationId !== applicationId) {
                        throw new HttpError(
                            409,
                            "Idempotency key has already been used for a different application"
                        );
                    }
                    return {
                        idempotent: true as const,
                        payment: existingPayment,
                        traceId: undefined
                    };
                }

                const application = await tx.application.findUnique({
                    where: { id: applicationId }
                });
                if (!application) {
                    throw new HttpError(404, "Application not found");
                }

                const payment = await tx.payment.create({
                    data: {
                        applicationId,
                        amount,
                        currency,
                        status: "PENDING",
                        idempotencyKey
                    }
                });

                const event = createEvent({
                    eventType: "PaymentRequested",
                    traceId,
                    occurredAt: payment.createdAt.toISOString(),
                    payload: {
                        paymentId: payment.id,
                        applicationId: payment.applicationId,
                        candidateId: application.candidateId,
                        examId: application.examId,
                        amountInPaise: payment.amount,
                        currency: "INR",
                        requestedAt: payment.createdAt.toISOString()
                    }
                });

                await tx.outboxEvent.create({
                    data: {
                        eventId: event.eventId,
                        eventType: event.eventType,
                        schemaVersion: event.schemaVersion,
                        traceId: event.traceId,
                        payload: event.payload as Prisma.InputJsonValue,
                        status: "PENDING",
                        attempts: 0
                    }
                });

                return {
                    idempotent: false as const,
                    payment,
                    traceId: event.traceId
                };
            });

            const statusCode = result.idempotent ? 200 : 201;
            res.status(statusCode).json({
                success: true,
                idempotent: result.idempotent,
                paymentId: result.payment.id,
                status: result.payment.status,
                ...(result.traceId ? { traceId: result.traceId } : {}),
                data: result.payment
            });
        } catch (error) {
            if (error instanceof HttpError) {
                res.status(error.statusCode).json({
                    success: false,
                    message: error.message
                });
                return;
            }
            if (isPrismaUniqueConstraintError(error)) {
                const existing = await prismaClient.payment.findUnique({
                    where: { idempotencyKey }
                });
                if (existing && existing.applicationId === applicationId) {
                    res.status(200).json({
                        success: true,
                        idempotent: true,
                        paymentId: existing.id,
                        status: existing.status,
                        data: existing
                    });
                    return;
                }
                res.status(409).json({
                    success: false,
                    message: "Idempotency conflict on payment request"
                });
                return;
            }
            next(error);
        }
    });

    async function applyGatewayStatusIdempotently(params: {
        paymentId: string;
        status: "COMPLETED" | "FAILED";
        transactionRef?: string | undefined;
        reason?: string | undefined;
        errorCode?: string | undefined;
        occurredAt?: string | undefined;
        traceIdOverride?: string | undefined;
    }) {
        return prismaClient.$transaction(async (tx) => {
            const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
                SELECT "id" FROM "Payment" WHERE "id" = ${params.paymentId}::uuid FOR UPDATE
            `;
            if (lockedRows.length === 0) {
                throw new HttpError(404, "Payment not found");
            }

            const payment = await tx.payment.findUnique({
                where: { id: params.paymentId },
                include: { application: true }
            });
            if (!payment) {
                throw new HttpError(404, "Payment not found");
            }

            if (payment.status !== "PENDING") {
                return {
                    idempotent: true as const,
                    payment
                };
            }

            let traceId = params.traceIdOverride;
            if (!traceId) {
                const requestedOutbox = await tx.outboxEvent.findFirst({
                    where: {
                        eventType: "PaymentRequested",
                        payload: { path: ["paymentId"], equals: payment.id }
                    },
                    orderBy: { createdAt: "asc" }
                });
                traceId = requestedOutbox?.traceId ?? randomUUID();
            }

            const eventTime = params.occurredAt ?? new Date().toISOString();

            if (params.status === "COMPLETED") {
                const txRef = params.transactionRef;
                if (!txRef) {
                    throw new HttpError(400, "transactionRef is required for COMPLETED callback");
                }

                const updated = await tx.payment.update({
                    where: { id: payment.id },
                    data: {
                        status: "COMPLETED",
                        gatewayTransactionRef: txRef,
                        failureReason: null
                    }
                });

                const event = createEvent({
                    eventType: "PaymentCompleted",
                    traceId,
                    occurredAt: eventTime,
                    payload: {
                        paymentId: updated.id,
                        applicationId: updated.applicationId,
                        candidateId: payment.application.candidateId,
                        examId: payment.application.examId,
                        transactionRef: txRef,
                        amountInPaise: updated.amount,
                        paidAt: eventTime
                    }
                });

                await tx.outboxEvent.create({
                    data: {
                        eventId: event.eventId,
                        eventType: event.eventType,
                        schemaVersion: event.schemaVersion,
                        traceId: event.traceId,
                        payload: event.payload as Prisma.InputJsonValue,
                        status: "PENDING",
                        attempts: 0
                    }
                });

                return { idempotent: false as const, payment: updated, traceId: event.traceId };
            }

            const failureReason = params.reason ?? "Payment failed via gateway callback";
            const updated = await tx.payment.update({
                where: { id: payment.id },
                data: {
                    status: "FAILED",
                    failureReason
                }
            });

            const event = createEvent({
                eventType: "PaymentFailed",
                traceId,
                occurredAt: eventTime,
                payload: {
                    paymentId: updated.id,
                    applicationId: updated.applicationId,
                    candidateId: payment.application.candidateId,
                    examId: payment.application.examId,
                    reason: failureReason,
                    ...(params.errorCode !== undefined ? { errorCode: params.errorCode } : {}),
                    failedAt: eventTime
                }
            });

            await tx.outboxEvent.create({
                data: {
                    eventId: event.eventId,
                    eventType: event.eventType,
                    schemaVersion: event.schemaVersion,
                    traceId: event.traceId,
                    payload: event.payload as Prisma.InputJsonValue,
                    status: "PENDING",
                    attempts: 0
                }
            });

            return { idempotent: false as const, payment: updated, traceId: event.traceId };
        });
    }

    router.post("/callback", async (req, res, next) => {
        const parsed = PaymentCallbackSchema.safeParse(req.body);
        if (!parsed.success) {
            res.status(400).json({
                success: false,
                message: "Validation failed",
                errors: parsed.error.issues
            });
            return;
        }

        try {
            const traceIdHeader = req.header("x-trace-id")?.trim();
            const result = await applyGatewayStatusIdempotently({
                paymentId: parsed.data.paymentId,
                status: parsed.data.status,
                transactionRef: parsed.data.transactionRef,
                reason: parsed.data.reason,
                errorCode: parsed.data.errorCode,
                occurredAt: parsed.data.paidAt ?? parsed.data.failedAt,
                traceIdOverride: traceIdHeader && traceIdHeader.length > 0 ? traceIdHeader : undefined
            });

            res.status(200).json({
                success: true,
                idempotent: result.idempotent,
                paymentId: result.payment.id,
                status: result.payment.status,
                transactionRef: result.payment.gatewayTransactionRef,
                ...("traceId" in result && result.traceId ? { traceId: result.traceId } : {}),
                data: result.payment
            });
        } catch (error) {
            if (error instanceof HttpError) {
                res.status(error.statusCode).json({ success: false, message: error.message });
                return;
            }
            next(error);
        }
    });

    router.post("/:id/reconcile", async (req, res, next) => {
        const parsedParams = PaymentIdParamSchema.safeParse(req.params);
        if (!parsedParams.success) {
            res.status(400).json({
                success: false,
                message: "Validation failed",
                errors: parsedParams.error.issues
            });
            return;
        }

        try {
            const gatewayBaseUrl =
                (typeof req.body?.gatewayUrl === "string" && req.body.gatewayUrl.trim()) ||
                process.env["PAYMENT_GATEWAY_URL"]?.trim() ||
                "http://127.0.0.1:4101";

            const gwRes = await fetch(
                `${gatewayBaseUrl.replace(/\/+$/, "")}/api/payments/${parsedParams.data.id}/status`,
                { signal: AbortSignal.timeout(5000) }
            );
            if (gwRes.status === 404) {
                const existing = await prismaClient.payment.findUnique({
                    where: { id: parsedParams.data.id }
                });
                if (!existing) {
                    res.status(404).json({ success: false, message: "Payment not found" });
                    return;
                }
                res.status(200).json({
                    success: true,
                    reconciled: false,
                    paymentId: existing.id,
                    status: existing.status,
                    transactionRef: existing.gatewayTransactionRef,
                    data: existing
                });
                return;
            }
            if (!gwRes.ok) {
                res.status(502).json({
                    success: false,
                    message: `Gateway status query failed with HTTP ${gwRes.status}`
                });
                return;
            }

            const gwJson = (await gwRes.json()) as {
                data: {
                    status: "COMPLETED" | "FAILED";
                    transactionRef?: string;
                    reason?: string;
                    errorCode?: string;
                    processedAt?: string;
                    traceId?: string;
                };
            };

            const result = await applyGatewayStatusIdempotently({
                paymentId: parsedParams.data.id,
                status: gwJson.data.status,
                transactionRef: gwJson.data.transactionRef,
                reason: gwJson.data.reason,
                errorCode: gwJson.data.errorCode,
                occurredAt: gwJson.data.processedAt,
                traceIdOverride: gwJson.data.traceId
            });

            res.status(200).json({
                success: true,
                reconciled: true,
                idempotent: result.idempotent,
                paymentId: result.payment.id,
                status: result.payment.status,
                transactionRef: result.payment.gatewayTransactionRef,
                data: result.payment
            });
        } catch (error) {
            if (error instanceof HttpError) {
                res.status(error.statusCode).json({ success: false, message: error.message });
                return;
            }
            next(error);
        }
    });

    router.get("/:id", async (req, res, next) => {
        const parsedParams = PaymentIdParamSchema.safeParse(req.params);
        if (!parsedParams.success) {
            res.status(400).json({
                success: false,
                message: "Validation failed",
                errors: parsedParams.error.issues
            });
            return;
        }
        try {
            const payment = await prismaClient.payment.findUnique({
                where: { id: parsedParams.data.id }
            });
            if (!payment) {
                res.status(404).json({ success: false, message: "Payment not found" });
                return;
            }
            res.status(200).json({ success: true, data: payment });
        } catch (error) {
            next(error);
        }
    });

    return router;
}
