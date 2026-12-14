export type TaskUpdate = { id: string; type: 'ACTION_ASSIGNED' | 'TASK_REVIEW_REQUESTED'; body: string };

export function newTaskUpdates(items: readonly TaskUpdate[], seen: Set<string>) {
  const fresh = items.filter(item => {
    if (seen.has(item.id) || !['ACTION_ASSIGNED', 'TASK_REVIEW_REQUESTED'].includes(item.type)) return false;
    seen.add(item.id);
    return true;
  });
  // The server returns 25 recent items at most. Keep several polls of deduplication.
  if (seen.size > 200) for (const id of Array.from(seen).slice(0, seen.size - 200)) seen.delete(id);
  return fresh.slice(0, 3);
}
