import { Router } from "express";
import type { PrismaClient } from "../generated/prisma/client.js";
import { isPrismaUniqueConstraintError } from "../lib/prisma.js";
import { CreateCandidateSchema } from "../validation/schemas.js";

export function createCandidatesRouter(prismaClient: PrismaClient): Router {
    const router = Router();

    router.post("/", async (req, res, next) => {
        try {
            const parsed = CreateCandidateSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsed.error.issues
                });
                return;
            }

            const candidate = await prismaClient.candidate.create({
                data: {
                    fullName: parsed.data.fullName,
                    email: parsed.data.email,
                    phone: parsed.data.phone
                }
            });

            res.status(201).json({
                success: true,
                data: candidate
            });
        } catch (error) {
            if (isPrismaUniqueConstraintError(error)) {
                res.status(409).json({
                    success: false,
                    message: "A candidate with this email already exists"
                });
                return;
            }
            next(error);
        }
    });

    return router;
}
