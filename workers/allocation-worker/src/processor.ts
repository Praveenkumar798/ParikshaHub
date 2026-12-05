import { randomUUID } from "node:crypto";
import { createEvent, type EventByType } from "@parikshahub/shared";
import type { Pool, PoolClient } from "pg";

export type PaymentCompletedEvent = EventByType<"PaymentCompleted">;

export interface AllocationOutcome {
    outcome: "ALLOCATED" | "DUPLICATE_SKIPPED";
    examId: string;
    applicationId: string;
    eventId: string;
    traceId: string;
    allocationId?: string;
    centreId?: string;
    centreCode?: string;
    district?: string;
    shiftNumber?: number;
    seatNumber?: number;
    rollNumber?: string;
    outgoingEventId?: string;
}

export interface AllocationPreferences {
    districtPreferences?: string[];
    requiresAccessibility?: boolean;
    allowDistrictFallback?: boolean;
}

export interface DeterministicApplicantInput {
    event: PaymentCompletedEvent;
    appliedAt: string;
    preferences?: AllocationPreferences;
}

interface ExamRow {
    id: string;
    code: string;
    status: "DRAFT" | "SCHEDULED" | "COMPLETED" | "CANCELLED";
}

interface ExamCentreRow {
    id: string;
    code: string;
    district: string;
    accessibilitySupported: boolean;
    capacity: number;
    allocatedCount: number;
}

interface ExamCentreShiftRow {
    id: string;
    centreId: string;
    shiftNumber: number;
    capacity: number;
    allocatedCount: number;
}

export class NoCapacityAvailableError extends Error {
    constructor(examId: string) {
        super(`No seat capacity available for exam "${examId}"`);
        this.name = "NoCapacityAvailableError";
    }
}

export class ExamNotEligibleError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ExamNotEligibleError";
    }
}

export class PermanentAllocationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PermanentAllocationError";
    }
}

export interface AllocationProcessorOptions {
    pool: Pool;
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

export class AllocationProcessor {
    private readonly pool: Pool;
    private readonly consumerGroup: string;
    private readonly schemaIdent: string;
    private readonly beforeTransactionCommit: ((client: PoolClient) => Promise<void>) | undefined;

    constructor(options: AllocationProcessorOptions) {
        this.pool = options.pool;
        this.consumerGroup = options.consumerGroup;
        this.schemaIdent = quoteIdent(options.schemaName ?? "examination");
        this.beforeTransactionCommit = options.beforeTransactionCommit;
    }

    async processPaymentCompleted(
        event: PaymentCompletedEvent,
        preferences: AllocationPreferences = {}
    ): Promise<AllocationOutcome> {
        const { paymentId, applicationId, candidateId, examId } = event.payload;
        const s = this.schemaIdent;

        // Fast pre-check avoids unnecessary locks on duplicate deliveries.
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

        const existingAllocation = await this.pool.query<{ id: string }>(
            `SELECT "id" FROM ${s}."SeatAllocation" WHERE "examId" = $1 AND "applicationId" = $2 LIMIT 1`,
            [examId, applicationId]
        );
        if (existingAllocation.rowCount && existingAllocation.rowCount > 0) {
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
                traceId: event.traceId
            };
        }

        const client = await this.pool.connect();
        try {
            await client.query("BEGIN");

            // Lock the Exam row first to serialize centre selection & capacity updates for this exam cleanly.
            const examRes = await client.query<ExamRow>(
                `SELECT "id", "code", "status"
                 FROM ${s}."Exam"
                 WHERE "id" = $1
                 FOR UPDATE`,
                [examId]
            );
            const exam = examRes.rows[0];
            if (!exam) {
                throw new ExamNotEligibleError(`Examination "${examId}" not found`);
            }
            if (exam.status === "CANCELLED" || exam.status === "COMPLETED") {
                throw new PermanentAllocationError(
                    `Examination "${examId}" is closed for allocation (status=${exam.status})`
                );
            }
            if (exam.status !== "SCHEDULED") {
                throw new ExamNotEligibleError(
                    `Examination "${examId}" is not open for allocation yet (status=${exam.status})`
                );
            }

            // Re-check existing allocation for (examId, applicationId) under the lock.
            const lockedExistingRes = await client.query<{ id: string }>(
                `SELECT "id" FROM ${s}."SeatAllocation"
                 WHERE "examId" = $1 AND "applicationId" = $2
                 LIMIT 1`,
                [examId, applicationId]
            );
            if (lockedExistingRes.rowCount && lockedExistingRes.rowCount > 0) {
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
                    traceId: event.traceId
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

            // Deterministically lock all centres of this exam in code ASC, id ASC order.
            const centresRes = await client.query<ExamCentreRow>(
                `SELECT "id", "code", "district", "accessibilitySupported", "capacity", "allocatedCount"
                 FROM ${s}."ExamCentre"
                 WHERE "examId" = $1
                 ORDER BY "code" ASC, "id" ASC
                 FOR UPDATE`,
                [examId]
            );

            const shiftsRes = await client.query<ExamCentreShiftRow>(
                `SELECT ecs."id", ecs."centreId", ecs."shiftNumber", ecs."capacity", ecs."allocatedCount"
                 FROM ${s}."ExamCentreShift" ecs
                 INNER JOIN ${s}."ExamCentre" ec ON ec."id" = ecs."centreId"
                 WHERE ec."examId" = $1
                 ORDER BY ec."code" ASC, ecs."shiftNumber" ASC
                 FOR UPDATE`,
                [examId]
            );

            const shiftsByCentre = new Map<string, ExamCentreShiftRow[]>();
            for (const sh of shiftsRes.rows) {
                const list = shiftsByCentre.get(sh.centreId) ?? [];
                list.push(sh);
                shiftsByCentre.set(sh.centreId, list);
            }

            const eligibleCentres = centresRes.rows.filter((c) => {
                if (preferences.requiresAccessibility && !c.accessibilitySupported) {
                    return false;
                }
                const centreShifts = shiftsByCentre.get(c.id);
                if (centreShifts && centreShifts.length > 0) {
                    return centreShifts.some((sh) => sh.allocatedCount < sh.capacity);
                }
                return c.allocatedCount < c.capacity;
            });

            let selectedCentre: ExamCentreRow | undefined;
            const districtPrefs = (preferences.districtPreferences ?? []).map((d) => d.trim().toUpperCase());

            // Preserve accessible centres for applicants who require accessibility when non-accessible seats exist.
            const prioritizedCentres =
                preferences.requiresAccessibility === true
                    ? eligibleCentres
                    : [...eligibleCentres].sort((a, b) => {
                          if (a.accessibilitySupported !== b.accessibilitySupported) {
                              return a.accessibilitySupported ? 1 : -1;
                          }
                          return a.code.localeCompare(b.code) || a.id.localeCompare(b.id);
                      });

            for (const prefDistrict of districtPrefs) {
                selectedCentre = prioritizedCentres.find((c) => c.district.trim().toUpperCase() === prefDistrict);
                if (selectedCentre) {
                    break;
                }
            }

            if (!selectedCentre && preferences.allowDistrictFallback !== false) {
                selectedCentre = prioritizedCentres[0];
            }

            if (!selectedCentre) {
                throw new NoCapacityAvailableError(examId);
            }

            const centreShifts = shiftsByCentre.get(selectedCentre.id);
            const selectedShift =
                centreShifts && centreShifts.length > 0
                    ? centreShifts.find((sh) => sh.allocatedCount < sh.capacity)
                    : undefined;
            const shiftNumber = selectedShift ? selectedShift.shiftNumber : 1;

            const seatNumber = selectedCentre.allocatedCount + 1;
            const rollNumber = `${exam.code}-${selectedCentre.code}-${String(seatNumber).padStart(4, "0")}`;
            const allocationId = randomUUID();
            const now = new Date();

            if (selectedShift) {
                const updateShiftRes = await client.query<{ allocatedCount: number }>(
                    `UPDATE ${s}."ExamCentreShift"
                     SET "allocatedCount" = "allocatedCount" + 1
                     WHERE "id" = $1 AND "allocatedCount" < "capacity"
                     RETURNING "allocatedCount"`,
                    [selectedShift.id]
                );
                if (updateShiftRes.rowCount !== 1) {
                    throw new NoCapacityAvailableError(examId);
                }
            }

            const updateCentreRes = await client.query<{ allocatedCount: number }>(
                `UPDATE ${s}."ExamCentre"
                 SET "allocatedCount" = "allocatedCount" + 1,
                     "updatedAt" = NOW()
                 WHERE "id" = $1 AND "allocatedCount" < "capacity"
                 RETURNING "allocatedCount"`,
                [selectedCentre.id]
            );
            if (updateCentreRes.rowCount !== 1) {
                throw new NoCapacityAvailableError(examId);
            }

            await client.query(
                `INSERT INTO ${s}."SeatAllocation"
                    ("id", "examId", "centreId", "applicationId", "candidateId", "paymentId", "shiftNumber", "seatNumber", "rollNumber", "status", "allocatedAt", "createdAt", "updatedAt")
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'ALLOCATED'::${s}."AllocationStatus", $10, $10, $10)`,
                [
                    allocationId,
                    examId,
                    selectedCentre.id,
                    applicationId,
                    candidateId,
                    paymentId,
                    shiftNumber,
                    seatNumber,
                    rollNumber,
                    now
                ]
            );

            const outgoingEvent = createEvent({
                eventType: "AdmitCardGenerationRequested",
                traceId: event.traceId,
                occurredAt: now.toISOString(),
                payload: {
                    requestId: randomUUID(),
                    applicationId,
                    candidateId,
                    examId,
                    centerCode: selectedCentre.code,
                    requestedAt: now.toISOString()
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
                outcome: "ALLOCATED",
                examId,
                applicationId,
                eventId: event.eventId,
                traceId: event.traceId,
                allocationId,
                centreId: selectedCentre.id,
                centreCode: selectedCentre.code,
                district: selectedCentre.district,
                shiftNumber,
                seatNumber,
                rollNumber,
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
