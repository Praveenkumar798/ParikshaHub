import { createCorsOriginValidator } from "@parikshahub/shared";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { PrismaClient } from "./generated/prisma/client.js";
import { prisma as defaultPrisma, verifyDatabaseConnection } from "./lib/prisma.js";
import { createEvaluationsRouter } from "./routes/evaluations.js";

export interface CreateEvaluationAppOptions {
    prisma?: PrismaClient;
}

export function createEvaluationApp(options: CreateEvaluationAppOptions = {}): Express {
    const prismaClient = options.prisma ?? defaultPrisma;
    const app = express();

    app.use(cors({ origin: createCorsOriginValidator() }));
    app.use(express.json());

    app.get("/health", (_req, res) => {
        res.status(200).json({
            success: true,
            service: "evaluation-service",
            message: "ParikshaHub Evaluation Service is running",
            timestamp: new Date().toISOString()
        });
    });

    app.get("/health/db", async (_req, res) => {
        try {
            await verifyDatabaseConnection(prismaClient);
            res.status(200).json({
                success: true,
                service: "evaluation-service",
                database: "connected",
                message: "PostgreSQL connection is healthy",
                timestamp: new Date().toISOString()
            });
        } catch (error) {
            console.error("Evaluation DB health check failed:", error);
            res.status(503).json({
                success: false,
                service: "evaluation-service",
                database: "disconnected",
                message: "PostgreSQL connection failed",
                timestamp: new Date().toISOString()
            });
        }
    });

    app.use("/api/evaluations", createEvaluationsRouter(prismaClient));

    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof SyntaxError && "body" in err) {
            res.status(400).json({
                success: false,
                message: "Invalid JSON request body"
            });
            return;
        }
        console.error("Unhandled evaluation-service error:", err);
        res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    });

    return app;
}
