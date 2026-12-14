import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

type Scope = { organisationId: string; productId: string };
type Plan = { uatRequired?: boolean; uatCycleId?: string | null };
type Execution = { testCaseId: string; status: string; createdAt: Date };

export function acceptedPassingUat(signOffAt: Date | null, executions: Execution[]) {
  if (!signOffAt || !executions.length || executions[0].createdAt > signOffAt) return false;
  const seen = new Set<string>();
  for (const execution of executions) {
    if (seen.has(execution.testCaseId)) continue;
    seen.add(execution.testCaseId);
    if (execution.status !== 'PASSED') return false;
  }
  return true;
}

export async function releaseUatReady(db: Prisma.TransactionClient, release: Scope & Plan): Promise<boolean> {
  if (!release.uatRequired) return true;
  if (!release.uatCycleId) return false;
  const cycle = await db.uatCycle.findFirst({
    where: { id: release.uatCycleId, organisationId: release.organisationId, productId: release.productId, status: 'COMPLETED', signOffStatus: 'ACCEPTED' },
    select: { signOffAt: true, executions: {
      where: { organisationId: release.organisationId, productId: release.productId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      distinct: ['testCaseId'], select: { testCaseId: true, status: true, createdAt: true },
    } },
  });
  return !!cycle && acceptedPassingUat(cycle.signOffAt, cycle.executions);
}

export async function validateReleaseUat(db: Prisma.TransactionClient, scope: Scope, plan: Plan) {
  if (!plan.uatCycleId) return;
  const cycle = await db.uatCycle.findFirst({ where: { ...scope, id: plan.uatCycleId, status: { not: 'CANCELLED' } }, select: { id: true } });
  if (!plan.uatRequired || !cycle) throw new BadRequestException('Choose a UAT cycle from this project.');
}

export async function assertReleaseUatReady(db: Prisma.TransactionClient, release: Scope & Plan) {
  if (!(await releaseUatReady(db, release))) throw new BadRequestException('Required UAT is not ready. Record passing results and accept the linked UAT cycle first.');
}

export function applicableChecks<T extends { key?: string }>(release: Plan, checks: T[]): T[] {
  return checks.filter(check => check.key !== 'uat-signed-off' || !!release.uatRequired);
}
