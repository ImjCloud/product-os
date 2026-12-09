-- Keep one automatically created release per requirement even if it is renamed or unlinked.
ALTER TABLE "Release" ADD COLUMN "sourceRequirementId" TEXT;
CREATE UNIQUE INDEX "Release_sourceRequirementId_key" ON "Release"("sourceRequirementId");
ALTER TABLE "Release" ADD CONSTRAINT "Release_sourceRequirementId_fkey"
  FOREIGN KEY ("sourceRequirementId") REFERENCES "Requirement"("id") ON DELETE SET NULL ON UPDATE CASCADE;
