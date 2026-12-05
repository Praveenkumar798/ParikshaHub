import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createEvent } from "@parikshahub/shared";
import { createExaminationApp } from "../../services/examination-service/dist/app.js";
import { createPrismaClient as createExamPrisma } from "../../services/examination-service/dist/lib/prisma.js";
import {
    AllocationProcessor,
    type AllocationPreferences
} from "../../workers/allocation-worker/dist/processor.js";
import { resetTestDatabase, startEphemeralServer, type TestDbUrls } from "./helpers/env.js";

interface SyntheticApplicant {
    applicationId: string;
    candidateId: string;
    paymentId: string;
    appliedAt: string;
    preferences: AllocationPreferences;
}

export async function runScenario2(urls: TestDbUrls): Promise<string> {
    const applicantCount = Number.parseInt(process.env["SCENARIO2_APPLICANTS"] ?? "24", 10);
    const shiftCount = Number.parseInt(process.env["SCENARIO2_SHIFTS"] ?? "2", 10);
    assert.ok(applicantCount >= 6, "SCENARIO2_APPLICANTS must be >= 6");

    const districts = ["PUNE", "MUMBAI", "NAGPUR"] as const;
    const examCode = `SC2-${randomUUID().slice(0, 6).toUpperCase()}`;
    const scheduledDate = new Date("2026-12-28T09:00:00.000Z").toISOString();

    // Generate deterministic applicant dataset once (with preferences, accessibility needs, timestamps)
    const baseTimeMs = Date.parse("2026-12-01T10:00:00.000Z");
    const applicants: SyntheticApplicant[] = Array.from({ length: applicantCount }, (_, idx) => {
        const d0 = districts[idx % 3]!;
        const d1 = districts[(idx + 1) % 3]!;
        const d2 = districts[(idx + 2) % 3]!;
        return {
            applicationId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
            candidateId: `10000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
            paymentId: `20000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
            appliedAt: new Date(baseTimeMs + idx * 1000).toISOString(),
            preferences: {
                districtPreferences: [d0, d1, d2],
                requiresAccessibility: idx % 4 === 0,
                allowDistrictFallback: true
            }
        };
    });

    const executeDeterministicRun = async (shuffledInput: SyntheticApplicant[]) => {
        await resetTestDatabase(urls);
        const examPrisma = createExamPrisma(urls.examinationUrl);
        const workerPool = new Pool({ connectionString: urls.examinationUrl });
        const examServer = await startEphemeralServer(createExaminationApp({ prisma: examPrisma }));

        try {
            // Create Exam via real Examination Service API
            const examRes = await fetch(`${examServer.baseUrl}/api/exams`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                    code: examCode,
                    title: "Scaled-Down 9-Lakh Deterministic Allocation Test",
                    scheduledDate,
                    shiftCount
                })
            });
            assert.equal(examRes.status, 201);
            const examJson = (await examRes.json()) as { examId: string };
            const examId = examJson.examId;

            // Create 6 centres across 3 districts (1 accessible + 1 non-accessible per district)
            const perShiftCap = Math.ceil(applicantCount / (6 * shiftCount)) + 1;
            const centreSpecs = [
                { code: "MUM-A", name: "Mumbai Accessible", city: "Mumbai", district: "MUMBAI", accessible: true },
                { code: "MUM-B", name: "Mumbai Standard", city: "Mumbai", district: "MUMBAI", accessible: false },
                { code: "NAG-A", name: "Nagpur Accessible", city: "Nagpur", district: "NAGPUR", accessible: true },
                { code: "NAG-B", name: "Nagpur Standard", city: "Nagpur", district: "NAGPUR", accessible: false },
                { code: "PUN-A", name: "Pune Accessible", city: "Pune", district: "PUNE", accessible: true },
                { code: "PUN-B", name: "Pune Standard", city: "Pune", district: "PUNE", accessible: false }
            ];

            for (const spec of centreSpecs) {
                const shifts = Array.from({ length: shiftCount }, (_, sIdx) => ({
                    shiftNumber: sIdx + 1,
                    capacity: perShiftCap
                }));
                const cRes = await fetch(`${examServer.baseUrl}/api/exams/${examId}/centres`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                        code: spec.code,
                        name: spec.name,
                        city: spec.city,
                        district: spec.district,
                        accessibilitySupported: spec.accessible,
                        capacity: perShiftCap * shiftCount,
                        shifts
                    })
                });
                assert.equal(cRes.status, 201);
            }

            // Sort deterministically by (appliedAt ASC, applicationId ASC)
            const sorted = [...shuffledInput].sort((a, b) => {
                const tCmp = a.appliedAt.localeCompare(b.appliedAt);
                return tCmp !== 0 ? tCmp : a.applicationId.localeCompare(b.applicationId);
            });

            const processor = new AllocationProcessor({
                pool: workerPool,
                consumerGroup: "s2-deterministic-allocator",
                schemaName: "examination"
            });

            const assignments: Array<{
                applicationId: string;
                centreCode: string;
                district: string;
                shiftNumber: number;
                seatNumber: number;
                rollNumber: string;
            }> = [];

            for (const applicant of sorted) {
                const event = createEvent({
                    eventType: "PaymentCompleted",
                    traceId: `trace-s2-${applicant.applicationId}`,
                    payload: {
                        paymentId: applicant.paymentId,
                        applicationId: applicant.applicationId,
                        candidateId: applicant.candidateId,
                        examId,
                        transactionRef: `PGW-S2-${applicant.applicationId.slice(-6)}`,
                        amountInPaise: 50000,
                        paidAt: applicant.appliedAt
                    }
                });

                const res = await processor.processPaymentCompleted(event, applicant.preferences);
                assert.equal(res.outcome, "ALLOCATED");
                assignments.push({
                    applicationId: applicant.applicationId,
                    centreCode: res.centreCode!,
                    district: res.district!,
                    shiftNumber: res.shiftNumber!,
                    seatNumber: res.seatNumber!,
                    rollNumber: res.rollNumber!
                });
            }

            // Verify invariants in DB:
            // 1) No centre or shift exceeded capacity
            const overfilledCentres = await workerPool.query(
                `SELECT "code" FROM "examination"."ExamCentre" WHERE "examId" = $1 AND "allocatedCount" > "capacity"`,
                [examId]
            );
            assert.equal(overfilledCentres.rowCount, 0);

            const overfilledShifts = await workerPool.query(
                `SELECT ecs."id"
                 FROM "examination"."ExamCentreShift" ecs
                 INNER JOIN "examination"."ExamCentre" ec ON ec."id" = ecs."centreId"
                 WHERE ec."examId" = $1 AND ecs."allocatedCount" > ecs."capacity"`,
                [examId]
            );
            assert.equal(overfilledShifts.rowCount, 0);

            // 2) Every accessibility applicant received an accessible centre
            const badAccessibility = await workerPool.query<{ applicationId: string }>(
                `SELECT sa."applicationId"
                 FROM "examination"."SeatAllocation" sa
                 INNER JOIN "examination"."ExamCentre" ec ON ec."id" = sa."centreId"
                 WHERE sa."examId" = $1 AND ec."accessibilitySupported" = false`,
                [examId]
            );
            const accessibleIds = new Set(
                applicants.filter((a) => a.preferences.requiresAccessibility).map((a) => a.applicationId)
            );
            for (const row of badAccessibility.rows) {
                assert.equal(accessibleIds.has(row.applicationId), false);
            }

            // 3) Each candidate holds exactly 1 seat
            const dupCandidates = await workerPool.query(
                `SELECT "candidateId", COUNT(*)::int AS cnt
                 FROM "examination"."SeatAllocation"
                 WHERE "examId" = $1
                 GROUP BY "candidateId"
                 HAVING COUNT(*) <> 1`,
                [examId]
            );
            assert.equal(dupCandidates.rowCount, 0);

            return assignments;
        } finally {
            await examServer.close();
            await workerPool.end();
            await examPrisma.$disconnect();
        }
    };

    const run1 = await executeDeterministicRun(applicants);
    const reversedOrder = [...applicants].reverse();
    const run2 = await executeDeterministicRun(reversedOrder);

    assert.deepEqual(run1, run2, "Re-running allocation on identical data must produce identical seat assignments");

    return `Scaled-down local run (${applicantCount} applicants, 6 centres, ${shiftCount} shifts; NOT a 9-lakh benchmark): 0 overfilled centre/shifts, 100% accessibility met, deterministic replay 100% identical`;
}
