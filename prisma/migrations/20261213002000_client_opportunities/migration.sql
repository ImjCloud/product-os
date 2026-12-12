CREATE TABLE "ClientOpportunity" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ClientOpportunity_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ClientDirectoryEntry_organisationId_id_key" ON "ClientDirectoryEntry"("organisationId", "id");
CREATE INDEX "ClientOpportunity_organisationId_clientId_createdAt_id_idx" ON "ClientOpportunity"("organisationId", "clientId", "createdAt", "id");
ALTER TABLE "ClientOpportunity" ADD CONSTRAINT "ClientOpportunity_organisationId_clientId_fkey" FOREIGN KEY ("organisationId", "clientId") REFERENCES "ClientDirectoryEntry"("organisationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
