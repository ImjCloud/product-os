import { taskStateLabel } from '@/lib/task-display-state';

export default function TaskStateBadge({ status }: { status: string }) {
  return <span className="studio-task-state" data-state={status}><span aria-hidden="true" />{taskStateLabel(status)}</span>;
}
