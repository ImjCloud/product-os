CREATE TABLE "ClientDirectoryEntry" (
    "id" TEXT NOT NULL,
    "organisationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "contactName" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "website" TEXT NOT NULL DEFAULT '',
    "relationshipStartedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ClientDirectoryEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ClientDirectoryEntry_organisationId_nameKey_key" ON "ClientDirectoryEntry"("organisationId", "nameKey");
ALTER TABLE "ClientDirectoryEntry" ADD CONSTRAINT "ClientDirectoryEntry_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
