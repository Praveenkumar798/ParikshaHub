import { createCorsOriginValidator } from "@parikshahub/shared";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { PrismaClient } from "./generated/prisma/client.js";
import { prisma as defaultPrisma, verifyDatabaseConnection } from "./lib/prisma.js";
import { createApplicationsRouter } from "./routes/applications.js";
import { createCandidatesRouter } from "./routes/candidates.js";
import { createPaymentsRouter } from "./routes/payments.js";

export interface CreateAppOptions {
    prisma?: PrismaClient;
}

export function createApp(options: CreateAppOptions = {}): Express {
    const prismaClient = options.prisma ?? defaultPrisma;
    const app = express();

    app.use(cors({ origin: createCorsOriginValidator() }));
    app.use(express.json());

    app.get("/health", (_req, res) => {
        res.status(200).json({
            success: true,
            service: "application-service",
            message: "ParikshaHub Application Service is running",
            timestamp: new Date().toISOString()
        });
    });

    app.get("/health/db", async (_req, res) => {
        try {
            await verifyDatabaseConnection(prismaClient);
            res.status(200).json({
                success: true,
                service: "application-service",
                database: "connected",
                message: "PostgreSQL connection is healthy",
                timestamp: new Date().toISOString()
            });
        } catch (error) {
            console.error("Database health check failed:", error);
            res.status(503).json({
                success: false,
                service: "application-service",
                database: "disconnected",
                message: "PostgreSQL connection failed",
                timestamp: new Date().toISOString()
            });
        }
    });

    app.use("/api/candidates", createCandidatesRouter(prismaClient));
    app.use("/api/applications", createApplicationsRouter(prismaClient));
    app.use("/api/payments", createPaymentsRouter(prismaClient));

    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof SyntaxError && "body" in err) {
            res.status(400).json({
                success: false,
                message: "Invalid JSON request body"
            });
            return;
        }

        console.error("Unhandled application error:", err);
        res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    });

    return app;
}
