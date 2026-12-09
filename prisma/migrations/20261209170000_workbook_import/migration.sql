-- AlterTable
ALTER TABLE "Requirement" ADD COLUMN     "dueAt" TIMESTAMP(3),
ADD COLUMN     "externalRef" TEXT,
ADD COLUMN     "priority" "ActionItemPriority" NOT NULL DEFAULT 'MEDIUM';

-- AlterTable
ALTER TABLE "ActionItem" ADD COLUMN     "externalRef" TEXT,
ADD COLUMN     "followUpAt" TIMESTAMP(3),
ADD COLUMN     "startAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ActionItemComment" ADD COLUMN     "externalRef" TEXT,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'COMMENT',
ADD COLUMN     "occurredAt" TIMESTAMP(3),
ADD COLUMN     "sourceAuthor" TEXT;

-- CreateTable
CREATE TABLE "RequirementComment" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "requirementId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "externalRef" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'COMMENT',
    "sourceAuthor" TEXT,
    "occurredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RequirementComment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkbookImport" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "counts" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkbookImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RequirementComment_organisationId_requirementId_createdAt_idx" ON "RequirementComment"("organisationId", "requirementId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RequirementComment_requirementId_externalRef_key" ON "RequirementComment"("requirementId", "externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "WorkbookImport_scope_fingerprint_key" ON "WorkbookImport"("organisationId", "productId", "createdById", "fingerprint");

-- CreateIndex
CREATE UNIQUE INDEX "Requirement_organisationId_productId_externalRef_key" ON "Requirement"("organisationId", "productId", "externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "ActionItem_organisationId_productId_externalRef_key" ON "ActionItem"("organisationId", "productId", "externalRef");

-- CreateIndex
CREATE UNIQUE INDEX "ActionItemComment_actionItemId_externalRef_key" ON "ActionItemComment"("actionItemId", "externalRef");

-- AddForeignKey
ALTER TABLE "RequirementComment" ADD CONSTRAINT "RequirementComment_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementComment" ADD CONSTRAINT "RequirementComment_requirementId_fkey" FOREIGN KEY ("requirementId") REFERENCES "Requirement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RequirementComment" ADD CONSTRAINT "RequirementComment_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkbookImport" ADD CONSTRAINT "WorkbookImport_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkbookImport" ADD CONSTRAINT "WorkbookImport_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkbookImport" ADD CONSTRAINT "WorkbookImport_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

