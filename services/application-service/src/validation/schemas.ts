import { z } from "zod";

export const CreateCandidateSchema = z.object({
    fullName: z.string().trim().min(2, "fullName must be at least 2 characters").max(120),
    email: z.string().trim().email("Invalid email address").transform((val) => val.toLowerCase()),
    phone: z.string().trim().min(7, "phone must be at least 7 characters").max(20)
});

export const CreateApplicationSchema = z.object({
    candidateId: z.uuid("candidateId must be a valid UUID"),
    examId: z.uuid("examId must be a valid UUID"),
    category: z.enum(["GENERAL", "OBC", "SC", "ST", "EWS"])
});

export const ApplicationIdParamSchema = z.object({
    id: z.uuid("Application id must be a valid UUID")
});

export const RequestPaymentSchema = z.object({
    applicationId: z.uuid("applicationId must be a valid UUID"),
    idempotencyKey: z.string().trim().min(1, "idempotencyKey is required").max(255),
    amount: z.number().int().positive("amount must be a positive integer in paise").optional(),
    currency: z.literal("INR").optional()
});

export const PaymentIdParamSchema = z.object({
    id: z.uuid("Payment id must be a valid UUID")
});

export const PaymentCallbackSchema = z.object({
    paymentId: z.uuid("paymentId must be a valid UUID"),
    status: z.enum(["COMPLETED", "FAILED"]),
    transactionRef: z.string().trim().min(1).optional(),
    reason: z.string().trim().min(1).optional(),
    errorCode: z.string().trim().min(1).optional(),
    paidAt: z.iso.datetime().optional(),
    failedAt: z.iso.datetime().optional()
});
