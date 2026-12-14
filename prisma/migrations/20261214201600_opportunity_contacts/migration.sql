CREATE TABLE "ClientDirectoryContact" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    CONSTRAINT "ClientDirectoryContact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ClientOpportunityContact" (
    "organisationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "opportunityId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    CONSTRAINT "ClientOpportunityContact_pkey" PRIMARY KEY ("opportunityId", "contactId")
);

ALTER TABLE "Stakeholder" ADD COLUMN "clientContactId" TEXT;

CREATE UNIQUE INDEX "ClientOpportunity_organisationId_clientId_id_key" ON "ClientOpportunity"("organisationId", "clientId", "id");
CREATE UNIQUE INDEX "ClientDirectoryContact_organisationId_clientId_email_key" ON "ClientDirectoryContact"("organisationId", "clientId", "email");
CREATE UNIQUE INDEX "ClientDirectoryContact_organisationId_clientId_id_key" ON "ClientDirectoryContact"("organisationId", "clientId", "id");
CREATE INDEX "ClientOpportunityContact_organisationId_clientId_contactId_idx" ON "ClientOpportunityContact"("organisationId", "clientId", "contactId");
CREATE UNIQUE INDEX "Stakeholder_productId_clientContactId_key" ON "Stakeholder"("productId", "clientContactId");
CREATE INDEX "Stakeholder_clientContactId_idx" ON "Stakeholder"("clientContactId");

ALTER TABLE "ClientDirectoryContact" ADD CONSTRAINT "ClientDirectoryContact_organisationId_clientId_fkey" FOREIGN KEY ("organisationId", "clientId") REFERENCES "ClientDirectoryEntry"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientOpportunityContact" ADD CONSTRAINT "ClientOpportunityContact_scoped_opportunity_fkey" FOREIGN KEY ("organisationId", "clientId", "opportunityId") REFERENCES "ClientOpportunity"("organisationId", "clientId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ClientOpportunityContact" ADD CONSTRAINT "ClientOpportunityContact_organisationId_clientId_contactId_fkey" FOREIGN KEY ("organisationId", "clientId", "contactId") REFERENCES "ClientDirectoryContact"("organisationId", "clientId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Stakeholder" ADD CONSTRAINT "Stakeholder_clientContactId_fkey" FOREIGN KEY ("clientContactId") REFERENCES "ClientDirectoryContact"("id") ON DELETE SET NULL ON UPDATE CASCADE;
