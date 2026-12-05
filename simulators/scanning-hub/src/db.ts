import type { Pool } from "pg";

export function quoteIdent(ident: string): string {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
        throw new Error(`Invalid SQL identifier: ${ident}`);
    }
    return `"${ident}"`;
}

export async function ensureScanningSchema(pool: Pool, schemaName = "scanning"): Promise<void> {
    const s = quoteIdent(schemaName);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS ${s}`);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS ${s}."ScanSubmission" (
            "id" UUID PRIMARY KEY,
            "scanId" UUID NOT NULL UNIQUE,
            "answerSheetId" UUID NOT NULL UNIQUE,
            "examId" UUID NOT NULL,
            "applicationId" UUID NOT NULL,
            "candidateId" UUID NOT NULL,
            "allocationId" UUID NOT NULL,
            "rollNumber" TEXT NOT NULL,
            "idempotencyKey" TEXT NOT NULL UNIQUE,
            "storageBucket" TEXT NOT NULL,
            "storageKey" TEXT NOT NULL UNIQUE,
            "contentType" TEXT NOT NULL,
            "fileSizeBytes" INTEGER NOT NULL,
            "checksumSha256" TEXT NOT NULL,
            "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
            "traceId" TEXT NOT NULL,
            "uploadedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT "ScanSubmission_exam_allocation_unique" UNIQUE ("examId", "allocationId")
        )
    `);

    await pool.query(`
        CREATE TABLE IF NOT EXISTS ${s}."OutboxEvent" (
            "id" UUID PRIMARY KEY,
            "eventId" UUID NOT NULL UNIQUE,
            "eventType" TEXT NOT NULL,
            "schemaVersion" INTEGER NOT NULL,
            "traceId" TEXT NOT NULL,
            "payload" JSONB NOT NULL,
            "status" TEXT NOT NULL DEFAULT 'PENDING',
            "attempts" INTEGER NOT NULL DEFAULT 0,
            "lastError" TEXT,
            "nextAttemptAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            "publishedAt" TIMESTAMPTZ
        )
    `);

    await pool.query(`
        CREATE INDEX IF NOT EXISTS "ScanOutbox_status_idx"
        ON ${s}."OutboxEvent" ("status", "nextAttemptAt", "createdAt")
    `);
}
