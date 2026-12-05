import { Router } from "express";
import type { Prisma, PrismaClient } from "../generated/prisma/client.js";
import {
    computeShiftNormalisation,
    DEFAULT_NORMALIZATION_RULES_V1,
    normalizeAnswer,
    type NormalizationRules
} from "../domain/normalization.js";
import {
    AnswerKeyVersionParamSchema,
    AnswerSheetIdParamSchema,
    CreateAnswerKeySchema,
    ExamIdParamSchema,
    UpdateEvaluationConfigSchema
} from "../validation/schemas.js";

export function createEvaluationsRouter(prismaClient: PrismaClient): Router {
    const router = Router();

    router.post("/exams/:examId/answer-keys", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const parsedBody = CreateAnswerKeySchema.safeParse(req.body);
            if (!parsedBody.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedBody.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const { status, isFinal, normalizationVersion, normalizationRules, questions } = parsedBody.data;

            const mergedRules: NormalizationRules = {
                version: normalizationRules?.version ?? normalizationVersion,
                trim: normalizationRules?.trim ?? DEFAULT_NORMALIZATION_RULES_V1.trim,
                caseMode: normalizationRules?.caseMode ?? DEFAULT_NORMALIZATION_RULES_V1.caseMode,
                collapseWhitespace:
                    normalizationRules?.collapseWhitespace ?? DEFAULT_NORMALIZATION_RULES_V1.collapseWhitespace,
                emptyTokens: normalizationRules?.emptyTokens ?? DEFAULT_NORMALIZATION_RULES_V1.emptyTokens,
                ...(normalizationRules?.aliases !== undefined ? { aliases: normalizationRules.aliases } : {})
            };

            const created = await prismaClient.$transaction(async (tx) => {
                // Serialize version increments per examId so concurrent updates never collide or overwrite.
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${examId}))`;

                const latest = await tx.answerKeyVersion.findFirst({
                    where: { examId },
                    orderBy: { version: "desc" }
                });
                const nextVersion = (latest?.version ?? 0) + 1;

                if (status === "PUBLISHED") {
                    await tx.answerKeyVersion.updateMany({
                        where: { examId, status: "PUBLISHED" },
                        data: { status: "SUPERSEDED", isFinal: false }
                    });
                }

                const normalizedQuestions = questions.map((q) => {
                    const normCorrect = normalizeAnswer(q.correctAnswer, mergedRules);
                    if (!normCorrect) {
                        throw new Error(`Question ${q.questionNumber} correctAnswer normalized to empty`);
                    }
                    const normAccepted = (q.acceptedAnswers ?? [q.correctAnswer])
                        .map((a) => normalizeAnswer(a, mergedRules))
                        .filter((a): a is string => a !== null);

                    return {
                        shiftNumber: q.shiftNumber,
                        questionNumber: q.questionNumber,
                        questionCode: q.questionCode ?? `Q${q.questionNumber}`,
                        correctAnswer: normCorrect,
                        acceptedAnswers: Array.from(new Set([normCorrect, ...normAccepted])) as Prisma.InputJsonValue,
                        isDropped: q.isDropped,
                        marksCorrect: q.marksCorrect,
                        marksIncorrect: q.marksIncorrect,
                        marksUnattempted: q.marksUnattempted
                    };
                });

                return tx.answerKeyVersion.create({
                    data: {
                        examId,
                        version: nextVersion,
                        normalizationVersion,
                        normalizationRules: mergedRules as unknown as Prisma.InputJsonValue,
                        status,
                        isFinal: status === "PUBLISHED" ? isFinal : false,
                        ...(status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
                        questions: {
                            create: normalizedQuestions
                        }
                    },
                    include: {
                        questions: {
                            orderBy: { questionNumber: "asc" }
                        }
                    }
                });
            });

            res.status(201).json({
                success: true,
                data: created
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/exams/:examId/answer-keys", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const versions = await prismaClient.answerKeyVersion.findMany({
                where: { examId: parsedParams.data.examId },
                orderBy: { version: "desc" },
                include: {
                    questions: {
                        orderBy: { questionNumber: "asc" }
                    }
                }
            });

            res.status(200).json({
                success: true,
                data: versions
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/exams/:examId/answer-keys/:version", async (req, res, next) => {
        try {
            const parsedParams = AnswerKeyVersionParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const keyVersion = await prismaClient.answerKeyVersion.findUnique({
                where: {
                    examId_version: {
                        examId: parsedParams.data.examId,
                        version: parsedParams.data.version
                    }
                },
                include: {
                    questions: {
                        orderBy: { questionNumber: "asc" }
                    }
                }
            });

            if (!keyVersion) {
                res.status(404).json({
                    success: false,
                    message: "Answer key version not found"
                });
                return;
            }

            res.status(200).json({
                success: true,
                data: keyVersion
            });
        } catch (error) {
            next(error);
        }
    });

    router.put("/exams/:examId/config", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const parsedBody = UpdateEvaluationConfigSchema.safeParse(req.body);
            if (!parsedBody.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedBody.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const publishAtDate =
                parsedBody.data.publishAt === undefined
                    ? undefined
                    : parsedBody.data.publishAt === null
                      ? null
                      : new Date(parsedBody.data.publishAt);

            const config = await prismaClient.examEvaluationConfig.upsert({
                where: { examId },
                create: {
                    examId,
                    expectedAnswerSheetCount: parsedBody.data.expectedAnswerSheetCount,
                    ...(publishAtDate !== undefined ? { publishAt: publishAtDate } : {})
                },
                update: {
                    expectedAnswerSheetCount: parsedBody.data.expectedAnswerSheetCount,
                    ...(publishAtDate !== undefined ? { publishAt: publishAtDate } : {})
                }
            });

            res.status(200).json({
                success: true,
                data: config
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/exams/:examId/status", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;

            const [activeKey, evalConfig, totalScoredCount, resultBatch] = await Promise.all([
                prismaClient.answerKeyVersion.findFirst({
                    where: { examId, status: "PUBLISHED" },
                    orderBy: { version: "desc" }
                }),
                prismaClient.examEvaluationConfig.findUnique({ where: { examId } }),
                prismaClient.answerSheetScore.count({ where: { examId } }),
                prismaClient.resultBatch.findFirst({
                    where: { examId },
                    orderBy: { publishedAt: "desc" }
                })
            ]);

            const scoredForActiveKey = activeKey
                ? await prismaClient.answerSheetScore.count({
                      where: { examId, answerKeyVersionId: activeKey.id }
                  })
                : 0;

            res.status(200).json({
                success: true,
                data: {
                    examId,
                    activeAnswerKeyVersion: activeKey?.version ?? null,
                    activeKeyIsFinal: activeKey?.isFinal ?? false,
                    expectedAnswerSheetCount: evalConfig?.expectedAnswerSheetCount ?? null,
                    publishAt: evalConfig?.publishAt ?? null,
                    scoredForActiveKey,
                    totalScoredRecords: totalScoredCount,
                    resultPublished: resultBatch !== null,
                    resultBatch
                }
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/exams/:examId/results", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;

            const [resultBatch, scores] = await Promise.all([
                prismaClient.resultBatch.findFirst({
                    where: { examId },
                    orderBy: { publishedAt: "desc" }
                }),
                prismaClient.answerSheetScore.findMany({
                    where: { examId },
                    orderBy: [{ answerKeyVersionNumber: "desc" }, { rawScore: "desc" }, { rollNumber: "asc" }]
                })
            ]);

            res.status(200).json({
                success: true,
                data: {
                    examId,
                    resultPublished: resultBatch !== null,
                    resultBatch,
                    scores
                }
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/sheets/:answerSheetId", async (req, res, next) => {
        try {
            const parsedParams = AnswerSheetIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const scores = await prismaClient.answerSheetScore.findMany({
                where: { answerSheetId: parsedParams.data.answerSheetId },
                orderBy: { answerKeyVersionNumber: "desc" }
            });

            if (scores.length === 0) {
                res.status(404).json({
                    success: false,
                    message: "No evaluation score found for this answer sheet"
                });
                return;
            }

            res.status(200).json({
                success: true,
                data: scores
            });
        } catch (error) {
            next(error);
        }
    });

    router.post("/exams/:examId/normalise", async (req, res, next) => {
        try {
            const parsedParams = ExamIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const { examId } = parsedParams.data;
            const requestedVersion =
                typeof req.body?.version === "number" && Number.isInteger(req.body.version)
                    ? req.body.version
                    : undefined;

            const keyVersion = requestedVersion
                ? await prismaClient.answerKeyVersion.findUnique({
                      where: { examId_version: { examId, version: requestedVersion } }
                  })
                : await prismaClient.answerKeyVersion.findFirst({
                      where: { examId, status: "PUBLISHED" },
                      orderBy: { version: "desc" }
                  });

            if (!keyVersion) {
                res.status(404).json({ success: false, message: "Answer key version not found" });
                return;
            }

            const scores = await prismaClient.answerSheetScore.findMany({
                where: { examId, answerKeyVersionId: keyVersion.id }
            });

            const normalised = computeShiftNormalisation(
                scores.map((s) => ({
                    id: s.id,
                    shiftNumber: s.shiftNumber,
                    netScore: s.netScore
                }))
            );

            await prismaClient.$transaction(async (tx) => {
                for (const entry of normalised) {
                    await tx.answerSheetScore.update({
                        where: { id: entry.id },
                        data: { normalisedScore: entry.normalisedScore }
                    });
                }
            });

            res.status(200).json({
                success: true,
                answerKeyVersion: keyVersion.version,
                count: normalised.length,
                data: normalised
            });
        } catch (error) {
            next(error);
        }
    });

    router.get("/sheets/:answerSheetId/diff", async (req, res, next) => {
        try {
            const parsedParams = AnswerSheetIdParamSchema.safeParse(req.params);
            if (!parsedParams.success) {
                res.status(400).json({
                    success: false,
                    message: "Validation failed",
                    errors: parsedParams.error.issues
                });
                return;
            }

            const scores = await prismaClient.answerSheetScore.findMany({
                where: { answerSheetId: parsedParams.data.answerSheetId },
                orderBy: { answerKeyVersionNumber: "asc" }
            });

            if (scores.length === 0) {
                res.status(404).json({ success: false, message: "No scores found for this answer sheet" });
                return;
            }

            const previous = scores.length >= 2 ? scores[scores.length - 2]! : null;
            const latest = scores[scores.length - 1]!;

            type BreakdownItem = {
                questionNumber: number;
                questionCode: string;
                rawExtracted: string | null;
                normalizedAnswer: string | null;
                correctAnswer: string;
                outcome: string;
                marksAwarded: number;
            };

            const changedQuestions: Array<{
                questionNumber: number;
                questionCode: string;
                previousOutcome: string;
                newOutcome: string;
                previousMarks: number;
                newMarks: number;
                reason: string;
            }> = [];

            if (previous && Array.isArray(previous.questionBreakdown) && Array.isArray(latest.questionBreakdown)) {
                const prevMap = new Map<number, BreakdownItem>();
                for (const item of previous.questionBreakdown as unknown as BreakdownItem[]) {
                    prevMap.set(item.questionNumber, item);
                }
                for (const curr of latest.questionBreakdown as unknown as BreakdownItem[]) {
                    const prev = prevMap.get(curr.questionNumber);
                    if (prev && (prev.marksAwarded !== curr.marksAwarded || prev.outcome !== curr.outcome || prev.correctAnswer !== curr.correctAnswer)) {
                        changedQuestions.push({
                            questionNumber: curr.questionNumber,
                            questionCode: curr.questionCode,
                            previousOutcome: prev.outcome,
                            newOutcome: curr.outcome,
                            previousMarks: prev.marksAwarded,
                            newMarks: curr.marksAwarded,
                            reason:
                                curr.outcome === "DROPPED"
                                    ? "DROPPED_QUESTION_AWARDED"
                                    : "ANSWER_KEY_REVISED"
                        });
                    }
                }
            }

            res.status(200).json({
                success: true,
                data: {
                    answerSheetId: latest.answerSheetId,
                    previousVersion: previous?.answerKeyVersionNumber ?? null,
                    latestVersion: latest.answerKeyVersionNumber,
                    previousNetScore: previous?.netScore ?? null,
                    latestNetScore: latest.netScore,
                    netScoreDelta: previous ? Math.round((latest.netScore - previous.netScore) * 10000) / 10000 : 0,
                    previousNormalisedScore: previous?.normalisedScore ?? null,
                    latestNormalisedScore: latest.normalisedScore ?? null,
                    normalisedDelta:
                        previous?.normalisedScore != null && latest.normalisedScore != null
                            ? Math.round((latest.normalisedScore - previous.normalisedScore) * 100) / 100
                            : null,
                    changedQuestions
                }
            });
        } catch (error) {
            next(error);
        }
    });

    return router;
}
