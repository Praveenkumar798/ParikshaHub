import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { ensureScanningSchema } from "../../simulators/scanning-hub/dist/db.js";

const require = createRequire(import.meta.url);
const { Pool } = require("../../services/application-service/node_modules/pg");
const { CreateBucketCommand, HeadBucketCommand, S3Client } = require(
    "../../workers/admit-card-worker/node_modules/@aws-sdk/client-s3"
);

function buildSchemaUrl(baseUrl, schema) {
    const url = new URL(baseUrl);
    url.searchParams.set("schema", schema);
    return url.toString();
}

async function ensurePostgresSchemasAndMigrations(baseUrl) {
    const pool = new Pool({ connectionString: baseUrl });
    try {
        for (let attempt = 1; attempt <= 20; attempt += 1) {
            try {
                await pool.query("SELECT 1");
                break;
            } catch (error) {
                if (attempt === 20) {
                    throw error;
                }
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        }

        await pool.query('CREATE SCHEMA IF NOT EXISTS "examination"');
        await pool.query('CREATE SCHEMA IF NOT EXISTS "evaluation"');
        await pool.query('CREATE SCHEMA IF NOT EXISTS "scanning"');
        await ensureScanningSchema(pool, "scanning");
    } finally {
        await pool.end();
    }

    const targets = [
        { dir: "services/application-service", schema: "public" },
        { dir: "services/examination-service", schema: "examination" },
        { dir: "services/evaluation-service", schema: "evaluation" }
    ];

    for (const target of targets) {
        const absDir = path.resolve("/app", target.dir);
        const prismaBin = path.join(absDir, "node_modules/prisma/build/index.js");
        const schemaUrl = buildSchemaUrl(baseUrl, target.schema);
        console.log(`[db-init] Running prisma migrate deploy for ${target.dir} (schema=${target.schema})`);
        execFileSync(process.execPath, [prismaBin, "migrate", "deploy", "--config", "prisma7.config.ts"], {
            cwd: absDir,
            env: { ...process.env, DATABASE_URL: schemaUrl },
            stdio: "inherit"
        });
    }
}

async function ensureMinioBuckets() {
    const endpoint = process.env["S3_ENDPOINT"] || "http://minio:9000";
    const region = process.env["S3_REGION"] || "us-east-1";
    const accessKeyId = process.env["S3_ACCESS_KEY_ID"];
    const secretAccessKey = process.env["S3_SECRET_ACCESS_KEY"];
    if (!accessKeyId || !secretAccessKey) {
        throw new Error("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required for db-init");
    }

    const buckets = [
        process.env["S3_BUCKET"] || "parikshahub-admit-cards",
        process.env["S3_SCAN_BUCKET"] || "parikshahub-answer-sheets"
    ];

    const s3 = new S3Client({
        endpoint,
        region,
        forcePathStyle: true,
        credentials: { accessKeyId, secretAccessKey }
    });

    try {
        for (const bucket of buckets) {
            try {
                await s3.send(new HeadBucketCommand({ Bucket: bucket }));
                console.log(`[db-init] MinIO bucket ready: ${bucket}`);
            } catch {
                await s3.send(new CreateBucketCommand({ Bucket: bucket }));
                console.log(`[db-init] Created MinIO bucket: ${bucket}`);
            }
        }
    } finally {
        s3.destroy();
    }
}

const baseUrl = process.env["DATABASE_URL"];
if (!baseUrl) {
    throw new Error("DATABASE_URL is required for db-init");
}

await ensurePostgresSchemasAndMigrations(baseUrl);
await ensureMinioBuckets();
console.log("[db-init] All database schemas, migrations, and MinIO buckets are initialized.");
