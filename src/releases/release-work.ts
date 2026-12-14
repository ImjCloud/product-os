import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';

export const RELEASE_WORK_PAGE_SIZE = 25;
const page = z.string().regex(/^[1-9]\d{0,5}$/, 'Use a positive whole-number page.').transform(Number)
  .refine(value => value <= 100000, 'Page must be no greater than 100000.').default('1');
export const releaseWorkQuerySchema = z.object({ requirementPage: page, actionPage: page }).strict();
type ReleaseScope = { id: string; organisationId: string; productId: string };
type ReleaseWorkPages = z.infer<typeof releaseWorkQuerySchema>;
type ProductScope = Pick<ReleaseScope, 'organisationId' | 'productId'>;
type ActionReleaseLinks = { visibility?: string; requirementId?: string | null; releaseId?: string | null };

export const CLOSED_RELEASE_WORK_MESSAGE = 'Return the affected release to Planning before changing its linked work.';

function actionReleaseMembership(action: ActionReleaseLinks | null | undefined, requirementReleases: ReadonlyMap<string, string | null>) {
  if (action?.visibility !== 'SHARED') return new Set<string>();
  const parentReleaseId = action.requirementId ? requirementReleases.get(action.requirementId) : null;
  return new Set([action.releaseId, parentReleaseId].filter((id): id is string => !!id));
}

/** Compare the effective union, so removing a redundant link does not change release scope. */
export function changedActionReleaseMembership(before: ActionReleaseLinks | null | undefined, after: ActionReleaseLinks | null | undefined, requirementReleases: ReadonlyMap<string, string | null>): string[] {
  const previous = actionReleaseMembership(before, requirementReleases);
  const next = actionReleaseMembership(after, requirementReleases);
  return [...previous].filter(id => !next.has(id)).concat([...next].filter(id => !previous.has(id)));
}

/** One scoped query for a single mutation or all candidate changes in a workbook. */
export async function findClosedWorkReleases(db: Prisma.TransactionClient, scope: ProductScope, releaseIds: Iterable<string>): Promise<Set<string>> {
  const ids = [...new Set(releaseIds)];
  if (!ids.length) return new Set();
  const releases = await db.release.findMany({
    where: { ...scope, id: { in: ids }, status: { in: ['READY', 'RELEASED'] } }, select: { id: true },
  });
  return new Set(releases.map(release => release.id));
}

/** Call under the product mutation guard after checking task access and link ownership. */
export async function assertActionReleaseScopeChange(db: Prisma.TransactionClient, scope: ProductScope, before: ActionReleaseLinks | null | undefined, after: ActionReleaseLinks | null | undefined) {
  if (before?.visibility !== 'SHARED' && after?.visibility !== 'SHARED') return;
  if (before?.visibility === after?.visibility && before?.requirementId === after?.requirementId && before?.releaseId === after?.releaseId) return;
  const requirementIds = [...new Set([before, after].filter(action => action?.visibility === 'SHARED').map(action => action?.requirementId).filter((id): id is string => !!id))];
  const requirements = requirementIds.length ? await db.requirement.findMany({
    where: { ...scope, id: { in: requirementIds } }, select: { id: true, releaseId: true },
  }) : [];
  const changed = changedActionReleaseMembership(before, after, new Map(requirements.map(requirement => [requirement.id, requirement.releaseId])));
  if ((await findClosedWorkReleases(db, scope, changed)).size) throw new BadRequestException(CLOSED_RELEASE_WORK_MESSAGE);
}

export function hasCompleteReleaseChecklist(checks: readonly { completed: boolean }[]): boolean {
  return checks.length > 0 && checks.every(check => check.completed);
}

export function assertReleaseChecklistComplete(checks: readonly { completed: boolean }[], action: string) {
  if (!hasCompleteReleaseChecklist(checks)) throw new BadRequestException(`Complete all release checks before ${action}.`);
}

/** Shared delivery includes both direct release tasks and tasks under linked requirements. */
function actionWhere(release: ReleaseScope): Prisma.ActionItemWhereInput {
  return {
    organisationId: release.organisationId, productId: release.productId, visibility: 'SHARED',
    OR: [
      { releaseId: release.id },
      { requirement: { releaseId: release.id, organisationId: release.organisationId, productId: release.productId } },
    ],
  };
}

const requirementWhere = (release: ReleaseScope) => ({
  organisationId: release.organisationId, productId: release.productId, releaseId: release.id,
});

/** Run inside the caller's consistent read snapshot or product mutation guard. */
export async function getReleaseDelivery(db: Prisma.TransactionClient, release: ReleaseScope) {
  const [requirements, statuses] = await Promise.all([
    db.requirement.count({ where: requirementWhere(release) }),
    db.actionItem.groupBy({ by: ['status'], where: actionWhere(release), _count: { _all: true } }),
  ]);
  const total = statuses.reduce((sum, row) => sum + row._count._all, 0);
  const completed = statuses.find(row => row.status === 'DONE')?._count._all || 0;
  const blocked = statuses.find(row => row.status === 'BLOCKED')?._count._all || 0;
  return { requirements, total, completed, outstanding: total - completed, blocked };
}

export function countRequirementsWithoutTasks(db: Prisma.TransactionClient, release: ReleaseScope) {
  return db.requirement.count({ where: { ...requirementWhere(release), status: { not: 'SHIPPED' }, actionItems: { none: {
    organisationId: release.organisationId, productId: release.productId, visibility: 'SHARED',
  } } } });
}

/** Gate against current work, not a previously checked box or a stale browser snapshot. */
export async function assertReleaseWorkComplete(db: Prisma.TransactionClient, release: ReleaseScope, action: string) {
  const outstanding = await db.actionItem.count({ where: { ...actionWhere(release), status: { not: 'DONE' } } });
  if (outstanding) throw new BadRequestException(`Complete the ${outstanding} outstanding shared action point${outstanding === 1 ? '' : 's'} linked to this release before ${action}.`);
  const unplanned = await countRequirementsWithoutTasks(db, release);
  if (unplanned) throw new BadRequestException(`Finish the work for ${unplanned} linked requirement${unplanned === 1 ? '' : 's'} without shared tasks before ${action}.`);

}

export async function getReleaseWork(db: Prisma.TransactionClient, release: ReleaseScope & { version: string; status: string }, pages: ReleaseWorkPages) {
  const [delivery, requirements, actionPoints] = await Promise.all([
    getReleaseDelivery(db, release),
    db.requirement.findMany({
      where: requirementWhere(release), select: { id: true, title: true, status: true, owner: true, dueAt: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (pages.requirementPage - 1) * RELEASE_WORK_PAGE_SIZE, take: RELEASE_WORK_PAGE_SIZE,
    }),
    db.actionItem.findMany({
      where: actionWhere(release),
      select: { id: true, title: true, status: true, priority: true, startAt: true, dueAt: true, requirementId: true, assigneeLabel: true, assignee: { select: { id: true, name: true, email: true } } },
      orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], skip: (pages.actionPage - 1) * RELEASE_WORK_PAGE_SIZE, take: RELEASE_WORK_PAGE_SIZE,
    }),
  ]);
  const requirementTasks = requirements.length ? await db.actionItem.groupBy({
    by: ['requirementId', 'status'], where: { ...actionWhere(release), requirementId: { in: requirements.map(row => row.id) } }, _count: { _all: true },
  }) : [];
  const progress = new Map(requirements.map(row => [row.id, { total: 0, completed: 0 }]));
  for (const row of requirementTasks) {
    const counts = progress.get(row.requirementId!);
    if (counts) { counts.total += row._count._all; if (row.status === 'DONE') counts.completed += row._count._all; }
  }
  return {
    release: { id: release.id, version: release.version, status: release.status }, delivery,
    requirements: requirements.map(row => ({ ...row, actionPoints: progress.get(row.id)! })), actionPoints,
    pagination: {
      requirements: { page: pages.requirementPage, pageSize: RELEASE_WORK_PAGE_SIZE, total: delivery.requirements },
      actionPoints: { page: pages.actionPage, pageSize: RELEASE_WORK_PAGE_SIZE, total: delivery.total },
    },
  };
}
