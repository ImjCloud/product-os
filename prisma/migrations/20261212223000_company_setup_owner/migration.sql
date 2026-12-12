ALTER TABLE "Membership" ADD COLUMN "companySetupOnly" BOOLEAN NOT NULL DEFAULT false;

-- Only owners created by explicit company onboarding, not legacy or personal workspaces.
UPDATE "Membership" AS member
SET "companySetupOnly" = true
WHERE member.role = 'OWNER'
  AND EXISTS (
    SELECT 1 FROM "AuditLog" AS event
    WHERE event."organisationId" = member."organisationId"
      AND event."actorUserId" = member."userId"
      AND event."entityType" = 'Organisation'
      AND event."entityId" = member."organisationId"
      AND event.action = 'CREATED'
      AND event."after"->'isPersonal' = 'false'::jsonb
  );
