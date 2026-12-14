import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const DEFAULT_RELEASE_CHECKS = [
  ['requirements-approved', 'Requirements approved'],
  ['development-complete', 'Development complete'],
  ['qa-passed', 'QA and regression passed'],
  ['uat-signed-off', 'UAT signed off'],
  ['security-reviewed', 'Security review completed'],
  ['documentation-ready', 'Documentation and support ready'],
  ['rollback-ready', 'Rollback plan ready'],
  ['stakeholders-informed', 'Stakeholders informed'],
] as const;

type Scope = { organisationId: string; productId: string; userId: string };
type CompletionTask = { status: string; visibility: string; requirementId: string | null };
export type ReleaseDraftSummary = { id: string; version: string };
const asJson = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;

/** All task/link and release-name mutations acquire this guard before their first write. */
export async function lockProductForMutation(tx: Prisma.TransactionClient, organisationId: string, productId: string) {
  // Write a new MVCC row version without changing the visible timestamp. A lock-only SELECT
  // lets a waiting SERIALIZABLE workbook retain a snapshot from before a READ COMMITTED task
  // update. This write instead makes that stale workbook fail serialization and re-preview.
  const rows = await tx.$queryRaw<{ id: string }[]>`
    UPDATE "Product" SET "updatedAt" = "updatedAt"
    WHERE "id" = ${productId} AND "organisationId" = ${organisationId}
    RETURNING "id"
  `;
  if (!rows.length) throw new NotFoundException('Product not found in this organisation.');
}

/** Plain edits and private task activity must not create a shared release. */
export function isCompletionTransition(before: CompletionTask | null | undefined, after: CompletionTask): boolean {
  return after.visibility === 'SHARED' && after.status === 'DONE' && !!after.requirementId
    && (!before || before.status !== 'DONE' || before.visibility !== 'SHARED' || before.requirementId !== after.requirementId);
}

export function nextDraftVersion(existingVersions: Iterable<string>): string {
  const used = new Set(existingVersions);
  let number = 1;
  while (used.has(`Draft ${number}`)) number++;
  return `Draft ${number}`;
}

/** Caller holds the product lock. Manual and automatic releases start with identical unchecked gates. */
export async function createPlanningRelease(tx: Prisma.TransactionClient, scope: Scope, data: {
  version: string; targetDate?: Date | null; sourceRequirementId?: string; uatRequired?: boolean; uatCycleId?: string | null;
}) {
  const release = await tx.release.create({ data: {
    organisationId: scope.organisationId, productId: scope.productId, status: 'PLANNING', ...data,
  } });
  await tx.releaseCheck.createMany({ data: DEFAULT_RELEASE_CHECKS.map(([key, label]) => ({ releaseId: release.id, key, label, completed: false })) });
  await tx.auditLog.create({ data: {
    organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'Release', entityId: release.id,
    action: data.sourceRequirementId ? 'DRAFT_CREATED_FROM_COMPLETION' : 'CREATED', after: asJson(release),
  } });
  return release;
}

/** Evaluate the final state of a mutation batch while still inside its transaction and product lock. */
export async function createReleasesForCompletedRequirements(tx: Prisma.TransactionClient, scope: Scope, requirementIds: Iterable<string>): Promise<ReleaseDraftSummary[]> {
  const created: ReleaseDraftSummary[] = [];
  const scoped = { organisationId: scope.organisationId, productId: scope.productId };
  for (const requirementId of [...new Set(requirementIds)].sort()) {
    const requirement = await tx.requirement.findFirst({ where: { id: requirementId, ...scoped }, select: { id: true, releaseId: true, retiredAt: true } });
    // An explicit release choice always wins, including a manual release or an already shipped version.
    if (!requirement || requirement.releaseId || requirement.retiredAt) continue;
    const sharedTasks = await tx.actionItem.findMany({
      where: { ...scoped, requirementId, visibility: 'SHARED' }, select: { status: true },
    });
    if (!sharedTasks.length || sharedTasks.some(task => task.status !== 'DONE')) continue;

    let release = await tx.release.findFirst({ where: { ...scoped, sourceRequirementId: requirementId } });
    // A historical automatic source must not silently change a ready or released scope.
    if (release && release.status !== 'PLANNING') continue;
    if (!release) {
      const versions = await tx.release.findMany({ where: scoped, select: { version: true } });
      release = await createPlanningRelease(tx, scope, {
        version: nextDraftVersion(versions.map(row => row.version)), sourceRequirementId: requirementId,
      });
      created.push({ id: release.id, version: release.version });
    }
    await tx.requirement.update({ where: { id: requirementId }, data: { releaseId: release.id } });
    await tx.auditLog.create({ data: {
      organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'Requirement', entityId: requirementId,
      action: 'RELEASE_LINKED_FROM_COMPLETION', before: { releaseId: null }, after: { releaseId: release.id },
    } });
  }
  return created;
}
