import { randomUUID } from "node:crypto";
import { createEvent } from "@parikshahub/shared";
import { Router } from "express";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { HttpError } from "../lib/errors.js";
import { isPrismaUniqueConstraintError } from "../lib/prisma.js";
import {
    CreateCentreSchema,
    CreateExamSchema,
    ExamIdParamSchema,
    ExamIdSchema
} from "../validation/schemas.js";

function withAvailableSeats<T extends { capacity: number; allocatedCount: number }>(centre: T) {
    return {
        ...centre,
        availableSeats: Math.max(0, centre.capacity - centre.allocatedCount)
    };
}

export function createExamsRouter(prismaClient: PrismaClient): Router {
    const router = Router();

    router.post("/", async (req, res, next) => {
        try {
            const parsed = CreateExamSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsed.error.issues
                });
                return;
            }

            const traceIdHeader = req.header("x-trace-id")?.trim();
            const traceId = traceIdHeader && traceIdHeader.length > 0 ? traceIdHeader : randomUUID();

            const { code, title, description, scheduledDate, shiftCount, status } = parsed.data;

            const result = await prismaClient.$transaction(async (tx) => {
                const exam = await tx.exam.create({
                    data: {
                        code,
                        title,
                        ...(description !== undefined ? { description } : {}),
                        scheduledDate: new Date(scheduledDate),
                        shiftCount,
                        status
                    }
                });

                let eventTraceId: string | undefined;
                if (exam.status === "SCHEDULED") {
                    const event = createEvent({
                        eventType: "ExamScheduled",
                        traceId,
                        occurredAt: exam.createdAt.toISOString(),
                        payload: {
                            examId: exam.id,
                            examCode: exam.code,
                            title: exam.title,
                            scheduledDate: exam.scheduledDate.toISOString(),
                            shiftCount: exam.shiftCount,
                            scheduledAt: exam.createdAt.toISOString()
                        }
                    });
                    eventTraceId = event.traceId;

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
                }

                return { exam, traceId: eventTraceId ?? traceId };
            });

            res.status(201).json({
                success: true,
                examId: result.exam.id,
                traceId: result.traceId,
                data: result.exam
            });
        } catch (error) {
            if (isPrismaUniqueConstraintError(error)) {
                res.status(409).json({
                    success: false,
                    message: "An examination with this code already exists"
                });
                return;
            }
            next(error);
        }
    });

    router.get("/", async (_req, res, next) => {
        try {
            const exams = await prismaClient.exam.findMany({
                orderBy: { scheduledDate: "asc" },
                include: {
                    centres: {
                        orderBy: { code: "asc" }
                    }
                }
            });

            const data = exams.map((exam) => {
                const centres = exam.centres.map(withAvailableSeats);
                const totalCapacity = centres.reduce((sum, c) => sum + c.capacity, 0);
                const totalAllocated = centres.reduce((sum, c) => sum + c.allocatedCount, 0);
                return {
                    ...exam,
                    centres,
                    totalCapacity,
                    totalAllocated,
                    availableSeats: Math.max(0, totalCapacity - totalAllocated)
                };
            });

            res.status(200).json({
                success: true,
                data
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/:id", async (req, res, next) => {
        try {
            const parsedParams = ExamIdSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const exam = await prismaClient.exam.findUnique({
                where: { id: parsedParams.data.id },
                include: {
                    centres: {
                        orderBy: { code: "asc" }
                    },
                    _count: {
                        select: { allocations: true }
                    }
                }
            });

            if (!exam) {
                res.status(404).json({
                    success: false,
                    message: "Examination not found"
                });
                return;
            }

            const centres = exam.centres.map(withAvailableSeats);
            const totalCapacity = centres.reduce((sum, c) => sum + c.capacity, 0);
            const totalAllocated = centres.reduce((sum, c) => sum + c.allocatedCount, 0);

            res.status(200).json({
                success: true,
                data: {
                    ...exam,
                    centres,
                    totalCapacity,
                    totalAllocated,
                    availableSeats: Math.max(0, totalCapacity - totalAllocated)
                }
            });
        } catch (error) {
            next(error);
        }
    });

    router.post("/:examId/centres", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const parsedBody = CreateCentreSchema.safeParse(req.body);
            if (!parsedBody.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedBody.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const { code, name, city, district, address, accessibilitySupported, capacity, shifts } =
                parsedBody.data;

            const centre = await prismaClient.$transaction(async (tx) => {
                const exam = await tx.exam.findUnique({
                    where: { id: examId }
                });
                if (!exam) {
                    throw new HttpError(404, "Examination not found");
                }

                const shiftRows =
                    shifts ??
                    (() => {
                        const shiftCount = capacity >= exam.shiftCount ? exam.shiftCount : 1;
                        const base = Math.floor(capacity / shiftCount);
                        const rem = capacity % shiftCount;
                        return Array.from({ length: shiftCount }, (_, idx) => ({
                            shiftNumber: idx + 1,
                            capacity: base + (idx < rem ? 1 : 0)
                        }));
                    })();

                const totalCapacity = shiftRows.reduce((sum, s) => sum + s.capacity, 0);

                return tx.examCentre.create({
                    data: {
                        examId,
                        code,
                        name,
                        city,
                        district: district ?? city.toUpperCase(),
                        accessibilitySupported,
                        ...(address !== undefined ? { address } : {}),
                        capacity: totalCapacity,
                        shifts: {
                            create: shiftRows.map((s) => ({
                                shiftNumber: s.shiftNumber,
                                capacity: s.capacity
                            }))
                        }
                    },
                    include: {
                        shifts: {
                            orderBy: { shiftNumber: "asc" }
                        }
                    }
                });
            });

            res.status(201).json({
                success: true,
                data: withAvailableSeats(centre)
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
                res.status(409).json({
                    success: false,
                    message: "A centre with this code already exists for the examination"
                });
                return;
            }
            next(error);
        }
    });

    router.get("/:examId/centres", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const exam = await prismaClient.exam.findUnique({
                where: { id: examId }
            });
            if (!exam) {
                res.status(404).json({
                    success: false,
                    message: "Examination not found"
                });
                return;
            }

            const centres = await prismaClient.examCentre.findMany({
                where: { examId },
                orderBy: { code: "asc" },
                include: {
                    shifts: {
                        orderBy: { shiftNumber: "asc" }
                    }
                }
            });

            res.status(200).json({
                success: true,
                data: centres.map(withAvailableSeats)
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/:examId/allocations", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const exam = await prismaClient.exam.findUnique({
                where: { id: examId }
            });
            if (!exam) {
                res.status(404).json({
                    success: false,
                    message: "Examination not found"
                });
                return;
            }

            const allocations = await prismaClient.seatAllocation.findMany({
                where: { examId },
                orderBy: { allocatedAt: "asc" },
                include: {
                    centre: true
                }
            });

            res.status(200).json({
                success: true,
                data: allocations
            });
        } catch (error) {
            next(error);
        }
    });

    return router;
}
