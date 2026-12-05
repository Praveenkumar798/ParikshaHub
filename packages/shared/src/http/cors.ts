const DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173"
] as const;

export function getAllowedCorsOrigins(envValue = process.env["CORS_ALLOWED_ORIGINS"]): string[] {
    if (!envValue || envValue.trim() === "") {
        return [...DEFAULT_ALLOWED_ORIGINS];
    }

    const parsed = envValue
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0 && origin !== "*");

    return parsed.length > 0 ? parsed : [...DEFAULT_ALLOWED_ORIGINS];
}

export type CorsOriginCallback = (err: Error | null, allow?: boolean) => void;

export function createCorsOriginValidator(allowedOrigins = getAllowedCorsOrigins()) {
    const allowedSet = new Set(allowedOrigins);
    return (origin: string | undefined, callback: CorsOriginCallback): void => {
        if (!origin) {
            callback(null, true);
            return;
        }
        callback(null, allowedSet.has(origin));
    };
}
