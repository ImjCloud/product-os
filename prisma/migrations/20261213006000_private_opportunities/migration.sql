CREATE TABLE "PrivateOpportunity" (
  "id" TEXT PRIMARY KEY,
  "organisationId" TEXT NOT NULL REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "reference" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "client" TEXT NOT NULL DEFAULT '',
  "notes" TEXT NOT NULL DEFAULT '',
  "viewerMemberIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "PrivateOpportunity_owner_reference_key" ON "PrivateOpportunity"("organisationId", "ownerUserId", "reference");
CREATE INDEX "PrivateOpportunity_workspace_updated_idx" ON "PrivateOpportunity"("organisationId", "updatedAt", "id");

CREATE TABLE "PrivateOpportunityFeedback" (
  "id" TEXT PRIMARY KEY,
  "opportunityId" TEXT NOT NULL REFERENCES "PrivateOpportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "reference" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "PrivateOpportunityFeedback_record_reference_key" ON "PrivateOpportunityFeedback"("opportunityId", "reference");
