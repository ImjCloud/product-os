const taskLabels: Record<string, string> = {
  TODO: 'Pending', IN_PROGRESS: 'In progress', BLOCKED: 'Blocked',
  IN_REVIEW: 'Awaiting review', RETURNED: 'Returned', DONE: 'Completed',
};

export function taskDisplayState(status: string, review?: string | null, waitingForRework = false) {
  if (status === 'DONE') return 'DONE';
  if (review === 'PENDING') return 'IN_REVIEW';
  if (review === 'REJECTED' && waitingForRework) return 'RETURNED';
  return status;
}

export function taskStateLabel(status: string) {
  return taskLabels[status] || status.replaceAll('_',' ').toLowerCase();
}
