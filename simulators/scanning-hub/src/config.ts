export interface ScanningHubConfig {
    port: number;
    databaseUrl: string;
    schemaName: string;
    s3Endpoint: string;
    s3Region: string;
    s3AccessKeyId: string;
    s3SecretAccessKey: string;
    s3ScanBucket: string;
    s3ForcePathStyle: boolean;
    defaultOutcome: "SUCCESS" | "FAIL";
    delayMs: number;
}

function parseIntOrDefault(value: string | undefined, fallback: number, min = 0): number {
    if (!value || value.trim() === "") {
        return fallback;
    }
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

function extractSchemaFromUrl(connectionString: string): string {
    try {
        const url = new URL(connectionString);
        const schema = url.searchParams.get("schema")?.trim();
        return schema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) ? schema : "scanning";
    } catch {
        return "scanning";
    }
}

export function getScanningHubConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<ScanningHubConfig> = {}
): ScanningHubConfig {
    const databaseUrl = overrides.databaseUrl ?? env["DATABASE_URL"]?.trim();
    if (!databaseUrl) {
        throw new Error("DATABASE_URL environment variable is not set");
    }

    const s3AccessKeyId = overrides.s3AccessKeyId ?? env["S3_ACCESS_KEY_ID"]?.trim();
    const s3SecretAccessKey = overrides.s3SecretAccessKey ?? env["S3_SECRET_ACCESS_KEY"]?.trim();
    if (!s3AccessKeyId || !s3SecretAccessKey) {
        throw new Error("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY environment variables must be set");
    }

    const outcomeRaw = env["SIMULATOR_DEFAULT_OUTCOME"]?.trim().toUpperCase();
    const defaultOutcome: "SUCCESS" | "FAIL" =
        overrides.defaultOutcome ?? (outcomeRaw === "FAIL" ? "FAIL" : "SUCCESS");

    const forcePathRaw = env["S3_FORCE_PATH_STYLE"]?.trim().toLowerCase();
    const s3ForcePathStyle =
        overrides.s3ForcePathStyle ?? (forcePathRaw !== undefined ? forcePathRaw !== "false" : true);

    return {
        port: overrides.port ?? parseIntOrDefault(env["PORT"], 4102, 1),
        databaseUrl,
        schemaName: overrides.schemaName ?? extractSchemaFromUrl(databaseUrl),
        s3Endpoint: overrides.s3Endpoint ?? (env["S3_ENDPOINT"]?.trim() || "http://127.0.0.1:9000"),
        s3Region: overrides.s3Region ?? (env["S3_REGION"]?.trim() || "us-east-1"),
        s3AccessKeyId,
        s3SecretAccessKey,
        s3ScanBucket: overrides.s3ScanBucket ?? (env["S3_SCAN_BUCKET"]?.trim() || "parikshahub-answer-sheets"),
        s3ForcePathStyle,
        defaultOutcome,
        delayMs: overrides.delayMs ?? parseIntOrDefault(env["SIMULATOR_DELAY_MS"], 50, 0)
    };
}
