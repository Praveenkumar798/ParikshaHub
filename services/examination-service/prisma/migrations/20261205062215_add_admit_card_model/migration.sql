-- CreateEnum
CREATE TYPE "AdmitCardStatus" AS ENUM ('GENERATED', 'REVOKED');

-- CreateTable
CREATE TABLE "AdmitCard" (
    "id" UUID NOT NULL,
    "admitCardNumber" TEXT NOT NULL,
    "allocationId" UUID NOT NULL,
    "examId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "candidateId" UUID NOT NULL,
    "centreId" UUID NOT NULL,
    "rollNumber" TEXT NOT NULL,
    "storageBucket" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT 'application/pdf',
    "fileSizeBytes" INTEGER NOT NULL,
    "checksumSha256" TEXT NOT NULL,
    "status" "AdmitCardStatus" NOT NULL DEFAULT 'GENERATED',
    "traceId" TEXT NOT NULL,
    "generatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdmitCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_admitCardNumber_key" ON "AdmitCard"("admitCardNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_allocationId_key" ON "AdmitCard"("allocationId");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_storageKey_key" ON "AdmitCard"("storageKey");

-- CreateIndex
CREATE INDEX "AdmitCard_candidateId_idx" ON "AdmitCard"("candidateId");

-- CreateIndex
CREATE INDEX "AdmitCard_traceId_idx" ON "AdmitCard"("traceId");

-- CreateIndex
CREATE UNIQUE INDEX "AdmitCard_examId_applicationId_key" ON "AdmitCard"("examId", "applicationId");

-- AddForeignKey
ALTER TABLE "AdmitCard" ADD CONSTRAINT "AdmitCard_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "SeatAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
