import { Redis, type RedisOptions } from "ioredis";
import { buildIORedisOptions, getRedisConfigFromEnv, type RedisConnectionConfig } from "./config.js";

export type ClientRedisOptions = Omit<RedisOptions, "replyMapping">;

export function createRedisClient(
    configOverrides: Partial<RedisConnectionConfig> = {},
    extraOptions: ClientRedisOptions = {}
): Redis {
    const config = getRedisConfigFromEnv(process.env, configOverrides);
    const baseOptions = buildIORedisOptions(config) as ClientRedisOptions;
    const mergedOptions: ClientRedisOptions = {
        ...baseOptions,
        ...extraOptions
    };

    if (config.url) {
        return new Redis(config.url, mergedOptions);
    }

    return new Redis(mergedOptions);
}

export async function pingRedis(client: Redis): Promise<string> {
    return client.ping();
}

export async function closeRedisClient(client: Redis, timeoutMs = 5000): Promise<void> {
    if (client.status === "end") {
        return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            client.quit(),
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`Timed out waiting for Redis client to quit after ${timeoutMs}ms`));
                }, timeoutMs);
            })
        ]);
    } catch {
        client.disconnect();
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}
