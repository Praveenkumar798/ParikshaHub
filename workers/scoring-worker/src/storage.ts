import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { ScoringWorkerConfig } from "./config.js";

export class PermanentScoringError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentScoringError";
    }
}

export class ScanNotFoundError extends PermanentScoringError {
    constructor(key: string) {
        super(`Scan file not found in object storage: "${key}"`);
        this.name = "ScanNotFoundError";
    }
}

export interface ScanReaderPort {
    readonly bucket: string;
    getScanBuffer(key: string): Promise<Buffer>;
    close(): void;
}

function isNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false;
    }
    const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    return (
        err.name === "NotFound" ||
        err.name === "NoSuchKey" ||
        err.$metadata?.httpStatusCode === 404
    );
}

export class S3ScanReader implements ScanReaderPort {
    public readonly bucket: string;
    private readonly client: S3Client;

    constructor(
        config: Pick<
            ScoringWorkerConfig,
            "s3Endpoint" | "s3Region" | "s3AccessKeyId" | "s3SecretAccessKey" | "s3ScanBucket" | "s3ForcePathStyle"
        >
    ) {
        this.bucket = config.s3ScanBucket;
        this.client = new S3Client({
            endpoint: config.s3Endpoint,
            region: config.s3Region,
            forcePathStyle: config.s3ForcePathStyle,
            credentials: {
                accessKeyId: config.s3AccessKeyId,
                secretAccessKey: config.s3SecretAccessKey
            }
        });
    }

    async getScanBuffer(key: string): Promise<Buffer> {
        try {
            const res = await this.client.send(
                new GetObjectCommand({
                    Bucket: this.bucket,
                    Key: key
                })
            );
            if (!res.Body) {
                throw new ScanNotFoundError(key);
            }
            const bytes = await res.Body.transformToByteArray();
            return Buffer.from(bytes);
        } catch (error) {
            if (isNotFoundError(error)) {
                throw new ScanNotFoundError(key);
            }
            throw error;
        }
    }

    close(): void {
        this.client.destroy();
    }
}
