import { Prisma } from '@prisma/client';

export function visiblePersonalTrackerFilter(organisationId: string, userId: string): Prisma.PersonalTrackerWhereInput {
  return { organisationId, OR: [{ ownerId: userId }, { shares: { some: { organisationId, userId } } }] };
}

export function visiblePersonalActionFilter(organisationId: string, userId: string): Prisma.PersonalActionItemWhereInput {
  return { organisationId, OR: [
    { tracker: { organisationId, ownerId: userId } },
    { tracker: { organisationId, shares: { some: { organisationId, userId } } } },
    { shares: { some: { organisationId, userId } } },
  ] };
}

export function personalTrackerTitle(tracker: { title: string; ownerId: string; shares: { access: string }[] }, userId: string) {
  return tracker.ownerId === userId || tracker.shares.length ? tracker.title : 'Shared action point';
}
