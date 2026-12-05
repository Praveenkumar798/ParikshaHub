export interface AllocationWorkerConfig {
    databaseUrl: string;
    schemaName: string;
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

export function getAllocationWorkerConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<AllocationWorkerConfig> = {}
): AllocationWorkerConfig {
    const databaseUrl = overrides.databaseUrl ?? env["DATABASE_URL"]?.trim();
    if (!databaseUrl) {
        throw new Error("DATABASE_URL environment variable is not set");
    }

    return {
        databaseUrl,
        schemaName: overrides.schemaName ?? extractSchemaFromUrl(databaseUrl),
        consumerGroup:
            overrides.consumerGroup ?? (env["ALLOCATION_CONSUMER_GROUP"]?.trim() || "allocation-worker-group"),
        consumerName:
            overrides.consumerName ?? (env["ALLOCATION_CONSUMER_NAME"]?.trim() || "allocation-worker-1"),
        recoveryIdleMs:
            overrides.recoveryIdleMs ?? parsePositiveInt(env["ALLOCATION_RECOVERY_IDLE_MS"], 30000),
        pollBlockMs: overrides.pollBlockMs ?? parsePositiveInt(env["ALLOCATION_POLL_BLOCK_MS"], 2000)
    };
}
