import type { RedisOptions } from "ioredis";

export interface RedisConnectionConfig {
    url?: string;
    host: string;
    port: number;
    password?: string;
    db: number;
    keyPrefix?: string;
    connectTimeoutMs: number;
    maxRetriesPerRequest: number | null;
}

function parseIntegerEnv(value: string | undefined, fallback: number, name: string): number {
    if (value === undefined || value.trim() === "") {
        return fallback;
    }

    const parsed = Number.parseInt(value, 10);
    if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error(`Invalid integer value for ${name}: ${value}`);
    }
    return parsed;
}

export function getRedisConfigFromEnv(
    env: Record<string, string | undefined> = process.env,
    overrides: Partial<RedisConnectionConfig> = {}
): RedisConnectionConfig {
    const url = overrides.url ?? (env["REDIS_URL"]?.trim() || undefined);
    const host = overrides.host ?? (env["REDIS_HOST"]?.trim() || "localhost");
    const port = overrides.port ?? parseIntegerEnv(env["REDIS_PORT"], 6379, "REDIS_PORT");
    const password = overrides.password ?? (env["REDIS_PASSWORD"]?.trim() || undefined);
    const db = overrides.db ?? parseIntegerEnv(env["REDIS_DB"], 0, "REDIS_DB");
    const keyPrefix = overrides.keyPrefix ?? (env["REDIS_KEY_PREFIX"]?.trim() || undefined);
    const connectTimeoutMs =
        overrides.connectTimeoutMs ?? parseIntegerEnv(env["REDIS_CONNECT_TIMEOUT_MS"], 10000, "REDIS_CONNECT_TIMEOUT_MS");
    const maxRetriesPerRequest =
        overrides.maxRetriesPerRequest !== undefined ? overrides.maxRetriesPerRequest : null;

    const config: RedisConnectionConfig = {
        host,
        port,
        db,
        connectTimeoutMs,
        maxRetriesPerRequest
    };

    if (url !== undefined) {
        config.url = url;
    }
    if (password !== undefined) {
        config.password = password;
    }
    if (keyPrefix !== undefined) {
        config.keyPrefix = keyPrefix;
    }

    return config;
}

export function buildIORedisOptions(config: RedisConnectionConfig): RedisOptions {
    const options: RedisOptions = {
        host: config.host,
        port: config.port,
        db: config.db,
        connectTimeout: config.connectTimeoutMs,
        maxRetriesPerRequest: config.maxRetriesPerRequest,
        enableReadyCheck: true,
        retryStrategy(times: number) {
            return Math.min(times * 100, 3000);
        }
    };

    if (config.password !== undefined) {
        options.password = config.password;
    }
    if (config.keyPrefix !== undefined) {
        options.keyPrefix = config.keyPrefix;
    }

    return options;
}
