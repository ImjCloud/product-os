ALTER TABLE "Organisation"
ADD COLUMN "isPersonal" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "joinTokenHash" TEXT,
ADD COLUMN "joinTokenExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Organisation_joinTokenHash_key" ON "Organisation"("joinTokenHash");

CREATE TABLE "OrganisationJoinRequest" (
  "organisationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrganisationJoinRequest_pkey" PRIMARY KEY ("organisationId", "userId"),
  CONSTRAINT "OrganisationJoinRequest_organisationId_fkey" FOREIGN KEY ("organisationId") REFERENCES "Organisation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OrganisationJoinRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "OrganisationJoinRequest_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'DECLINED'))
);
CREATE INDEX "OrganisationJoinRequest_userId_idx" ON "OrganisationJoinRequest"("userId");
