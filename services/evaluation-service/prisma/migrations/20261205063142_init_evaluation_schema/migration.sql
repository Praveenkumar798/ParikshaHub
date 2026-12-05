-- CreateEnum
CREATE TYPE "AnswerKeyStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "ResultBatchStatus" AS ENUM ('PUBLISHED');

-- CreateEnum
CREATE TYPE "OutboxStatus" AS ENUM ('PENDING', 'PUBLISHED', 'FAILED');

-- CreateTable
CREATE TABLE "AnswerKeyVersion" (
    "id" UUID NOT NULL,
    "examId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "normalizationVersion" TEXT NOT NULL DEFAULT 'v1',
    "normalizationRules" JSONB NOT NULL,
    "status" "AnswerKeyStatus" NOT NULL DEFAULT 'PUBLISHED',
    "isFinal" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerKeyVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerKeyQuestion" (
    "id" UUID NOT NULL,
    "answerKeyVersionId" UUID NOT NULL,
    "questionNumber" INTEGER NOT NULL,
    "questionCode" TEXT NOT NULL,
    "correctAnswer" TEXT NOT NULL,
    "acceptedAnswers" JSONB,
    "marksCorrect" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "marksIncorrect" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "marksUnattempted" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "AnswerKeyQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AnswerSheetScore" (
    "id" UUID NOT NULL,
    "evaluationJobId" UUID NOT NULL,
    "answerSheetId" UUID NOT NULL,
    "examId" UUID NOT NULL,
    "candidateId" UUID NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "answerKeyVersionId" UUID NOT NULL,
    "answerKeyVersionNumber" INTEGER NOT NULL,
    "normalizationVersion" TEXT NOT NULL,
    "rawScore" DOUBLE PRECISION NOT NULL,
    "netScore" DOUBLE PRECISION NOT NULL,
    "maxScore" DOUBLE PRECISION NOT NULL,
    "correctCount" INTEGER NOT NULL,
    "incorrectCount" INTEGER NOT NULL,
    "unattemptedCount" INTEGER NOT NULL,
    "questionBreakdown" JSONB NOT NULL,
    "traceId" TEXT NOT NULL,
    "scoredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnswerSheetScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExamEvaluationConfig" (
    "id" UUID NOT NULL,
    "examId" UUID NOT NULL,
    "expectedAnswerSheetCount" INTEGER NOT NULL,
    "publishAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExamEvaluationConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResultBatch" (
    "id" UUID NOT NULL,
    "examId" UUID NOT NULL,
    "answerKeyVersionId" UUID NOT NULL,
    "answerKeyVersionNumber" INTEGER NOT NULL,
    "totalCandidates" INTEGER NOT NULL,
    "status" "ResultBatchStatus" NOT NULL DEFAULT 'PUBLISHED',
    "traceId" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResultBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProcessedEvent" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "consumerGroup" TEXT NOT NULL,
    "answerSheetId" UUID NOT NULL,
    "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessedEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "eventType" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "traceId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "OutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AnswerKeyVersion_examId_status_isFinal_idx" ON "AnswerKeyVersion"("examId", "status", "isFinal");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyVersion_examId_version_key" ON "AnswerKeyVersion"("examId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyQuestion_answerKeyVersionId_questionNumber_key" ON "AnswerKeyQuestion"("answerKeyVersionId", "questionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyQuestion_answerKeyVersionId_questionCode_key" ON "AnswerKeyQuestion"("answerKeyVersionId", "questionCode");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheetScore_evaluationJobId_key" ON "AnswerSheetScore"("evaluationJobId");

-- CreateIndex
CREATE INDEX "AnswerSheetScore_examId_answerKeyVersionId_idx" ON "AnswerSheetScore"("examId", "answerKeyVersionId");

-- CreateIndex
CREATE INDEX "AnswerSheetScore_candidateId_idx" ON "AnswerSheetScore"("candidateId");

-- CreateIndex
CREATE INDEX "AnswerSheetScore_traceId_idx" ON "AnswerSheetScore"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheetScore_answerSheetId_answerKeyVersionId_key" ON "AnswerSheetScore"("answerSheetId", "answerKeyVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerSheetScore_examId_candidateId_answerKeyVersionId_key" ON "AnswerSheetScore"("examId", "candidateId", "answerKeyVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "ExamEvaluationConfig_examId_key" ON "ExamEvaluationConfig"("examId");

-- CreateIndex
CREATE INDEX "ResultBatch_examId_idx" ON "ResultBatch"("examId");

-- CreateIndex
CREATE UNIQUE INDEX "ResultBatch_examId_answerKeyVersionId_key" ON "ResultBatch"("examId", "answerKeyVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "ProcessedEvent_eventId_key" ON "ProcessedEvent"("eventId");

-- CreateIndex
CREATE INDEX "ProcessedEvent_answerSheetId_idx" ON "ProcessedEvent"("answerSheetId");

-- CreateIndex
CREATE UNIQUE INDEX "OutboxEvent_eventId_key" ON "OutboxEvent"("eventId");

-- CreateIndex
CREATE INDEX "OutboxEvent_status_nextAttemptAt_createdAt_idx" ON "OutboxEvent"("status", "nextAttemptAt", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_traceId_idx" ON "OutboxEvent"("traceId");

-- AddForeignKey
ALTER TABLE "AnswerKeyQuestion" ADD CONSTRAINT "AnswerKeyQuestion_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AnswerSheetScore" ADD CONSTRAINT "AnswerSheetScore_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultBatch" ADD CONSTRAINT "ResultBatch_answerKeyVersionId_fkey" FOREIGN KEY ("answerKeyVersionId") REFERENCES "AnswerKeyVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
