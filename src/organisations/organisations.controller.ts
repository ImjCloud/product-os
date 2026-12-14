import { createHash, randomBytes } from 'node:crypto';
import { visibleProjectScope } from '../auth/project-scope';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { BadRequestException, Body, Controller, Get, Header, Post, Req, UseGuards, ConflictException, Param, Patch, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { BearerAuthGuard } from '../auth/bearer-auth.guard';
import { AuthenticatedRequest } from '../auth/organisation.guard';

const renameSchema = z.object({ name: z.string().trim().min(2).max(120) }).strict();
const createSchema = z.object({ name: z.string().trim().min(2).max(120), kind: z.enum(['personal','company']).optional(), setupInvite: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(), slug: z.string().trim().min(2).max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional() }).strict();
const setupInviteSchema = z.object({ email: z.string().trim().email().max(254).toLowerCase(), recipientConfirmed: z.literal(true) }).strict();
const inviteHash = (token: string) => createHash('sha256').update(token).digest('hex');
const listed = (key: string, userId: string) => (process.env[key] || '').split(',').some(id => id.trim() === userId);

const slugify = (value: string) => value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 55);

@Controller('organisations')
@UseGuards(BearerAuthGuard)
export class OrganisationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: AuthenticatedRequest) {
    const userId = req.user!.sub!;
    const memberships = await this.prisma.membership.findMany({ where: { userId }, include: { organisation: { select: { id: true, name: true, slug: true, createdAt: true, isPersonal: true } } }, orderBy: { createdAt: 'asc' } });
    const notices = await this.prisma.notification.findMany({
      where: { userId, organisationId: { in: memberships.map(item => item.organisationId) }, type: 'COMPANY_JOIN_APPROVED', readAt: null },
      orderBy: { createdAt: 'asc' }, select: { id: true, organisationId: true },
    });
    const approvalByOrg = new Map(notices.map(notice => [notice.organisationId, notice.id]));
    return memberships.map(item => ({ ...item, approvalNoticeId: approvalByOrg.get(item.organisationId) ?? null }));
  }

  @Get(':organisationId/portfolio-overview')
  async portfolioOverview(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const userId = req.user?.sub;
    if (!userId) throw new BadRequestException('Authenticated identity is required.');
    const membership = await this.prisma.membership.findUnique({ where: { organisationId_userId: { organisationId, userId } }, select: { organisationId: true, role: true, companySetupOnly: true, businessRole: true } });
    if (!membership) throw new ForbiddenException('Organisation membership is required.');
    if (membership.companySetupOnly) throw new ForbiddenException('Company setup owners cannot access project portfolios.');
    if (membership.role === 'ROLE_ADMIN' || membership.businessRole === 'STAFF') throw new ForbiddenException('This role cannot access project portfolios.');
    const products = await this.prisma.product.findMany({ where: { organisationId, archivedAt: null, ...visibleProjectScope({ ...membership, organisationId, userId }) }, select: { id: true, name: true, description: true, updatedAt: true }, orderBy: { updatedAt: 'desc' } });
    const ids = products.map(p => p.id);
    if (!ids.length) return { generatedAt: new Date().toISOString(), totals: { products: 0, initiatives: 0, actionsOpen: 0, actionsDone: 0, actionsOverdue: 0, risksOpen: 0, issuesOpen: 0, decisionsPending: 0, dependenciesOpen: 0, changesPending: 0 }, products: [], attentionItems: [] };
    const [initiatives, actions, doneActions, risks, issues, decisions, dependencies, changes] = await Promise.all([
      this.prisma.initiative.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { notIn: ['COMPLETED', 'CANCELLED'] } }, _count: { _all: true } }),
      this.prisma.actionItem.findMany({ where: { organisationId, productId: { in: ids }, ...visibleActionItemFilter(userId), status: { not: 'DONE' } }, select: { productId: true, dueAt: true } }),
      this.prisma.actionItem.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, ...visibleActionItemFilter(userId), status: 'DONE' }, _count: { _all: true } }),
      this.prisma.risk.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { notIn: ['CLOSED', 'ACCEPTED'] } }, _count: { _all: true } }),
      this.prisma.issue.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { notIn: ['RESOLVED', 'CLOSED'] } }, _count: { _all: true } }),
      this.prisma.decision.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { in: ['PROPOSED', 'DEFERRED'] } }, _count: { _all: true } }),
      this.prisma.dependency.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { not: 'RESOLVED' } }, _count: { _all: true } }),
      this.prisma.changeRequest.groupBy({ by: ['productId'], where: { organisationId, productId: { in: ids }, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } }, _count: { _all: true } }),
    ]);
    const now = new Date();
    const [attentionActions, attentionRisks, attentionIssues, attentionDecisions, attentionDependencies, attentionChanges] = await Promise.all([
      this.prisma.actionItem.findMany({ where: { organisationId, productId: { in: ids }, ...visibleActionItemFilter(userId), status: { not: 'DONE' }, dueAt: { lt: now } }, select: { id: true, productId: true, title: true, status: true, dueAt: true, priority: true }, orderBy: { dueAt: 'asc' }, take: 12 }),
      this.prisma.risk.findMany({ where: { organisationId, productId: { in: ids }, status: { notIn: ['CLOSED', 'ACCEPTED'] } }, select: { id: true, productId: true, title: true, status: true, reviewDate: true, probability: true, impact: true }, orderBy: { updatedAt: 'asc' }, take: 8 }),
      this.prisma.issue.findMany({ where: { organisationId, productId: { in: ids }, status: { notIn: ['RESOLVED', 'CLOSED'] } }, select: { id: true, productId: true, title: true, status: true, dueAt: true, severity: true }, orderBy: [{ severity: 'desc' }, { updatedAt: 'asc' }], take: 8 }),
      this.prisma.decision.findMany({ where: { organisationId, productId: { in: ids }, status: { in: ['PROPOSED', 'DEFERRED'] } }, select: { id: true, productId: true, title: true, status: true, updatedAt: true }, orderBy: { updatedAt: 'asc' }, take: 8 }),
      this.prisma.dependency.findMany({ where: { organisationId, productId: { in: ids }, status: { not: 'RESOLVED' } }, select: { id: true, productId: true, title: true, status: true, neededBy: true }, orderBy: { neededBy: 'asc' }, take: 8 }),
      this.prisma.changeRequest.findMany({ where: { organisationId, productId: { in: ids }, status: { in: ['SUBMITTED', 'UNDER_REVIEW'] } }, select: { id: true, productId: true, title: true, status: true, updatedAt: true }, orderBy: { updatedAt: 'asc' }, take: 8 }),
    ]);
    const productNames = new Map(products.map(p => [p.id, p.name]));
    const attentionItems = [
      ...attentionActions.map(x => ({ ...x, kind: 'action', label: 'Overdue action', target: 'Action items', productName: productNames.get(x.productId) || '' })),
      ...attentionRisks.map(x => ({ ...x, kind: 'risk', label: 'Open risk', target: 'Analysis registers', registerKind: 'risks', productName: productNames.get(x.productId) || '' })),
      ...attentionIssues.map(x => ({ ...x, kind: 'issue', label: 'Open issue', target: 'Analysis registers', registerKind: 'issues', productName: productNames.get(x.productId) || '' })),
      ...attentionDecisions.map(x => ({ ...x, kind: 'decision', label: 'Pending decision', target: 'Analysis registers', registerKind: 'decisions', productName: productNames.get(x.productId) || '' })),
      ...attentionDependencies.map(x => ({ ...x, kind: 'dependency', label: 'Unresolved dependency', target: 'Analysis registers', registerKind: 'dependencies', productName: productNames.get(x.productId) || '' })),
      ...attentionChanges.map(x => ({ ...x, kind: 'change', label: 'Pending change request', target: 'Analysis registers', registerKind: 'change-requests', productName: productNames.get(x.productId) || '' })),
    ].slice(0, 40);
    const map = (rows: any[]) => Object.fromEntries(rows.map(row => [row.productId, row._count._all]));
    const byProduct = { initiatives: map(initiatives), done: map(doneActions), risks: map(risks), issues: map(issues), decisions: map(decisions), dependencies: map(dependencies), changes: map(changes) };
    const taskCounts = new Map<string, { open: number; overdue: number }>();
    for (const action of actions) {
      const counts = taskCounts.get(action.productId) || { open: 0, overdue: 0 };
      counts.open++;
      if (action.dueAt && action.dueAt < now) counts.overdue++;
      taskCounts.set(action.productId, counts);
    }
    const rows = products.map(product => ({
      ...product,
      counts: {
        initiatives: byProduct.initiatives[product.id] || 0,
        actionsOpen: taskCounts.get(product.id)?.open || 0,
        actionsDone: byProduct.done[product.id] || 0,
        actionsOverdue: taskCounts.get(product.id)?.overdue || 0,
        risksOpen: byProduct.risks[product.id] || 0,
        issuesOpen: byProduct.issues[product.id] || 0,
        decisionsPending: byProduct.decisions[product.id] || 0,
        dependenciesOpen: byProduct.dependencies[product.id] || 0,
        changesPending: byProduct.changes[product.id] || 0,
      },
    }));
    const keys = ['initiatives','actionsOpen','actionsDone','actionsOverdue','risksOpen','issuesOpen','decisionsPending','dependenciesOpen','changesPending'];
    const totals: Record<string, number> = { products: rows.length };
    for (const key of keys) totals[key] = rows.reduce((sum, row) => sum + Number((row.counts as any)[key] || 0), 0);
    return { generatedAt: now.toISOString(), totals, products: rows, attentionItems };
  }


  // An organisation is the access boundary. Renaming it must never break existing product links or its stable slug.
  @Patch(':organisationId')
  async rename(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string, @Body() body: unknown) {
    const parsed = renameSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const userId = req.user!.sub!;
    return this.prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId } },
        select: { role: true },
      });
      if (membership?.role !== 'OWNER') throw new ForbiddenException('Only the organisation owner can rename this organisation.');
      const previous = await tx.organisation.findUnique({ where: { id: organisationId }, select: { id: true, name: true, slug: true, isPersonal: true, createdAt: true, updatedAt: true } });
      if (!previous) throw new NotFoundException('Organisation not found.');
      if (previous.name === parsed.data.name) return previous;
      const updated = await tx.organisation.update({ where: { id: organisationId }, data: { name: parsed.data.name }, select: { id: true, name: true, slug: true, isPersonal: true, createdAt: true, updatedAt: true } });
      await tx.auditLog.create({
        data: {
          organisationId, actorUserId: userId, entityType: 'Organisation', entityId: organisationId,
          action: 'RENAMED', before: { name: previous.name }, after: { name: updated.name },
        },
      });
      return updated;
    });
  }

  // Members can leave without requiring another administrator to remove them.
  // The owner must remain, so no organisation can be orphaned.
  @Post(':organisationId/leave')
  async leave(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const userId = req.user!.sub!;
    return this.prisma.$transaction(async tx => {
      const membership = await tx.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId } },
        select: { id: true, role: true },
      });
      if (!membership) throw new NotFoundException('You are not a member of this organisation.');
      if (membership.role === 'OWNER') throw new ForbiddenException('Organisation owners cannot leave. Ownership transfer is not available yet.');
      await tx.membership.delete({ where: { id: membership.id } });
      await tx.auditLog.create({
        data: {
          organisationId, actorUserId: userId, entityType: 'Membership', entityId: membership.id,
          action: 'MEMBER_LEFT', before: { userId, role: membership.role },
        },
      });
      return { left: true };
    });
  }

  @Get('company-setup-invites/capability')
  @Header('Cache-Control', 'no-store')
  setupInviteCapability(@Req() req: AuthenticatedRequest) {
    return { canIssue: listed('COMPANY_SETUP_INVITER_IDS', req.user!.sub!) };
  }

  @Post('company-setup-invites')
  @Header('Cache-Control', 'no-store')
  async issueSetupInvite(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    if (!this.setupInviteCapability(req).canIssue) throw new ForbiddenException('Only a Product OS operator can issue company setup links.');
    const parsed = setupInviteSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Enter the new owner’s verified work email and confirm their authority to set up the company.');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
    await this.prisma.companySetupInvite.create({ data: {
      tokenHash: inviteHash(token), email: parsed.data.email, issuedById: req.user!.sub!, expiresAt,
    } });
    return { token, expiresAt };
  }

  @Post()
  async create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const company = parsed.data.kind === 'company';
    const setupInvite = parsed.data.setupInvite;
    if (setupInvite && !company) throw new BadRequestException('A company setup link is only for company workspaces.');
    if (company && !setupInvite && !listed('COMPANY_SETUP_OWNER_IDS', req.user!.sub!)) throw new ForbiddenException('This account has not been approved to set up a company workspace.');
    const slug = parsed.data.slug || slugify(parsed.data.name);
    if (slug.length < 2) throw new BadRequestException('Organisation name must produce a valid slug.');
    return this.prisma.$transaction(async tx => {
      const userId = req.user!.sub!;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if (company) {
        const personal = await tx.membership.findFirst({ where: { userId, organisation: { isPersonal: true } }, select: { id: true } });
        if (personal) throw new ForbiddenException('This email is already used for a personal workspace. Use a different work email to set up a company.');
        if (setupInvite) {
          const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
          const now = new Date();
          const consumed = user && await tx.companySetupInvite.updateMany({
            where: { tokenHash: inviteHash(setupInvite), email: user.email.trim().toLowerCase(), expiresAt: { gt: now }, usedAt: null },
            data: { usedAt: now, usedById: userId },
          });
          if (consumed?.count !== 1) throw new ForbiddenException('This setup link has expired, has already been used, or was issued to a different email.');
        }
      } else {
        const companyMembership = await tx.membership.findFirst({ where: { userId, organisation: { isPersonal: false } }, select: { id: true } });
        const joinRequest = await tx.organisationJoinRequest.findFirst({ where: { userId, status: 'PENDING' }, select: { userId: true } });
        if (companyMembership || joinRequest) throw new ForbiddenException('This email is already used for company access. Use a different email for a personal workspace.');
      }
      if (await tx.organisation.findUnique({ where: { slug }, select: { id: true } })) throw new ConflictException('This organisation URL is already in use.');
      const organisation = await tx.organisation.create({ data: { name: parsed.data.name, slug, isPersonal: !company }, select: { id: true, name: true, slug: true, createdAt: true, isPersonal: true } });
      await tx.membership.create({ data: { organisationId: organisation.id, userId: req.user!.sub!, role: 'OWNER', companySetupOnly: company } });
      await tx.auditLog.create({ data: { organisationId: organisation.id, actorUserId: req.user!.sub!, entityType: 'Organisation', entityId: organisation.id, action: 'CREATED', after: organisation as unknown as Prisma.InputJsonValue } });
      return { organisation, role: 'OWNER' };
    }).catch(error => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002' && Array.isArray(error.meta?.target) && error.meta.target.includes('slug')) {
        throw new ConflictException('This organisation URL is already in use.');
      }
      throw error;
    });
  }
}
