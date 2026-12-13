-- Existing release checks retain their completion status; no verifier is inferred.
ALTER TABLE "ReleaseCheck"
  ADD COLUMN "evidence" TEXT,
  ADD COLUMN "verifiedById" TEXT,
  ADD COLUMN "verifiedByName" TEXT,
  ADD COLUMN "verifiedAt" TIMESTAMP(3);
