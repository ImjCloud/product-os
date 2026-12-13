import type { Prisma } from '@prisma/client';

export const STAFF_WORK_STARTED = 'STAFF_WORK_STARTED';

export async function needsStaffResume(
  db: Prisma.TransactionClient, scope: { organisationId: string; productId: string; userId: string }, taskId: string,
  review: { status: string; decidedAt: Date | null } | null,
) {
  if (review?.status !== 'REJECTED' || !review.decidedAt) return false;
  const resumed = await db.auditLog.findFirst({
    where: { organisationId: scope.organisationId, entityType: 'ActionItem', entityId: taskId, actorUserId: scope.userId,
      action: STAFF_WORK_STARTED, createdAt: { gt: review.decidedAt } }, select: { id: true },
  });
  return !resumed;
}
