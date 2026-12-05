import { z } from "zod";

export const ExamIdParamSchema = z.object({
    examId: z.uuid("examId must be a valid UUID")
});

export const AnswerKeyVersionParamSchema = z.object({
    examId: z.uuid("examId must be a valid UUID"),
    version: z.coerce.number().int().positive("version must be a positive integer")
});

export const AnswerSheetIdParamSchema = z.object({
    answerSheetId: z.uuid("answerSheetId must be a valid UUID")
});

export const NormalizationRulesInputSchema = z.object({
    version: z.string().trim().min(1).optional(),
    trim: z.boolean().optional(),
    caseMode: z.enum(["UPPER", "LOWER", "EXACT"]).optional(),
    collapseWhitespace: z.boolean().optional(),
    emptyTokens: z.array(z.string()).optional(),
    aliases: z.record(z.string(), z.string()).optional()
});

export const AnswerKeyQuestionInputSchema = z.object({
    shiftNumber: z.number().int().positive("shiftNumber must be a positive integer").optional().default(1),
    questionNumber: z.number().int().positive("questionNumber must be a positive integer"),
    questionCode: z.string().trim().min(1).max(32).optional(),
    correctAnswer: z.string().trim().min(1, "correctAnswer is required"),
    acceptedAnswers: z.array(z.string().trim().min(1)).optional(),
    isDropped: z.boolean().optional().default(false),
    marksCorrect: z.number().positive("marksCorrect must be positive").optional().default(1),
    marksIncorrect: z.number().nonnegative("marksIncorrect must be >= 0").optional().default(0),
    marksUnattempted: z.number().optional().default(0)
});

export const CreateAnswerKeySchema = z
    .object({
        status: z.enum(["DRAFT", "PUBLISHED"]).optional().default("PUBLISHED"),
        isFinal: z.boolean().optional().default(false),
        normalizationVersion: z.string().trim().min(1).optional().default("v1"),
        normalizationRules: NormalizationRulesInputSchema.optional(),
        questions: z.array(AnswerKeyQuestionInputSchema).min(1, "At least one question is required")
    })
    .superRefine((data, ctx) => {
        const seenKeys = new Set<string>();
        for (let i = 0; i < data.questions.length; i += 1) {
            const q = data.questions[i]!;
            const key = `${q.shiftNumber}:${q.questionNumber}`;
            if (seenKeys.has(key)) {
                ctx.addIssue({
                    code: "custom",
                    path: ["questions", i, "questionNumber"],
                    message: `Duplicate questionNumber ${q.questionNumber} in shift ${q.shiftNumber}`
                });
            }
            seenKeys.add(key);
        }
    });

export const UpdateEvaluationConfigSchema = z.object({
    expectedAnswerSheetCount: z.number().int().positive("expectedAnswerSheetCount must be a positive integer"),
    publishAt: z.iso.datetime().nullable().optional()
});
