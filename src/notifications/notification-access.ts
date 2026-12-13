import { Prisma, Notification } from '@prisma/client';
import { projectDocumentMemberSql } from '../project-documents/project-document-access';
import { ACKNOWLEDGEMENT_TYPES, needsAcknowledgement } from './project-alerts';
import { visibleEvidenceSql } from '../evidence/evidence-access';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { visiblePersonalActionFilter, visiblePersonalTrackerFilter } from '../personal-tracking/personal-tracking-access';

// Null marks a target with a dedicated access rule below; shared targets name their Prisma delegate.
const targetModels = {
  Product: null, ProjectDocument: null, ActionItem: null, ApprovalRequest: 'approvalRequest', PersonalActionItem: null, PersonalTracker: null,
  Requirement: 'requirement', Feedback: 'feedback', Release: 'release', Initiative: 'initiative',
  Decision: 'decision', Risk: 'risk', Dependency: 'dependency', Stakeholder: 'stakeholder',
  Issue: 'issue', ChangeRequest: 'changeRequest', ProcessAnalysis: 'processAnalysis', TestCase: 'testCase',
  BenefitMeasure: 'benefitMeasure', EvidenceItem: null, UatCycle: 'uatCycle', Conversation: 'conversation',
  Deployment: null, TestExecution: null,
} as const;
export const NOTIFICATION_TARGET_TYPES = Object.keys(targetModels) as readonly (keyof typeof targetModels)[];
const sharedTargets = NOTIFICATION_TARGET_TYPES.filter(type => targetModels[type] !== null);
export type NotificationTarget = { entityType: typeof NOTIFICATION_TARGET_TYPES[number]; entityId: string; productId: string; trackerId?: string };
type Db = Prisma.TransactionClient;

/** Correlated EXISTS keeps pagination/counts in the database without enumerating every task ID. */
export function visibleNotificationSql(organisationId: string, userId: string) {
  // Identifiers come only from the fixed server-side allowlist above, never request input.
  const shared = sharedTargets.map(type => Prisma.sql`(n."entityType" = ${type} AND EXISTS (
    SELECT 1 FROM ${Prisma.raw(`"${type}"`)} r JOIN "Product" p ON p.id = r."productId"
    WHERE r.id = n."entityId" AND r."organisationId" = ${organisationId}
      AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
  ))`);
  return Prisma.sql`n."organisationId" = ${organisationId} AND n."userId" = ${userId} AND (
    NOT EXISTS (SELECT 1 FROM "Membership" staff WHERE staff."organisationId" = ${organisationId}
      AND staff."userId" = ${userId} AND staff."businessRole" = 'STAFF')
    OR (n."entityType" IS NULL AND n.type = 'COMPANY_JOIN_APPROVED')
    OR (n."entityType" = 'ActionItem' AND EXISTS (
      SELECT 1 FROM "ActionItem" a WHERE a.id = n."entityId" AND a."organisationId" = ${organisationId}
        AND a."assigneeId" = ${userId} AND a.visibility = 'SHARED'
    ))
    OR (n."entityType" = 'Conversation' AND EXISTS (
      SELECT 1 FROM "Conversation" c JOIN "ActionItem" a ON a."productId" = c."productId"
      WHERE c.id = n."entityId" AND c."organisationId" = ${organisationId} AND a."organisationId" = ${organisationId}
        AND a."assigneeId" = ${userId} AND a.visibility = 'SHARED'
    ))
  ) AND (
    n."entityType" IS NULL OR n."entityType" NOT IN (${Prisma.join(NOTIFICATION_TARGET_TYPES)})
    OR (n."entityType" = 'Product' AND EXISTS (
      SELECT 1 FROM "Product" p WHERE p.id = n."entityId" AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
    )) OR (n."entityType" = 'ProjectDocument' AND EXISTS (
      SELECT 1 FROM "ProjectDocument" d JOIN "Product" p ON p.id = d."productId"
      JOIN "Membership" m ON m."organisationId" = p."organisationId" AND m."userId" = ${userId}
      WHERE d.id = n."entityId" AND d."rootId" IS NULL AND d."organisationId" = ${organisationId}
        AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL AND ${projectDocumentMemberSql}
    )) OR (n."entityType" = 'ActionItem' AND EXISTS (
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
    db.$queryRaw<{ total: number; unread: number; awaitingAcknowledgement: number }[]>(Prisma.sql`SELECT count(*)::integer AS total, count(*) FILTER (WHERE n."readAt" IS NULL)::integer AS unread, count(*) FILTER (WHERE n."acknowledgedAt" IS NULL AND n.type IN (${Prisma.join(ACKNOWLEDGEMENT_TYPES)}))::integer AS "awaitingAcknowledgement" FROM "Notification" n WHERE ${where}`),
  ]);
  return { notifications: notifications.map(item => ({ ...item, requiresAcknowledgement: needsAcknowledgement(item.type) })), awaitingAcknowledgement: counts.awaitingAcknowledgement, pagination: { page, pageSize, total: counts.total }, unreadCount: counts.unread };
}

/** Target metadata is resolved under current record access; stored notification text is never treated as a URL. */
export async function resolveNotificationTarget(db: Db, organisationId: string, userId: string, entityType: string | null, entityId: string | null): Promise<NotificationTarget | null> {
  if (!entityType || !entityId || !(NOTIFICATION_TARGET_TYPES as readonly string[]).includes(entityType)) return null;
  const product = { organisationId, archivedAt: null };
  let row: { productId: string; trackerId?: string } | null = null;
  if (entityType === 'Product') {
    const found = await db.product.findFirst({ where: { id: entityId, organisationId, archivedAt: null }, select: { id: true } });
    if (found) row = { productId: found.id };
  } else if (entityType === 'ProjectDocument') {
    [row] = await db.$queryRaw<{ productId: string }[]>`
      SELECT d."productId" FROM "ProjectDocument" d JOIN "Product" p ON p.id = d."productId"
      JOIN "Membership" m ON m."organisationId" = p."organisationId" AND m."userId" = ${userId}
      WHERE d.id = ${entityId} AND d."rootId" IS NULL AND d."organisationId" = ${organisationId}
        AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL AND ${projectDocumentMemberSql}
    `;
  } else if (entityType === 'ActionItem') {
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
    const model = targetModels[entityType as keyof typeof targetModels];
    if (model) row = await (db[model] as typeof db.feedback).findFirst({ where: { id: entityId, organisationId, product }, select: { productId: true } });
  }
  return row ? { entityType: entityType as NotificationTarget['entityType'], entityId, ...row } : null;
}
