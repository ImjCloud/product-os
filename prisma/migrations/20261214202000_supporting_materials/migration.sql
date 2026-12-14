CREATE TABLE "SupportingMaterial" (
  "id" TEXT NOT NULL,
  "requirementId" TEXT,
  "actionItemId" TEXT,
  "documentId" TEXT,
  "evidenceId" TEXT,
  "label" TEXT,
  "sourceUrl" TEXT,
  "shareWithAssignee" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupportingMaterial_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupportingMaterial_one_target" CHECK (num_nonnulls("requirementId", "actionItemId") = 1),
  CONSTRAINT "SupportingMaterial_one_source" CHECK (num_nonnulls("documentId", "evidenceId", "sourceUrl") = 1),
  CONSTRAINT "SupportingMaterial_requirementId_fkey" FOREIGN KEY ("requirementId") REFERENCES "Requirement"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupportingMaterial_actionItemId_fkey" FOREIGN KEY ("actionItemId") REFERENCES "ActionItem"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupportingMaterial_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "ProjectDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupportingMaterial_evidenceId_fkey" FOREIGN KEY ("evidenceId") REFERENCES "EvidenceItem"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SupportingMaterial_requirementId_idx" ON "SupportingMaterial"("requirementId");
CREATE INDEX "SupportingMaterial_actionItemId_idx" ON "SupportingMaterial"("actionItemId");
CREATE INDEX "SupportingMaterial_documentId_idx" ON "SupportingMaterial"("documentId");
CREATE INDEX "SupportingMaterial_evidenceId_idx" ON "SupportingMaterial"("evidenceId");
