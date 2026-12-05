import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { DeleteBucketCommand, DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import "dotenv/config";
import { Pool } from "pg";
import { closeRedisClient, createRedisClient } from "@parikshahub/shared";
import { ensureScanningSchema } from "../../../simulators/scanning-hub/dist/db.js";

export interface TestDbUrls {
    publicUrl: string;
    examinationUrl: string;
    evaluationUrl: string;
    scanningUrl: string;
}

export function getTestDbUrls(): TestDbUrls {
    const baseRaw = process.env["TEST_DATABASE_URL"] ?? process.env["DATABASE_URL"];
    assert.ok(baseRaw, "TEST_DATABASE_URL or DATABASE_URL must be set in .env");

    const buildForSchema = (schema: string): string => {
        const u = new URL(baseRaw);
        u.pathname = "/parikshahub_test";
        u.searchParams.set("schema", schema);
        return u.toString();
    };

    return {
        publicUrl: buildForSchema("public"),
        examinationUrl: buildForSchema("examination"),
        evaluationUrl: buildForSchema("evaluation"),
        scanningUrl: buildForSchema("scanning")
    };
}

export async function ensureTestInfrastructureReady(): Promise<TestDbUrls> {
    const devUrl = process.env["DATABASE_URL"];
    assert.ok(devUrl, "DATABASE_URL must be set in .env");
    const urls = getTestDbUrls();

    const adminPool = new Pool({ connectionString: devUrl });
    try {
        const exists = await adminPool.query<{ exists: number }>(
            "SELECT 1 AS exists FROM pg_database WHERE datname = 'parikshahub_test'"
        );
        if (exists.rowCount === 0) {
            await adminPool.query("CREATE DATABASE parikshahub_test");
        }
    } finally {
        await adminPool.end();
    }

    const schemaSetupPool = new Pool({ connectionString: urls.publicUrl });
    try {
        await schemaSetupPool.query('CREATE SCHEMA IF NOT EXISTS "examination"');
        await schemaSetupPool.query('CREATE SCHEMA IF NOT EXISTS "evaluation"');
        await ensureScanningSchema(schemaSetupPool, "scanning");
    } finally {
        await schemaSetupPool.end();
    }

    const rootDir = process.cwd();
    const runMigrate = (serviceDir: string, dbUrl: string): void => {
        const absDir = path.join(rootDir, serviceDir);
        const prismaEntry = path.join(absDir, "node_modules/prisma/build/index.js");
        execFileSync(process.execPath, [prismaEntry, "migrate", "deploy"], {
            cwd: absDir,
            env: { ...process.env, DATABASE_URL: dbUrl },
            stdio: "pipe"
        });
    };

    runMigrate("services/application-service", urls.publicUrl);
    runMigrate("services/examination-service", urls.examinationUrl);
    runMigrate("services/evaluation-service", urls.evaluationUrl);

    return urls;
}

export async function resetTestDatabase(urls: TestDbUrls): Promise<void> {
    const pool = new Pool({ connectionString: urls.publicUrl });
    try {
        await pool.query(
            'TRUNCATE TABLE "public"."ProcessedEvent", "public"."OutboxEvent", "public"."Payment", "public"."Application", "public"."Candidate" CASCADE'
        );
        await pool.query(
            'TRUNCATE TABLE "examination"."AdmitCard", "examination"."ProcessedEvent", "examination"."OutboxEvent", "examination"."SeatAllocation", "examination"."ExamCentreShift", "examination"."ExamCentre", "examination"."Exam" CASCADE'
        );
        await pool.query(
            'TRUNCATE TABLE "evaluation"."ResultBatch", "evaluation"."ExamEvaluationConfig", "evaluation"."AnswerSheetScore", "evaluation"."AnswerKeyQuestion", "evaluation"."AnswerKeyVersion", "evaluation"."ProcessedEvent", "evaluation"."OutboxEvent" CASCADE'
        );
        await pool.query('TRUNCATE TABLE "scanning"."OutboxEvent", "scanning"."ScanSubmission" CASCADE');
    } finally {
        await pool.end();
    }
}

export async function startEphemeralServer(app: {
    listen(port: number, cb: () => void): Server;
}): Promise<{
    server: Server;
    baseUrl: string;
    close: () => Promise<void>;
}> {
    return new Promise((resolve) => {
        const server = app.listen(0, () => {
            const addr = server.address() as AddressInfo;
            const baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve({
                server,
                baseUrl,
                close: () =>
                    new Promise<void>((res, rej) => {
                        server.close((err) => (err ? rej(err) : res()));
                    })
            });
        });
    });
}

export function getS3CredentialsFromEnv(): {
    endpoint: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle: boolean;
} {
    const accessKeyId = process.env["S3_ACCESS_KEY_ID"] ?? process.env["MINIO_ROOT_USER"];
    const secretAccessKey = process.env["S3_SECRET_ACCESS_KEY"] ?? process.env["MINIO_ROOT_PASSWORD"];
    assert.ok(accessKeyId && secretAccessKey, "S3/MinIO credentials must be configured in environment");

    return {
        endpoint: process.env["S3_ENDPOINT"] || "http://127.0.0.1:9000",
        region: process.env["S3_REGION"] || "us-east-1",
        accessKeyId,
        secretAccessKey,
        forcePathStyle: (process.env["S3_FORCE_PATH_STYLE"] ?? "true").toLowerCase() !== "false"
    };
}

export async function cleanupMinioBucket(bucket: string): Promise<void> {
    const s3 = getS3CredentialsFromEnv();
    const client = new S3Client({
        endpoint: s3.endpoint,
        region: s3.region,
        forcePathStyle: s3.forcePathStyle,
        credentials: {
            accessKeyId: s3.accessKeyId,
            secretAccessKey: s3.secretAccessKey
        }
    });
    try {
        const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
        for (const obj of listed.Contents ?? []) {
            if (obj.Key) {
                await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: obj.Key }));
            }
        }
        await client.send(new DeleteBucketCommand({ Bucket: bucket }));
    } catch {
        // Ignore cleanup errors if bucket wasn't created
    } finally {
        client.destroy();
    }
}

export async function cleanupRedisKeys(keys: string[]): Promise<void> {
    if (keys.length === 0) {
        return;
    }
    const client = createRedisClient();
    try {
        await client.del(...keys);
    } finally {
        await closeRedisClient(client);
    }
}
