import { randomUUID } from "node:crypto";
import { createEvent, type EventByType } from "@parikshahub/shared";
import type { Pool, PoolClient } from "pg";
import type { CandidateLookupPort } from "./candidateLookup.js";
import { generateAdmitCardPdf } from "./pdfGenerator.js";
import type { ObjectStoragePort } from "./storage.js";

export type AdmitCardGenerationRequestedEvent = EventByType<"AdmitCardGenerationRequested">;

export interface AdmitCardOutcome {
    outcome: "GENERATED" | "DUPLICATE_SKIPPED";
    examId: string;
    applicationId: string;
    eventId: string;
    traceId: string;
    admitCardId?: string;
    admitCardNumber?: string;
    storageKey?: string;
    outgoingEventId?: string;
}

export class InvalidAllocationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InvalidAllocationError";
    }
}

interface AllocationJoinRow {
    allocationId: string;
    examId: string;
    centreId: string;
    applicationId: string;
    candidateId: string;
    seatNumber: number;
    rollNumber: string;
    allocationStatus: "ALLOCATED" | "CANCELLED";
    examCode: string;
    examTitle: string;
    scheduledDate: Date;
    shiftCount: number;
    examStatus: "DRAFT" | "SCHEDULED" | "COMPLETED" | "CANCELLED";
    centreCode: string;
    centreName: string;
    centreCity: string;
    centreAddress: string | null;
}

export interface AdmitCardProcessorOptions {
    pool: Pool;
    storage: ObjectStoragePort;
    candidateLookup: CandidateLookupPort;
    consumerGroup: string;
    schemaName?: string;
    beforeTransactionCommit?: (client: PoolClient) => Promise<void>;
}

function quoteIdent(ident: string): string {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) {
        throw new Error(`Invalid SQL identifier: ${ident}`);
    }
    return `"${ident}"`;
}

export class AdmitCardProcessor {
    private readonly pool: Pool;
    private readonly storage: ObjectStoragePort;
    private readonly candidateLookup: CandidateLookupPort;
    private readonly consumerGroup: string;
    private readonly schemaIdent: string;
    private readonly beforeTransactionCommit: ((client: PoolClient) => Promise<void>) | undefined;

    constructor(options: AdmitCardProcessorOptions) {
        this.pool = options.pool;
        this.storage = options.storage;
        this.candidateLookup = options.candidateLookup;
        this.consumerGroup = options.consumerGroup;
        this.schemaIdent = quoteIdent(options.schemaName ?? "examination");
        this.beforeTransactionCommit = options.beforeTransactionCommit;
    }

    async processAdmitCardRequested(event: AdmitCardGenerationRequestedEvent): Promise<AdmitCardOutcome> {
        const { applicationId, candidateId, examId, centerCode } = event.payload;
        const s = this.schemaIdent;

        // 1. Fast idempotency check by eventId or (examId, applicationId) before PDF generation/upload.
        const preProcessed = await this.pool.query<{ id: string }>(
            `SELECT "id" FROM ${s}."ProcessedEvent" WHERE "eventId" = $1 LIMIT 1`,
            [event.eventId]
        );
        if (preProcessed.rowCount && preProcessed.rowCount > 0) {
            return {
                outcome: "DUPLICATE_SKIPPED",
                examId,
                applicationId,
                eventId: event.eventId,
                traceId: event.traceId
            };
        }

        const existingCard = await this.pool.query<{ id: string; admitCardNumber: string; storageKey: string }>(
            `SELECT "id", "admitCardNumber", "storageKey"
             FROM ${s}."AdmitCard"
             WHERE "examId" = $1 AND "applicationId" = $2
             LIMIT 1`,
            [examId, applicationId]
        );
        if (existingCard.rowCount && existingCard.rowCount > 0) {
            await this.pool.query(
                `INSERT INTO ${s}."ProcessedEvent" ("id", "eventId", "consumerGroup", "applicationId")
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT ("eventId") DO NOTHING`,
                [randomUUID(), event.eventId, this.consumerGroup, applicationId]
            );
            return {
                outcome: "DUPLICATE_SKIPPED",
                examId,
                applicationId,
                eventId: event.eventId,
                traceId: event.traceId,
                ...(existingCard.rows[0]
                    ? {
                          admitCardId: existingCard.rows[0].id,
                          admitCardNumber: existingCard.rows[0].admitCardNumber,
                          storageKey: existingCard.rows[0].storageKey
                      }
                    : {})
            };
        }

        // 2. Load and validate SeatAllocation + Exam + ExamCentre.
        const allocRes = await this.pool.query<AllocationJoinRow>(
            `SELECT
                sa."id" AS "allocationId",
                sa."examId",
                sa."centreId",
                sa."applicationId",
                sa."candidateId",
                sa."seatNumber",
                sa."rollNumber",
                sa."status" AS "allocationStatus",
                e."code" AS "examCode",
                e."title" AS "examTitle",
                e."scheduledDate",
                e."shiftCount",
                e."status" AS "examStatus",
                ec."code" AS "centreCode",
                ec."name" AS "centreName",
                ec."city" AS "centreCity",
                ec."address" AS "centreAddress"
             FROM ${s}."SeatAllocation" sa
             INNER JOIN ${s}."Exam" e ON e."id" = sa."examId"
             INNER JOIN ${s}."ExamCentre" ec ON ec."id" = sa."centreId"
             WHERE sa."examId" = $1 AND sa."applicationId" = $2
             LIMIT 1`,
            [examId, applicationId]
        );

        const allocation = allocRes.rows[0];
        if (!allocation) {
            throw new InvalidAllocationError(
                `No seat allocation found for examId="${examId}" applicationId="${applicationId}"`
            );
        }
        if (allocation.allocationStatus !== "ALLOCATED") {
            throw new InvalidAllocationError(
                `Seat allocation "${allocation.allocationId}" is not active (status=${allocation.allocationStatus})`
            );
        }
        if (allocation.candidateId !== candidateId) {
            throw new InvalidAllocationError(
                `Allocation candidate mismatch: expected "${allocation.candidateId}", got "${candidateId}"`
            );
        }
        if (allocation.examStatus === "CANCELLED") {
            throw new InvalidAllocationError(`Examination "${examId}" is cancelled`);
        }
        if (centerCode !== undefined && allocation.centreCode !== centerCode) {
            throw new InvalidAllocationError(
                `Allocation centre mismatch: expected "${allocation.centreCode}", event specified "${centerCode}"`
            );
        }

        // 3. Deterministic admit card identifiers & PDF generation.
        const admitCardId = randomUUID();
        const admitCardNumber = `AC-${allocation.rollNumber}`;
        const storageKey = `admit-cards/${allocation.examId}/${allocation.allocationId}.pdf`;
        const issuedAt = new Date();
        const shiftNumber = ((allocation.seatNumber - 1) % Math.max(1, allocation.shiftCount)) + 1;
        const shiftLabel = `Shift ${shiftNumber} of ${Math.max(1, allocation.shiftCount)}`;

        const candidateInfo = await this.candidateLookup.resolveCandidate({
            applicationId: allocation.applicationId,
            candidateId: allocation.candidateId
        });

        const pdf = await generateAdmitCardPdf({
            admitCardNumber,
            candidateName: candidateInfo.fullName,
            applicationId: allocation.applicationId,
            examCode: allocation.examCode,
            examTitle: allocation.examTitle,
            scheduledDate: new Date(allocation.scheduledDate),
            shiftLabel,
            rollNumber: allocation.rollNumber,
            seatNumber: allocation.seatNumber,
            centreCode: allocation.centreCode,
            centreName: allocation.centreName,
            centreCity: allocation.centreCity,
            centreAddress: allocation.centreAddress,
            issuedAt
        });

        // 4. Upload PDF to S3/MinIO at the deterministic storageKey before DB commit.
        // Retrying after a crash overwrites the exact same key rather than creating orphan PDFs.
        await this.storage.putPdfObject({
            key: storageKey,
            body: pdf.buffer,
            metadata: {
                admitcardnumber: admitCardNumber,
                allocationid: allocation.allocationId,
                applicationid: allocation.applicationId,
                traceid: event.traceId
            }
        });

        // 5. Persist AdmitCard + ProcessedEvent + AdmitCardGenerated OutboxEvent atomically.
        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");

            const lockedAllocRes = await client.query<{ status: "ALLOCATED" | "CANCELLED" }>(
                `SELECT "status" FROM ${s}."SeatAllocation" WHERE "id" = $1 FOR UPDATE`,
                [allocation.allocationId]
            );
            const lockedAlloc = lockedAllocRes.rows[0];
            if (!lockedAlloc || lockedAlloc.status !== "ALLOCATED") {
                throw new InvalidAllocationError(
                    `Seat allocation "${allocation.allocationId}" is no longer valid for admit card issuance`
                );
            }

            const existingByAlloc = await client.query<{ id: string; admitCardNumber: string; storageKey: string }>(
                `SELECT "id", "admitCardNumber", "storageKey"
                 FROM ${s}."AdmitCard"
                 WHERE "allocationId" = $1
                 LIMIT 1`,
                [allocation.allocationId]
            );
            if (existingByAlloc.rowCount && existingByAlloc.rowCount > 0) {
                await client.query(
                    `INSERT INTO ${s}."ProcessedEvent" ("id", "eventId", "consumerGroup", "applicationId")
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT ("eventId") DO NOTHING`,
                    [randomUUID(), event.eventId, this.consumerGroup, applicationId]
                );
                await client.query("COMMIT");
                return {
                    outcome: "DUPLICATE_SKIPPED",
                    examId,
                    applicationId,
                    eventId: event.eventId,
                    traceId: event.traceId,
                    ...(existingByAlloc.rows[0]
                        ? {
                              admitCardId: existingByAlloc.rows[0].id,
                              admitCardNumber: existingByAlloc.rows[0].admitCardNumber,
                              storageKey: existingByAlloc.rows[0].storageKey
                          }
                        : {})
                };
            }

            const markerRes = await client.query<{ id: string }>(
                `INSERT INTO ${s}."ProcessedEvent" ("id", "eventId", "consumerGroup", "applicationId")
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT ("eventId") DO NOTHING
                 RETURNING "id"`,
                [randomUUID(), event.eventId, this.consumerGroup, applicationId]
            );
            if (markerRes.rowCount === 0) {
                await client.query("COMMIT");
                return {
                    outcome: "DUPLICATE_SKIPPED",
                    examId,
                    applicationId,
                    eventId: event.eventId,
                    traceId: event.traceId
                };
            }

            await client.query(
                `INSERT INTO ${s}."AdmitCard"
                    ("id", "admitCardNumber", "allocationId", "examId", "applicationId", "candidateId", "centreId", "rollNumber", "storageBucket", "storageKey", "contentType", "fileSizeBytes", "checksumSha256", "status", "traceId", "generatedAt", "createdAt", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'application/pdf', $11, $12, 'GENERATED'::${s}."AdmitCardStatus", $13, $14, $14, $14)`,
                [
                    admitCardId,
                    admitCardNumber,
                    allocation.allocationId,
                    allocation.examId,
                    allocation.applicationId,
                    allocation.candidateId,
                    allocation.centreId,
                    allocation.rollNumber,
                    this.storage.bucket,
                    storageKey,
                    pdf.sizeBytes,
                    pdf.sha256,
                    event.traceId,
                    issuedAt
                ]
            );

            const outgoingEvent = createEvent({
                eventType: "AdmitCardGenerated",
                traceId: event.traceId,
                occurredAt: issuedAt.toISOString(),
                payload: {
                    admitCardId,
                    applicationId: allocation.applicationId,
                    candidateId: allocation.candidateId,
                    examId: allocation.examId,
                    rollNumber: allocation.rollNumber,
                    centerCode: allocation.centreCode,
                    storageKey,
                    generatedAt: issuedAt.toISOString()
                }
            });

            await client.query(
                `INSERT INTO ${s}."OutboxEvent"
                    ("id", "eventId", "eventType", "schemaVersion", "traceId", "payload", "status", "attempts", "nextAttemptAt", "createdAt")
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb, 'PENDING'::${s}."OutboxStatus", 0, NOW(), NOW())`,
                [
                    randomUUID(),
                    outgoingEvent.eventId,
                    outgoingEvent.eventType,
                    outgoingEvent.schemaVersion,
                    outgoingEvent.traceId,
                    JSON.stringify(outgoingEvent.payload)
                ]
            );

            if (this.beforeTransactionCommit) {
                await this.beforeTransactionCommit(client);
            }

            await client.query("COMMIT");

            return {
                outcome: "GENERATED",
                examId: allocation.examId,
                applicationId: allocation.applicationId,
                eventId: event.eventId,
                traceId: event.traceId,
                admitCardId,
                admitCardNumber,
                storageKey,
                outgoingEventId: outgoingEvent.eventId
            };
        } catch (error) {
            await client.query("ROLLBACK");
            throw error;
        } finally {
            client.release();
        }
    }
}
