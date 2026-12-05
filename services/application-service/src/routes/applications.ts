import { randomUUID } from "node:crypto";
import { createEvent } from "@parikshahub/shared";
import { Router } from "express";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { HttpError } from "../lib/errors.js";
import { isPrismaUniqueConstraintError } from "../lib/prisma.js";
import { ApplicationIdParamSchema, CreateApplicationSchema } from "../validation/schemas.js";

export function createApplicationsRouter(prismaClient: PrismaClient): Router {
    const router = Router();

    router.post("/", async (req, res, next) => {
        try {
            const parsed = CreateApplicationSchema.safeParse(req.body);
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

            const { candidateId, examId, category } = parsed.data;

            const result = await prismaClient.$transaction(async (tx) => {
                const candidate = await tx.candidate.findUnique({
                    where: { id: candidateId }
                });
                if (!candidate) {
                    throw new HttpError(404, "Candidate not found");
                }

                const application = await tx.application.create({
                    data: {
                        candidateId,
                        examId,
                        category,
                        status: "SUBMITTED"
                    }
                });

                const event = createEvent({
                    eventType: "ApplicationSubmitted",
                    traceId,
                    occurredAt: application.submittedAt.toISOString(),
                    payload: {
                        applicationId: application.id,
                        candidateId: application.candidateId,
                        examId: application.examId,
                        category: application.category,
                        submittedAt: application.submittedAt.toISOString()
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

                return { application, event };
            });

            res.status(201).json({
                success: true,
                applicationId: result.application.id,
                status: result.application.status,
                traceId: result.event.traceId,
                data: result.application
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
                    message: "Duplicate application: candidate has already applied for this exam"
                });
                return;
            }
            next(error);
        }
    });

    router.get("/:id", async (req, res, next) => {
        try {
            const parsedParams = ApplicationIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const application = await prismaClient.application.findUnique({
                where: { id: parsedParams.data.id },
                include: {
                    candidate: true,
                    payments: {
                        orderBy: { createdAt: "desc" }
                    }
                }
            });

            if (!application) {
                res.status(404).json({
                    success: false,
                    message: "Application not found"
                });
                return;
            }

            res.status(200).json({
                success: true,
                data: application
            });
        } catch (error) {
            next(error);
        }
    });

    return router;
}
