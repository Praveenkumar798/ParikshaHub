-- AlterTable
ALTER TABLE "ExamCentre" ADD COLUMN     "accessibilitySupported" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "district" TEXT NOT NULL DEFAULT 'DEFAULT';

-- AlterTable
ALTER TABLE "SeatAllocation" ADD COLUMN     "shiftNumber" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "ExamCentreShift" (
    "id" UUID NOT NULL,
    "centreId" UUID NOT NULL,
    "shiftNumber" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL,
    "allocatedCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ExamCentreShift_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExamCentreShift_centreId_idx" ON "ExamCentreShift"("centreId");

-- CreateIndex
CREATE UNIQUE INDEX "ExamCentreShift_centreId_shiftNumber_key" ON "ExamCentreShift"("centreId", "shiftNumber");

-- CreateIndex
CREATE INDEX "ExamCentre_examId_district_accessibilitySupported_idx" ON "ExamCentre"("examId", "district", "accessibilitySupported");

-- AddForeignKey
ALTER TABLE "ExamCentreShift" ADD CONSTRAINT "ExamCentreShift_centreId_fkey" FOREIGN KEY ("centreId") REFERENCES "ExamCentre"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Per-shift capacity constraints
ALTER TABLE "ExamCentreShift" ADD CONSTRAINT "ExamCentreShift_capacity_positive_check" CHECK ("capacity" > 0);
ALTER TABLE "ExamCentreShift" ADD CONSTRAINT "ExamCentreShift_allocated_bounds_check" CHECK ("allocatedCount" >= 0 AND "allocatedCount" <= "capacity");
