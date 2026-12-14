CREATE TABLE "CompanySetupInvite" (
  "tokenHash" TEXT NOT NULL PRIMARY KEY,
  "email" TEXT NOT NULL,
  "issuedById" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "usedAt" TIMESTAMP(3),
  "usedById" TEXT
);
