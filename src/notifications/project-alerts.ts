import { Prisma } from '@prisma/client';

export const ACKNOWLEDGEMENT_TYPES = ['PROJECT_MANAGER_ASSIGNED', 'TASK_BLOCKER_ESCALATED', 'TASK_REVIEW_REQUESTED', 'TASK_REVIEW_RETURNED'] as const;
export const PROJECT_WIDE_ALERT_TYPES = ['PROJECT_LEAD_CHANGED', 'RELEASE_DECISION', 'RELEASED'] as const;
export const needsAcknowledgement = (type: string) => (ACKNOWLEDGEMENT_TYPES as readonly string[]).includes(type);
export const isProjectWideAlert = (type: string) => (PROJECT_WIDE_ALERT_TYPES as readonly string[]).includes(type);

/** Participant membership is current: designated lead or an assignee on shared project work. */
export function projectAlertMemberships(organisationId: string, productId: string, managerId: string | null, analystIds: string[] = []): Prisma.MembershipWhereInput {
  return {
    organisationId, companySetupOnly: false, role: { not: 'ROLE_ADMIN' },
    OR: [
      ...(analystIds.length ? [{ userId: { in: analystIds }, businessRole: 'BUSINESS_ANALYST' }] : []),
      ...(managerId ? [{ userId: managerId, businessRole: 'PROJECT_MANAGER' }] : []),
      { user: { assignedActionItems: { some: { productId, organisationId, visibility: 'SHARED', product: { organisationId, archivedAt: null } } } } },
    ],
  };
}

export async function notifyProjectParticipants(
  tx: Prisma.TransactionClient, organisationId: string, productId: string, managerId: string | null,
  exclude: string[], event: { type: typeof PROJECT_WIDE_ALERT_TYPES[number]; title: string; body: string; entityType: 'Release' | 'Product'; entityId: string },
) {
  const project = await tx.product.findFirst({
    where: { id: productId, organisationId }, select: { leadAnalystId: true, assistantAnalystId: true },
  });
  const analystIds = [project?.leadAnalystId, project?.assistantAnalystId].filter((id): id is string => !!id);
  const recipients = await tx.membership.findMany({
    where: { ...projectAlertMemberships(organisationId, productId, managerId, analystIds), userId: { notIn: exclude } },
    select: { userId: true },
  });
  if (recipients.length) await tx.notification.createMany({
    data: recipients.map(({ userId }) => ({ organisationId, userId, ...event })),
  });
}
