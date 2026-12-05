export interface AdmitCardWorkerConfig {
    databaseUrl: string;
    schemaName: string;
    s3Endpoint: string;
    s3Region: string;
    s3AccessKeyId: string;
    s3SecretAccessKey: string;
    s3Bucket: string;
    s3ForcePathStyle: boolean;
    applicationServiceUrl?: string;
    consumerGroup: string;
    consumerName: string;
    recoveryIdleMs: number;
    pollBlockMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
    if (!value || value.trim() === "") {
        return fallback;
    }
    const parsed = Number.parseInt(value, 10);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function extractSchemaFromUrl(connectionString: string): string {
    try {
        const url = new URL(connectionString);
        const schema = url.searchParams.get("schema")?.trim();
        return schema && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(schema) ? schema : "examination";
    } catch {
        return "examination";
    }
}

export function getAdmitCardWorkerConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<AdmitCardWorkerConfig> = {}
): AdmitCardWorkerConfig {
    const databaseUrl = overrides.databaseUrl ?? env["DATABASE_URL"]?.trim();
    if (!databaseUrl) {
        throw new Error("DATABASE_URL environment variable is not set");
    }

    const s3AccessKeyId = overrides.s3AccessKeyId ?? env["S3_ACCESS_KEY_ID"]?.trim();
    const s3SecretAccessKey = overrides.s3SecretAccessKey ?? env["S3_SECRET_ACCESS_KEY"]?.trim();
    if (!s3AccessKeyId || !s3SecretAccessKey) {
        throw new Error("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY environment variables must be set");
    }

    const applicationServiceUrl =
        overrides.applicationServiceUrl ?? (env["APPLICATION_SERVICE_URL"]?.trim() || undefined);

    const forcePathStyleRaw = env["S3_FORCE_PATH_STYLE"]?.trim().toLowerCase();
    const s3ForcePathStyle =
        overrides.s3ForcePathStyle ?? (forcePathStyleRaw !== undefined ? forcePathStyleRaw !== "false" : true);

    return {
        databaseUrl,
        schemaName: overrides.schemaName ?? extractSchemaFromUrl(databaseUrl),
        s3Endpoint: overrides.s3Endpoint ?? (env["S3_ENDPOINT"]?.trim() || "http://127.0.0.1:9000"),
        s3Region: overrides.s3Region ?? (env["S3_REGION"]?.trim() || "us-east-1"),
        s3AccessKeyId,
        s3SecretAccessKey,
        s3Bucket: overrides.s3Bucket ?? (env["S3_BUCKET"]?.trim() || "parikshahub-admit-cards"),
        s3ForcePathStyle,
        ...(applicationServiceUrl !== undefined ? { applicationServiceUrl } : {}),
        consumerGroup:
            overrides.consumerGroup ?? (env["ADMIT_CARD_CONSUMER_GROUP"]?.trim() || "admit-card-worker-group"),
        consumerName:
            overrides.consumerName ?? (env["ADMIT_CARD_CONSUMER_NAME"]?.trim() || "admit-card-worker-1"),
        recoveryIdleMs:
            overrides.recoveryIdleMs ?? parsePositiveInt(env["ADMIT_CARD_RECOVERY_IDLE_MS"], 30000),
        pollBlockMs: overrides.pollBlockMs ?? parsePositiveInt(env["ADMIT_CARD_POLL_BLOCK_MS"], 2000)
    };
}
