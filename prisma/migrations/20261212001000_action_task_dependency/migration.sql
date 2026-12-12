ALTER TABLE "ActionItem" ADD COLUMN "dependsOnTaskId" TEXT;
CREATE INDEX "ActionItem_dependsOnTaskId_idx" ON "ActionItem"("dependsOnTaskId");
ALTER TABLE "ActionItem" ADD CONSTRAINT "ActionItem_dependsOnTaskId_fkey"
  FOREIGN KEY ("dependsOnTaskId") REFERENCES "ActionItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
