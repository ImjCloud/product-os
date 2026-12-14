ALTER TABLE "Release" ADD COLUMN "uatRequired" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "uatCycleId" TEXT;
CREATE INDEX "Release_uatCycleId_idx" ON "Release"("uatCycleId");
ALTER TABLE "Release" ADD CONSTRAINT "Release_uatCycleId_fkey" FOREIGN KEY ("uatCycleId") REFERENCES "UatCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;
