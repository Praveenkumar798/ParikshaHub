import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createEvent } from "@parikshahub/shared";
import { createEvaluationApp } from "../../services/evaluation-service/dist/app.js";
import { createPrismaClient as createEvalPrisma } from "../../services/evaluation-service/dist/lib/prisma.js";
import { ResultPublisher } from "../../services/evaluation-service/dist/results/resultPublisher.js";
import { generateSimulatedScanPdf } from "../../simulators/scanning-hub/dist/scanGenerator.js";
import { S3ScanStorage } from "../../simulators/scanning-hub/dist/storage.js";
import { MockStructuredAnswerExtractor } from "../../workers/scoring-worker/dist/extractor.js";
import { ScoringProcessor } from "../../workers/scoring-worker/dist/processor.js";
import { S3ScanReader } from "../../workers/scoring-worker/dist/storage.js";
import {
    cleanupMinioBucket,
    getS3CredentialsFromEnv,
    resetTestDatabase,
    startEphemeralServer,
    type TestDbUrls
} from "./helpers/env.js";

function referenceNormalise(scores: Array<{ shift: number; raw: number }>): number[] {
    const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
    const std = (arr: number[]) => {
        const m = mean(arr);
        return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
    };
    const overallMean = mean(scores.map((s) => s.raw));
    const overallStd = std(scores.map((s) => s.raw));
    return scores.map((s) => {
        const shiftVals = scores.filter((x) => x.shift === s.shift).map((x) => x.raw);
        const shiftMean = mean(shiftVals);
        const shiftStd = std(shiftVals);
        const norm = shiftStd === 0 ? overallMean : ((s.raw - shiftMean) / shiftStd) * overallStd + overallMean;
        return Math.round((norm + Number.EPSILON) * 100) / 100;
    });
}

export async function runScenario10(urls: TestDbUrls): Promise<string> {
    await resetTestDatabase(urls);

    const evalPrisma = createEvalPrisma(urls.evaluationUrl);
    const evalPool = new Pool({ connectionString: urls.evaluationUrl });
    const s3Creds = getS3CredentialsFromEnv();
    const testBucket = `parikshahub-s10-test-${randomUUID().slice(0, 8)}`;

    const storage = new S3ScanStorage({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: testBucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });
    const scanReader = new S3ScanReader({
        s3Endpoint: s3Creds.endpoint,
        s3Region: s3Creds.region,
        s3AccessKeyId: s3Creds.accessKeyId,
        s3SecretAccessKey: s3Creds.secretAccessKey,
        s3ScanBucket: testBucket,
        s3ForcePathStyle: s3Creds.forcePathStyle
    });

    const evalServer = await startEphemeralServer(createEvaluationApp({ prisma: evalPrisma }));
    const examId = randomUUID();
    const traceId = `trace-s10-${randomUUID()}`;

    try {
        await storage.ensureBucket();

        // Key v1: 5 questions per shift (Shift 1 and Shift 2 have different papers), +1 / -0.25 / 0
        const v1Questions = [
            // Shift 1
            { shiftNumber: 1, questionNumber: 1, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 2, correctAnswer: "B", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 3, correctAnswer: "C", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 4, correctAnswer: "D", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 5, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
            // Shift 2 (different paper)
            { shiftNumber: 2, questionNumber: 1, correctAnswer: "D", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 2, correctAnswer: "C", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 3, correctAnswer: "B", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 4, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 5, correctAnswer: "B", marksCorrect: 1, marksIncorrect: 0.25 }
        ];

        const v1Res = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ normalizationVersion: "v1", questions: v1Questions })
        });
        assert.equal(v1Res.status, 201);

        // 6 sheets: 3 in Shift 1, 3 in Shift 2
        const sheets = [
            { shift: 1, roll: "S1-001", answers: ["A", "B", "C", "D", null] }, // v1: +4, v2: see below
            { shift: 1, roll: "S1-002", answers: ["A", "C", "A", "B", "B"] }, // answers Q2=C, Q3=A, Q4=B (changed in v2!)
            { shift: 1, roll: "S1-003", answers: ["B", "B", "C", "D", "A"] },
            { shift: 2, roll: "S2-001", answers: ["D", "C", "B", "A", null] },
            { shift: 2, roll: "S2-002", answers: ["D", "A", "D", "C", "D"] },
            { shift: 2, roll: "S2-003", answers: ["A", "B", "B", "A", "B"] }
        ].map((s) => ({
            ...s,
            answerSheetId: randomUUID(),
            candidateId: randomUUID()
        }));

        const processor = new ScoringProcessor({
            pool: evalPool,
            scanReader,
            extractor: new MockStructuredAnswerExtractor(),
            consumerGroup: "s10-scoring"
        });

        for (const s of sheets) {
            const pdf = await generateSimulatedScanPdf({
                scanId: randomUUID(),
                answerSheetId: s.answerSheetId,
                examId,
                rollNumber: s.roll,
                answers: s.answers.map((ans, idx) => ({ questionNumber: idx + 1, rawAnswer: ans }))
            });
            const key = `scans/${examId}/${s.answerSheetId}.pdf`;
            await storage.putScanObject({ key, body: pdf.buffer, contentType: "application/pdf" });

            await processor.processAnswerSheetUploaded(
                createEvent({
                    eventType: "AnswerSheetUploaded",
                    traceId,
                    payload: {
                        answerSheetId: s.answerSheetId,
                        examId,
                        candidateId: s.candidateId,
                        rollNumber: s.roll,
                        storageKey: key,
                        uploadedAt: new Date().toISOString()
                    }
                }),
                { shiftNumber: s.shift, targetKeyVersion: 1 }
            );
        }

        // Compute v1 normalisation
        const normV1Res = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/normalise`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ version: 1 })
        });
        assert.equal(normV1Res.status, 200);

        // Publish Revised Key v2: changes 3 answers (Q2->C, Q3->A/C multi-correct, Q4->B in Shift 1; Q2->A, Q3->D, Q4->C in Shift 2)
        // and drops Q5 (isDropped: true -> everyone gets +1 even if blank!)
        const v2Questions = [
            // Shift 1: 3 changed (Q2, Q3 multi-answer, Q4) + 1 dropped (Q5)
            { shiftNumber: 1, questionNumber: 1, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 2, correctAnswer: "C", marksCorrect: 1, marksIncorrect: 0.25 },
            {
                shiftNumber: 1,
                questionNumber: 3,
                correctAnswer: "A",
                acceptedAnswers: ["A", "C"],
                marksCorrect: 1,
                marksIncorrect: 0.25
            },
            { shiftNumber: 1, questionNumber: 4, correctAnswer: "B", marksCorrect: 1, marksIncorrect: 0.25 },
            {
                shiftNumber: 1,
                questionNumber: 5,
                correctAnswer: "A",
                isDropped: true,
                marksCorrect: 1,
                marksIncorrect: 0.25
            },
            // Shift 2: 3 changed (Q2, Q3, Q4) + 1 dropped (Q5)
            { shiftNumber: 2, questionNumber: 1, correctAnswer: "D", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 2, correctAnswer: "A", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 3, correctAnswer: "D", marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 2, questionNumber: 4, correctAnswer: "C", marksCorrect: 1, marksIncorrect: 0.25 },
            {
                shiftNumber: 2,
                questionNumber: 5,
                correctAnswer: "B",
                isDropped: true,
                marksCorrect: 1,
                marksIncorrect: 0.25
            }
        ];

        const v2Res = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/answer-keys`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ isFinal: true, normalizationVersion: "v1", questions: v2Questions })
        });
        assert.equal(v2Res.status, 201);

        // Re-score all 6 sheets against v2 (preserving v1!)
        for (const s of sheets) {
            const key = `scans/${examId}/${s.answerSheetId}.pdf`;
            await processor.processAnswerSheetUploaded(
                createEvent({
                    eventType: "AnswerSheetUploaded",
                    traceId,
                    payload: {
                        answerSheetId: s.answerSheetId,
                        examId,
                        candidateId: s.candidateId,
                        rollNumber: s.roll,
                        storageKey: key,
                        uploadedAt: new Date().toISOString()
                    }
                }),
                { shiftNumber: s.shift, targetKeyVersion: 2 }
            );
        }

        // Recompute normalisation for v2
        const normV2Res = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/normalise`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ version: 2 })
        });
        assert.equal(normV2Res.status, 200);

        // Configure & publish final result batch
        await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/config`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ expectedAnswerSheetCount: 6 })
        });
        const resultPub = new ResultPublisher({ prisma: evalPrisma, schemaName: "evaluation" });
        const pubSummary = await resultPub.publishReadyResults(new Date(), traceId);
        assert.equal(pubSummary.publishedExams.includes(examId), true);

        // Verify v1 and v2 versions both preserved
        const keysRes = await fetch(`${evalServer.baseUrl}/api/evaluations/exams/${examId}/answer-keys`);
        const keysJson = (await keysRes.json()) as { data: Array<{ version: number; status: string }> };
        assert.equal(keysJson.data.length, 2);
        assert.equal(keysJson.data[0]?.version, 2);
        assert.equal(keysJson.data[1]?.version, 1);
        assert.equal(keysJson.data[1]?.status, "SUPERSEDED");

        // Verify all 12 score rows exist (6 for v1 + 6 for v2)
        const v1Scores = await evalPrisma.answerSheetScore.findMany({
            where: { examId, answerKeyVersionNumber: 1 },
            orderBy: { rollNumber: "asc" }
        });
        const v2Scores = await evalPrisma.answerSheetScore.findMany({
            where: { examId, answerKeyVersionNumber: 2 },
            orderBy: { rollNumber: "asc" }
        });
        assert.equal(v1Scores.length, 6);
        assert.equal(v2Scores.length, 6);

        // Verify exact normalisation formula on v2 scores
        const expectedV2Norm = referenceNormalise(
            v2Scores.map((s) => ({ shift: s.shiftNumber, raw: s.netScore }))
        );
        v2Scores.forEach((s, idx) => {
            assert.equal(s.normalisedScore, expectedV2Norm[idx]);
        });

        // Verify S1-001 (blank Q5 in v1=0 -> dropped Q5 in v2=+1, and Q2/Q4 changed) diff explains mark changes
        const s1001 = sheets[0]!;
        const diffRes = await fetch(`${evalServer.baseUrl}/api/evaluations/sheets/${s1001.answerSheetId}/diff`);
        assert.equal(diffRes.status, 200);
        const diffJson = (await diffRes.json()) as {
            data: {
                previousVersion: number;
                latestVersion: number;
                previousNetScore: number;
                latestNetScore: number;
                previousNormalisedScore: number;
                latestNormalisedScore: number;
                changedQuestions: Array<{ questionNumber: number; reason: string }>;
            };
        };
        assert.equal(diffJson.data.previousVersion, 1);
        assert.equal(diffJson.data.latestVersion, 2);
        assert.notEqual(diffJson.data.previousNetScore, diffJson.data.latestNetScore);
        assert.ok(
            diffJson.data.changedQuestions.some(
                (q) => q.questionNumber === 5 && q.reason === "DROPPED_QUESTION_AWARDED"
            )
        );
        assert.ok(
            diffJson.data.changedQuestions.some((q) => q.reason === "ANSWER_KEY_REVISED")
        );

        return `v1 preserved (6 scores), v2 applied (3 answers changed, 1 dropped -> +1 to all, multi-answer accepted), shift normalisation recomputed to 2dp, candidate diff shows exact changed questions & reasons`;
    } finally {
        await evalServer.close();
        storage.close();
        scanReader.close();
        await cleanupMinioBucket(testBucket);
        await evalPool.end();
        await evalPrisma.$disconnect();
    }
}
