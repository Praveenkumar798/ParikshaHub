import {
    CreateBucketCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    PutObjectCommand,
    S3Client
} from "@aws-sdk/client-s3";
import type { AdmitCardWorkerConfig } from "./config.js";

export interface PutPdfObjectParams {
    key: string;
    body: Buffer;
    metadata?: Record<string, string>;
}

export interface StoredObjectResult {
    bucket: string;
    key: string;
    etag?: string;
}

export interface ObjectStoragePort {
    readonly bucket: string;
    ensureBucket(): Promise<void>;
    putPdfObject(params: PutPdfObjectParams): Promise<StoredObjectResult>;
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

function isBucketAlreadyExistsError(error: unknown): boolean {
    if (!error || typeof error !== "object") {
        return false;
    }
    const err = error as { name?: string };
    return err.name === "BucketAlreadyOwnedByYou" || err.name === "BucketAlreadyExists";
}

export class S3ObjectStorage implements ObjectStoragePort {
    public readonly bucket: string;
    private readonly client: S3Client;

    constructor(config: Pick<
        AdmitCardWorkerConfig,
        "s3Endpoint" | "s3Region" | "s3AccessKeyId" | "s3SecretAccessKey" | "s3Bucket" | "s3ForcePathStyle"
    >) {
        this.bucket = config.s3Bucket;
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
                if (!isBucketAlreadyExistsError(createError)) {
                    throw createError;
                }
            }
        }
    }

    async putPdfObject(params: PutPdfObjectParams): Promise<StoredObjectResult> {
        const res = await this.client.send(
            new PutObjectCommand({
                Bucket: this.bucket,
                Key: params.key,
                Body: params.body,
                ContentType: "application/pdf",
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
            throw new Error(`Empty S3 body for key "${key}"`);
        }
        const bytes = await res.Body.transformToByteArray();
        return Buffer.from(bytes);
    }

    close(): void {
        this.client.destroy();
    }
}
