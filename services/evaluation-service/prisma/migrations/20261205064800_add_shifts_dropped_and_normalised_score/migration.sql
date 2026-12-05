-- DropIndex
DROP INDEX "AnswerKeyQuestion_answerKeyVersionId_questionCode_key";

-- DropIndex
DROP INDEX "AnswerKeyQuestion_answerKeyVersionId_questionNumber_key";

-- AlterTable
ALTER TABLE "AnswerKeyQuestion" ADD COLUMN     "isDropped" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "shiftNumber" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "AnswerSheetScore" ADD COLUMN     "normalisedScore" DOUBLE PRECISION,
ADD COLUMN     "shiftNumber" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyQuestion_answerKeyVersionId_shiftNumber_questionNu_key" ON "AnswerKeyQuestion"("answerKeyVersionId", "shiftNumber", "questionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AnswerKeyQuestion_answerKeyVersionId_shiftNumber_questionCo_key" ON "AnswerKeyQuestion"("answerKeyVersionId", "shiftNumber", "questionCode");
