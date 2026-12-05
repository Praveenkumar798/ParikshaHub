import { createHash, randomUUID } from "node:crypto";
import { createCorsOriginValidator, createEvent } from "@parikshahub/shared";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { Pool } from "pg";
import { z } from "zod";
import { getScanningHubConfigFromEnv, type ScanningHubConfig } from "./config.js";
import { quoteIdent } from "./db.js";
import { generateSimulatedScanPdf } from "./scanGenerator.js";
import { S3ScanStorage, type ScanObjectStoragePort } from "./storage.js";

const SubmitScanSchema = z.object({
    examId: z.uuid("examId must be a valid UUID"),
    applicationId: z.uuid("applicationId must be a valid UUID"),
    candidateId: z.uuid("candidateId must be a valid UUID"),
    allocationId: z.uuid("allocationId must be a valid UUID"),
    rollNumber: z.string().trim().min(1, "rollNumber is required"),
    idempotencyKey: z.string().trim().min(1, "idempotencyKey is required").max(255),
    scanMetadata: z
        .object({
            scannerId: z.string().trim().min(1).optional(),
            sheetFormat: z.string().trim().min(1).optional(),
            dpi: z.number().int().positive().optional(),
            pageCount: z.number().int().positive().optional(),
            capturedAt: z.iso.datetime().optional()
        })
        .optional()
        .default({}),
    answers: z
        .array(
            z.object({
                questionNumber: z.number().int().positive(),
                questionCode: z.string().trim().min(1).optional(),
                rawAnswer: z.string().nullable()
            })
        )
        .optional()
        .default([]),
    fileBase64: z.string().min(1).optional(),
    contentType: z.enum(["application/pdf", "image/png", "image/jpeg"]).optional().default("application/pdf"),
    simulatedOutcome: z.enum(["SUCCESS", "FAIL"]).optional(),
    delayMs: z.number().int().min(0).max(30000).optional()
});

interface ScanSubmissionRow {
    id: string;
    scanId: string;
    answerSheetId: string;
    examId: string;
    applicationId: string;
    candidateId: string;
    allocationId: string;
    rollNumber: string;
    idempotencyKey: string;
    storageBucket: string;
    storageKey: string;
    contentType: string;
    fileSizeBytes: number;
    checksumSha256: string;
    traceId: string;
    uploadedAt: Date;
}

export interface CreateScanningHubAppOptions {
    config?: Partial<ScanningHubConfig>;
    pool: Pool;
    storage?: ScanObjectStoragePort;
}

function extensionForContentType(contentType: "application/pdf" | "image/png" | "image/jpeg"): string {
    if (contentType === "image/png") {
        return "png";
    }
    if (contentType === "image/jpeg") {
        return "jpg";
    }
    return "pdf";
}

export function createScanningHubApp(options: CreateScanningHubAppOptions): {
    app: Express;
    config: ScanningHubConfig;
    storage: ScanObjectStoragePort;
} {
    const config = getScanningHubConfigFromEnv(process.env, options.config);
    const storage = options.storage ?? new S3ScanStorage(config);
    const s = quoteIdent(config.schemaName);
    const app = express();

    app.use(cors({ origin: createCorsOriginValidator() }));
    app.use(express.json({ limit: "10mb" }));

    app.get("/health", (_req, res) => {
        res.status(200).json({
            success: true,
            service: "scanning-hub-simulator",
            defaultOutcome: config.defaultOutcome,
            delayMs: config.delayMs,
            bucket: storage.bucket,
            timestamp: new Date().toISOString()
        });
    });

    app.post("/api/scans", async (req: Request, res: Response, next: NextFunction) => {
        try {
            const parsed = SubmitScanSchema.safeParse(req.body);
            if (!parsed.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsed.error.issues
                });
                return;
            }

            const data = parsed.data;
            const delayMs = data.delayMs ?? config.delayMs;
            if (delayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, delayMs));
            }

            const headerOutcome = req.header("x-simulate-outcome")?.trim().toUpperCase();
            const parsedHeaderOutcome =
                headerOutcome === "SUCCESS" || headerOutcome === "FAIL" ? headerOutcome : undefined;
            const effectiveOutcome = data.simulatedOutcome ?? parsedHeaderOutcome ?? config.defaultOutcome;

            if (effectiveOutcome === "FAIL") {
                res.status(503).json({
                    success: false,
                    message: "Simulated scanner hardware or upload failure"
                });
                return;
            }

            const traceIdHeader = req.header("x-trace-id")?.trim();
            const traceId = traceIdHeader && traceIdHeader.length > 0 ? traceIdHeader : randomUUID();

            // 1. Check idempotency key before doing storage/DB mutations.
            const existingRes = await options.pool.query<ScanSubmissionRow>(
                `SELECT * FROM ${s}."ScanSubmission" WHERE "idempotencyKey" = $1 LIMIT 1`,
                [data.idempotencyKey]
            );
            const existing = existingRes.rows[0];
            if (existing) {
                const sameTarget =
                    existing.examId === data.examId &&
                    existing.applicationId === data.applicationId &&
                    existing.candidateId === data.candidateId &&
                    existing.allocationId === data.allocationId;
                if (!sameTarget) {
                    res.status(409).json({
                        success: false,
                        message: "Idempotency key has already been used for a different scan submission"
                    });
                    return;
                }
                res.status(200).json({
                    success: true,
                    idempotent: true,
                    scanId: existing.scanId,
                    answerSheetId: existing.answerSheetId,
                    storageKey: existing.storageKey,
                    traceId: existing.traceId,
                    data: existing
                });
                return;
            }

            const scanId = randomUUID();
            const answerSheetId = randomUUID();
            const ext = extensionForContentType(data.contentType);
            // Deterministic storage key per (examId, allocationId) prevents orphan objects across retries.
            const storageKey = `scans/${data.examId}/${data.allocationId}.${ext}`;
            const uploadedAt = new Date();

            let fileBuffer: Buffer;
            let sha256: string;
            if (data.fileBase64) {
                fileBuffer = Buffer.from(data.fileBase64, "base64");
                sha256 = createHash("sha256").update(fileBuffer).digest("hex");
            } else {
                const generated = await generateSimulatedScanPdf({
                    scanId,
                    answerSheetId,
                    examId: data.examId,
                    rollNumber: data.rollNumber,
                    answers: data.answers
                });
                fileBuffer = generated.buffer;
                sha256 = generated.sha256;
            }

            await storage.ensureBucket();
            await storage.putScanObject({
                key: storageKey,
                body: fileBuffer,
                contentType: data.contentType,
                metadata: {
                    scanid: scanId,
                    answersheetid: answerSheetId,
                    rollnumber: data.rollNumber,
                    traceid: traceId
                }
            });

            const client = await options.pool.connect();
            try {
                await client.query("BEGIN");

                const recheckRes = await client.query<ScanSubmissionRow>(
                    `SELECT * FROM ${s}."ScanSubmission" WHERE "idempotencyKey" = $1 LIMIT 1`,
                    [data.idempotencyKey]
                );
                if (recheckRes.rows[0]) {
                    await client.query("COMMIT");
                    res.status(200).json({
                        success: true,
                        idempotent: true,
                        scanId: recheckRes.rows[0].scanId,
                        answerSheetId: recheckRes.rows[0].answerSheetId,
                        storageKey: recheckRes.rows[0].storageKey,
                        traceId: recheckRes.rows[0].traceId,
                        data: recheckRes.rows[0]
                    });
                    return;
                }

                const insertScanRes = await client.query<ScanSubmissionRow>(
                    `INSERT INTO ${s}."ScanSubmission"
                        ("id", "scanId", "answerSheetId", "examId", "applicationId", "candidateId", "allocationId", "rollNumber", "idempotencyKey", "storageBucket", "storageKey", "contentType", "fileSizeBytes", "checksumSha256", "metadata", "traceId", "uploadedAt", "createdAt")
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, $17)
                     RETURNING *`,
                    [
                        randomUUID(),
                        scanId,
                        answerSheetId,
                        data.examId,
                        data.applicationId,
                        data.candidateId,
                        data.allocationId,
                        data.rollNumber,
                        data.idempotencyKey,
                        storage.bucket,
                        storageKey,
                        data.contentType,
                        fileBuffer.length,
                        sha256,
                        JSON.stringify(data.scanMetadata),
                        traceId,
                        uploadedAt
                    ]
                );

                const uploadedEvent = createEvent({
                    eventType: "AnswerSheetUploaded",
                    traceId,
                    occurredAt: uploadedAt.toISOString(),
                    payload: {
                        answerSheetId,
                        examId: data.examId,
                        candidateId: data.candidateId,
                        rollNumber: data.rollNumber,
                        storageKey,
                        uploadedAt: uploadedAt.toISOString()
                    }
                });

                await client.query(
                    `INSERT INTO ${s}."OutboxEvent"
                        ("id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "status", "attempts", "nextAttemptAt", "createdAt")
                     VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING', 0, NOW(), NOW())`,
                    [
                        randomUUID(),
                        uploadedEvent.eventId,
                        uploadedEvent.eventType,
                        uploadedEvent.schemaVersion,
                        uploadedEvent.traceId,
                        JSON.stringify(uploadedEvent.payload)
                    ]
                );

                await client.query("COMMIT");

                const inserted = insertScanRes.rows[0]!;
                res.status(201).json({
                    success: true,
                    idempotent: false,
                    scanId: inserted.scanId,
                    answerSheetId: inserted.answerSheetId,
                    storageKey: inserted.storageKey,
                    traceId: inserted.traceId,
                    outboxEventId: uploadedEvent.eventId,
                    data: inserted
                });
            } catch (dbErr) {
                await client.query("ROLLBACK");
                const pgErr = dbErr as { code?: string };
                if (pgErr?.code === "23505") {
                    const existingAfterRace = await options.pool.query<ScanSubmissionRow>(
                        `SELECT * FROM ${s}."ScanSubmission" WHERE "idempotencyKey" = $1 LIMIT 1`,
                        [data.idempotencyKey]
                    );
                    if (existingAfterRace.rows[0]) {
                        res.status(200).json({
                            success: true,
                            idempotent: true,
                            scanId: existingAfterRace.rows[0].scanId,
                            answerSheetId: existingAfterRace.rows[0].answerSheetId,
                            storageKey: existingAfterRace.rows[0].storageKey,
                            traceId: existingAfterRace.rows[0].traceId,
                            data: existingAfterRace.rows[0]
                        });
                        return;
                    }
                    res.status(409).json({
                        success: false,
                        message: "A scan for this allocation or idempotency key already exists"
                    });
                    return;
                }
                throw dbErr;
            } finally {
                client.release();
            }
        } catch (error) {
            next(error);
        }
    });

    app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (err instanceof SyntaxError && "body" in err) {
            res.status(400).json({ success: false, message: "Invalid JSON request body" });
            return;
        }
        console.error("Unhandled scanning-hub error:", err);
        res.status(500).json({ success: false, message: "Internal scanning hub error" });
    });

    return { app, config, storage };
}
