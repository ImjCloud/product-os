import { Prisma } from '@prisma/client';

// Evidence inherits access from the work it documents. All identifiers are server constants.
const EVIDENCE_TARGETS = {
  INITIATIVE: 'Initiative', REQUIREMENT: 'Requirement', DECISION: 'Decision', RISK: 'Risk',
  DEPENDENCY: 'Dependency', STAKEHOLDER: 'Stakeholder', ISSUE: 'Issue', CHANGE_REQUEST: 'ChangeRequest',
  PROCESS_ANALYSIS: 'ProcessAnalysis', TEST_CASE: 'TestCase', TEST_EXECUTION: 'TestExecution',
  RELEASE: 'Release', DEPLOYMENT: 'Deployment', BENEFIT: 'BenefitMeasure',
} as const;

/** The caller aliases EvidenceItem as e; predicates stay correlated instead of collecting accessible IDs. */
export function visibleEvidenceSql(organisationId: string, userId: string) {
  const shared = Object.entries(EVIDENCE_TARGETS).map(([type, model]) => Prisma.sql`(
    e."targetType" = ${type} AND EXISTS (
      SELECT 1 FROM ${Prisma.raw(`"${model}"`)} r
      WHERE r.id = e."targetId" AND r."organisationId" = ${organisationId} AND r."productId" = e."productId"
      ${model === 'TestExecution' ? Prisma.sql`AND EXISTS (SELECT 1 FROM "TestCase" tc WHERE tc.id = r."testCaseId" AND tc."organisationId" = ${organisationId} AND tc."productId" = r."productId")` : Prisma.empty}
      ${model === 'Deployment' ? Prisma.sql`AND EXISTS (SELECT 1 FROM "Release" rel WHERE rel.id = r."releaseId" AND rel."organisationId" = ${organisationId} AND rel."productId" = r."productId")` : Prisma.empty}
    )
  )`);
  return Prisma.sql`e."organisationId" = ${organisationId}
    AND EXISTS (SELECT 1 FROM "Product" p WHERE p.id = e."productId" AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL)
    AND ((e."targetType" = 'ACTION_ITEM' AND EXISTS (
      SELECT 1 FROM "ActionItem" a WHERE a.id = e."targetId" AND a."organisationId" = ${organisationId} AND a."productId" = e."productId"
        AND (a.visibility = 'SHARED' OR a."createdById" = ${userId})
    )) OR ${Prisma.join(shared, ' OR ')})`;
}
