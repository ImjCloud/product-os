ALTER TABLE "ProjectDocument" ADD COLUMN "rootId" TEXT,
ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "ProjectDocument" ADD CONSTRAINT "ProjectDocument_rootId_fkey"
  FOREIGN KEY ("rootId") REFERENCES "ProjectDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectDocument" ADD CONSTRAINT "ProjectDocument_version_check"
  CHECK (("rootId" IS NULL AND "version" = 1) OR ("rootId" IS NOT NULL AND "version" > 1 AND "rootId" <> "id"));
CREATE UNIQUE INDEX "ProjectDocument_rootId_version_key" ON "ProjectDocument"("rootId", "version");
