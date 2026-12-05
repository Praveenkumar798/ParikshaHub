import {
    CreateBucketCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client
} from "@aws-sdk/client-s3";
import type { ScanningHubConfig } from "./config.js";

export interface ScanObjectStoragePort {
    readonly bucket: string;
    ensureBucket(): Promise<void>;
    putScanObject(params: {
        key: string;
        body: Buffer;
        contentType: string;
        metadata?: Record<string, string>;
    }): Promise<{ bucket: string; key: string; etag?: string }>;
    headObject(key: string): Promise<boolean>;
    getObjectBuffer(key: string): Promise<Buffer>;
    close(): void;
}

function isNotFoundError(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false;
    }
    const err = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    return (
        err.name === "NotFound" ||
        err.name === "NoSuchBucket" ||
        err.name === "NoSuchKey" ||
        err.$metadata?.httpStatusCode === 404
    );
}

function isBucketExistsError(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false;
    }
    const err = error as { name?: string };
    return err.name === "BucketAlreadyOwnedByYou" || err.name === "BucketAlreadyExists";
}

export class S3ScanStorage implements ScanObjectStoragePort {
    public readonly bucket: string;
    private readonly client: S3Client;

    constructor(
        config: Pick<
            ScanningHubConfig,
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

    async ensureBucket(): Promise<void> {
        try {
            await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
        } catch (error) {
            if (!isNotFoundError(error)) {
                throw error;
            }
            try {
                await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
            } catch (createError) {
                if (!isBucketExistsError(createError)) {
                    throw createError;
                }
            }
        }
    }

    async putScanObject(params: {
        key: string;
        body: Buffer;
        contentType: string;
        metadata?: Record<string, string>;
    }): Promise<{ bucket: string; key: string; etag?: string }> {
        const res = await this.client.send(
            new PutObjectCommand({
                Bucket: this.bucket,
                Key: params.key,
                Body: params.body,
                ContentType: params.contentType,
                ...(params.metadata !== undefined ? { Metadata: params.metadata } : {})
            })
        );

        return {
            bucket: this.bucket,
            key: params.key,
            ...(res.ETag !== undefined ? { etag: res.ETag } : {})
        };
    }

    async headObject(key: string): Promise<boolean> {
        try {
            await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
            return true;
        } catch (error) {
            if (isNotFoundError(error)) {
                return false;
            }
            throw error;
        }
    }

    async getObjectBuffer(key: string): Promise<Buffer> {
        const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
        if (!res.Body) {
            throw new Error(`Empty S3 body for scan key "${key}"`);
        }
        const bytes = await res.Body.transformToByteArray();
        return Buffer.from(bytes);
    }

    close(): void {
        this.client.destroy();
    }
}
