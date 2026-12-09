import { PrismaService } from '../database/prisma.service';
import { visibleActionItemFilter } from '../action-items/action-item-access';

/** Notifications retain their body even when access to a linked task changes. */
export async function visibleNotificationFilter(prisma: PrismaService, organisationId: string, userId: string) {
  const tasks = await prisma.actionItem.findMany({
    where: { organisationId, ...visibleActionItemFilter(userId) },
    select: { id: true },
  });
  return {
    organisationId,
    userId,
    OR: [
      { entityType: null },
      { entityType: { not: 'ActionItem' } },
      { entityType: 'ActionItem', entityId: { in: tasks.map(task => task.id) } },
    ],
  };
}
