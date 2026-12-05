import { z } from "zod";

export const CreateExamSchema = z.object({
    code: z
        .string()
        .trim()
        .min(2, "code must be at least 2 characters")
        .max(40)
        .transform((val) => val.toUpperCase()),
    title: z.string().trim().min(3, "title must be at least 3 characters").max(200),
    description: z.string().trim().max(1000).optional(),
    scheduledDate: z.iso.datetime("scheduledDate must be an ISO-8601 datetime"),
    shiftCount: z.number().int().positive("shiftCount must be a positive integer").optional().default(1),
    status: z.enum(["DRAFT", "SCHEDULED"]).optional().default("SCHEDULED")
});

export const ExamIdSchema = z.object({
    id: z.uuid("Exam id must be a valid UUID")
});

export const ExamIdParamSchema = z.object({
    examId: z.uuid("examId must be a valid UUID")
});

export const CreateCentreSchema = z.object({
    code: z
        .string()
        .trim()
        .min(2, "code must be at least 2 characters")
        .max(40)
        .transform((val) => val.toUpperCase()),
    name: z.string().trim().min(2, "name must be at least 2 characters").max(200),
    city: z.string().trim().min(2, "city must be at least 2 characters").max(120),
    district: z
        .string()
        .trim()
        .min(2)
        .max(120)
        .transform((val) => val.toUpperCase())
        .optional(),
    address: z.string().trim().max(500).optional(),
    accessibilitySupported: z.boolean().optional().default(true),
    capacity: z.number().int().positive("capacity must be a positive integer"),
    shifts: z
        .array(
            z.object({
                shiftNumber: z.number().int().positive(),
                capacity: z.number().int().positive()
            })
        )
        .min(1)
        .optional()
});
