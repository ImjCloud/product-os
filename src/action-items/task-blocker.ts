import type { Prisma } from '@prisma/client';

export const BLOCKER_EVENTS = ['BLOCKER_MANAGER_REQUESTED','BLOCKER_ASSIGNEE_REPORTED','BLOCKER_MANAGER_CLEARED','BLOCKER_RESOLVED'] as const;
export const BLOCKER_TRANSITION_MESSAGE = 'Open the task to record the resolution before changing its blocked status.';

export function taskBlockerState(status: string, event?: { kind: string; body: string } | null) {
  if (status !== 'BLOCKED') return null;
  switch (event?.kind) {
    case 'BLOCKER_MANAGER_REQUESTED': return { state: 'WAITING_FOR_MANAGER' as const, note: event.body };
    case 'BLOCKER_MANAGER_CLEARED': return { state: 'READY_TO_RESUME' as const, note: event.body };
    case 'BLOCKER_ASSIGNEE_REPORTED': return { state: 'ASSIGNEE_BLOCKED' as const, note: event.body };
    default: return { state: 'ASSIGNEE_BLOCKED' as const, note: null };
  }
}

export function latestBlockerEvent(tx: Prisma.TransactionClient, organisationId: string, actionItemId: string, status: string) {
  if (status !== 'BLOCKED') return Promise.resolve(null);
  return tx.actionItemComment.findFirst({
    where: { organisationId, actionItemId, kind: { in: [...BLOCKER_EVENTS] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { kind: true, body: true },
  });
}

export function needsBlockerResolution(task: { visibility: string; assigneeId: string | null; status: string }, status?: string, visibility?: string, nextAssigneeId?: string | null) {
  return task.visibility === 'SHARED' && !!task.assigneeId && task.status === 'BLOCKED'
    && ((!!status && status !== 'BLOCKED') || visibility === 'PRIVATE' || nextAssigneeId === null);
}
