import { Prisma } from '@prisma/client';
import type { AuthenticatedRequest } from './organisation.guard';

type Membership = NonNullable<AuthenticatedRequest['organisationMembership']>;
export const isExecutive = (businessRole?: string | null) => ['CEO', 'CIO', 'EXECUTIVE'].includes(businessRole ?? '');

export function visibleProjectScope(member: Membership): Prisma.ProductWhereInput {
  if (isExecutive(member.businessRole)) return {};
  const userId = member.userId;
  if (member.businessRole === 'STAFF') return {
    actionItems: { some: { organisationId: member.organisationId, assigneeId: userId, visibility: 'SHARED' } },
  };
  return { OR: [
    { leadAnalystId: null },
    ...(member.businessRole === 'BUSINESS_ANALYST' ? [{ leadAnalystId: userId }, { assistantAnalystId: userId }] : []),
    ...(member.businessRole === 'PROJECT_MANAGER' ? [{ projectManagerId: userId }] : []),
    { actionItems: { some: { organisationId: member.organisationId, assigneeId: userId, visibility: 'SHARED' } } },
  ] };
}
