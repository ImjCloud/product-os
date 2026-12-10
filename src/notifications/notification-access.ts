import { Prisma, Notification } from '@prisma/client';
import { visibleEvidenceSql } from '../evidence/evidence-access';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { visiblePersonalActionFilter, visiblePersonalTrackerFilter } from '../personal-tracking/personal-tracking-access';

export const NOTIFICATION_TARGET_TYPES = ['ActionItem', 'ApprovalRequest', 'PersonalActionItem', 'PersonalTracker', 'Requirement', 'Feedback', 'Release', 'Initiative', 'Decision', 'Risk', 'Dependency', 'Stakeholder', 'Issue', 'ChangeRequest', 'ProcessAnalysis', 'TestCase', 'BenefitMeasure', 'EvidenceItem', 'UatCycle', 'Conversation', 'Deployment', 'TestExecution'] as const;
export type NotificationTarget = { entityType: typeof NOTIFICATION_TARGET_TYPES[number]; entityId: string; productId: string; trackerId?: string };
type Db = Prisma.TransactionClient;

/** Correlated EXISTS keeps pagination/counts in the database without enumerating every task ID. */
export function visibleNotificationSql(organisationId: string, userId: string) {
  const sharedTargets = ['ApprovalRequest', 'Requirement', 'Feedback', 'Release', 'Initiative', 'Decision', 'Risk', 'Dependency', 'Stakeholder', 'Issue', 'ChangeRequest', 'ProcessAnalysis', 'TestCase', 'BenefitMeasure', 'UatCycle', 'Conversation'] as const;
  // Identifiers come only from the fixed server-side allowlist above, never request input.
  const shared = sharedTargets.map(type => Prisma.sql`(n."entityType" = ${type} AND EXISTS (
    SELECT 1 FROM ${Prisma.raw(`"${type}"`)} r JOIN "Product" p ON p.id = r."productId"
    WHERE r.id = n."entityId" AND r."organisationId" = ${organisationId}
      AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
  ))`);
  return Prisma.sql`n."organisationId" = ${organisationId} AND n."userId" = ${userId} AND (
    n."entityType" IS NULL OR n."entityType" NOT IN (${Prisma.join(NOTIFICATION_TARGET_TYPES)})
    OR (n."entityType" = 'ActionItem' AND EXISTS (
      SELECT 1 FROM "ActionItem" a JOIN "Product" p ON p.id = a."productId"
      WHERE a.id = n."entityId" AND a."organisationId" = ${organisationId}
        AND (a.visibility = 'SHARED' OR a."createdById" = ${userId})
        AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
    ))
    OR (n."entityType" = 'PersonalTracker' AND EXISTS (
      SELECT 1 FROM "PersonalTracker" t JOIN "Product" p ON p.id = t."productId"
      WHERE t.id = n."entityId" AND t."organisationId" = ${organisationId}
        AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
        AND (t."ownerId" = ${userId} OR EXISTS (SELECT 1 FROM "PersonalTrackerShare" s WHERE s."trackerId" = t.id AND s."organisationId" = ${organisationId} AND s."userId" = ${userId}))
    ))
    OR (n."entityType" = 'PersonalActionItem' AND EXISTS (
      SELECT 1 FROM "PersonalActionItem" a JOIN "PersonalTracker" t ON t.id = a."trackerId" JOIN "Product" p ON p.id = t."productId"
      WHERE a.id = n."entityId" AND a."organisationId" = ${organisationId} AND t."organisationId" = ${organisationId}
        AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
        AND (t."ownerId" = ${userId}
          OR EXISTS (SELECT 1 FROM "PersonalTrackerShare" s WHERE s."trackerId" = t.id AND s."organisationId" = ${organisationId} AND s."userId" = ${userId})
          OR EXISTS (SELECT 1 FROM "PersonalActionShare" s WHERE s."actionItemId" = a.id AND s."organisationId" = ${organisationId} AND s."userId" = ${userId}))
    )) OR (n."entityType" = 'TestExecution' AND EXISTS (
      SELECT 1 FROM "TestExecution" r JOIN "TestCase" t ON t.id = r."testCaseId" JOIN "Product" p ON p.id = r."productId"
      WHERE r.id = n."entityId" AND r."organisationId" = ${organisationId} AND t."organisationId" = ${organisationId}
        AND t."productId" = r."productId" AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
    )) OR (n."entityType" = 'Deployment' AND EXISTS (
      SELECT 1 FROM "Deployment" r JOIN "Release" rel ON rel.id = r."releaseId" JOIN "Product" p ON p.id = r."productId"
      WHERE r.id = n."entityId" AND r."organisationId" = ${organisationId} AND rel."organisationId" = ${organisationId}
        AND rel."productId" = r."productId" AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
    )) OR (n."entityType" = 'EvidenceItem' AND EXISTS (SELECT 1 FROM "EvidenceItem" e WHERE e.id = n."entityId" AND ${visibleEvidenceSql(organisationId, userId)})) OR ${Prisma.join(shared, ' OR ')}
  )`;
}

export async function notificationPage(db: Db, organisationId: string, userId: string, page = 1, pageSize = 25, unreadOnly = false) {
  const where = Prisma.sql`${visibleNotificationSql(organisationId, userId)} ${unreadOnly ? Prisma.sql`AND n."readAt" IS NULL` : Prisma.empty}`;
  const [notifications, [counts]] = await Promise.all([
    db.$queryRaw<Notification[]>(Prisma.sql`SELECT n.* FROM "Notification" n WHERE ${where} ORDER BY n."createdAt" DESC, n.id DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`),
    db.$queryRaw<{ total: number; unread: number }[]>(Prisma.sql`SELECT count(*)::integer AS total, count(*) FILTER (WHERE n."readAt" IS NULL)::integer AS unread FROM "Notification" n WHERE ${where}`),
  ]);
  return { notifications, pagination: { page, pageSize, total: counts.total }, unreadCount: counts.unread };
}

/** Target metadata is resolved under current record access; stored notification text is never treated as a URL. */
export async function resolveNotificationTarget(db: Db, organisationId: string, userId: string, entityType: string | null, entityId: string | null): Promise<NotificationTarget | null> {
  if (!entityType || !entityId || !(NOTIFICATION_TARGET_TYPES as readonly string[]).includes(entityType)) return null;
  const product = { organisationId, archivedAt: null };
  let row: { productId: string; trackerId?: string } | null = null;
  if (entityType === 'ActionItem') {
    row = await db.actionItem.findFirst({ where: { id: entityId, organisationId, ...visibleActionItemFilter(userId), product }, select: { productId: true } });
  } else if (entityType === 'PersonalTracker') {
    row = await db.personalTracker.findFirst({ where: { id: entityId, ...visiblePersonalTrackerFilter(organisationId, userId), product }, select: { productId: true } });
  } else if (entityType === 'PersonalActionItem') {
    const action = await db.personalActionItem.findFirst({ where: { id: entityId, ...visiblePersonalActionFilter(organisationId, userId), tracker: { organisationId, product } }, select: { trackerId: true, tracker: { select: { productId: true } } } });
    if (action) row = { productId: action.tracker.productId, trackerId: action.trackerId };
  } else if (entityType === 'TestExecution') {
    const execution = await db.testExecution.findFirst({ where: { id: entityId, organisationId, product }, select: { productId: true, testCase: { select: { id: true, productId: true, organisationId: true } } } });
    return execution && execution.testCase.productId === execution.productId && execution.testCase.organisationId === organisationId
      ? { entityType: 'TestCase', entityId: execution.testCase.id, productId: execution.productId } : null;
  } else if (entityType === 'Deployment') {
    const deployment = await db.deployment.findFirst({ where: { id: entityId, organisationId, product }, select: { productId: true, release: { select: { productId: true, organisationId: true } } } });
    if (deployment && deployment.release.productId === deployment.productId && deployment.release.organisationId === organisationId) row = { productId: deployment.productId };
  } else if (entityType === 'EvidenceItem') {
    [row] = await db.$queryRaw<{ productId: string }[]>(Prisma.sql`SELECT e."productId" FROM "EvidenceItem" e WHERE e.id = ${entityId} AND ${visibleEvidenceSql(organisationId, userId)}`);
  } else {
    const models = { ApprovalRequest: db.approvalRequest, Requirement: db.requirement, Feedback: db.feedback, Release: db.release, Initiative: db.initiative, Decision: db.decision, Risk: db.risk, Dependency: db.dependency, Stakeholder: db.stakeholder, Issue: db.issue, ChangeRequest: db.changeRequest, ProcessAnalysis: db.processAnalysis, TestCase: db.testCase, BenefitMeasure: db.benefitMeasure, UatCycle: db.uatCycle, Conversation: db.conversation };
    const model = models[entityType as keyof typeof models];
    row = await (model as typeof db.feedback).findFirst({ where: { id: entityId, organisationId, product }, select: { productId: true } });
  }
  return row ? { entityType: entityType as NotificationTarget['entityType'], entityId, ...row } : null;
}
