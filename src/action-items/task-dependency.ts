import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const TASK_DEPENDENCY_PRIVACY_MESSAGE = 'Remove task dependencies before making this task private.';

export async function assertTaskDependency(
  tx: Prisma.TransactionClient,
  scope: { organisationId: string; productId: string },
  task: { dependsOnTaskId: string; visibility?: string },
  taskId?: string,
) {
  if (task.visibility !== 'SHARED') throw new BadRequestException('Task dependencies are available only for shared tasks.');
  const links = await tx.actionItem.findMany({
    where: { ...scope, visibility: 'SHARED', OR: [{ id: task.dependsOnTaskId }, { dependsOnTaskId: { not: null } }] },
    select: { id: true, dependsOnTaskId: true },
  });
  const graph = new Map(links.map(link => [link.id, link.dependsOnTaskId]));
  if (!graph.has(task.dependsOnTaskId)) throw new BadRequestException('Choose a shared task in the same project.');
  const seen = new Set(taskId ? [taskId] : []);
  for (let next: string | null | undefined = task.dependsOnTaskId; next; next = graph.get(next)) {
    if (seen.has(next)) throw new BadRequestException('This dependency would create a task loop.');
    seen.add(next);
  }
}
