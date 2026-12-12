import { BadRequestException, Body, Controller, ConflictException, Delete, ForbiddenException, Get, Header, Param, Post, Req, UseGuards, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { BearerAuthGuard } from '../auth/bearer-auth.guard';
import { AuthenticatedRequest } from '../auth/organisation.guard';
import { PrismaService } from '../database/prisma.service';

const tokenSchema = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict();
const decisionSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('APPROVE'), businessRole: z.enum(['CEO','CIO','EXECUTIVE','BUSINESS_ANALYST','PROJECT_MANAGER','STAFF']), identityConfirmed: z.literal(true) }).strict(),
  z.object({ decision: z.literal('DECLINE') }).strict(),
]);
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const week = 7 * 24 * 60 * 60 * 1000;
const directoryRoles = ['OWNER', 'ADMIN'];

@Controller()
export class CompanyJoinController {
  constructor(private readonly prisma: PrismaService) {}

  private parseToken(body: unknown) {
    const parsed = tokenSchema.safeParse(body);
    if (!parsed.success) throw new NotFoundException('This organisation link is invalid or expired.');
    return hash(parsed.data.token);
  }

  private async link(db: Prisma.TransactionClient, hashed: string) {
    const organisation = await db.organisation.findFirst({
      where: { isPersonal: false, joinTokenHash: hashed, joinTokenExpiresAt: { gt: new Date() } },
      select: { id: true, name: true },
    });
    if (!organisation) throw new NotFoundException('This organisation link is invalid or expired. Ask your organisation for a new link.');
    return organisation;
  }

  private async directory(db: Prisma.TransactionClient, organisationId: string, actorId: string) {
    const membership = await db.membership.findUnique({
      where: { organisationId_userId: { organisationId, userId: actorId } },
      select: { role: true, organisation: { select: { isPersonal: true, joinTokenExpiresAt: true } } },
    });
    if (!membership || !directoryRoles.includes(membership.role) || membership.organisation.isPersonal) {
      throw new ForbiddenException('Only a company owner or organisation admin can manage join requests.');
    }
    return membership.organisation;
  }

  private lock(tx: Prisma.TransactionClient, organisationId: string) {
    return tx.$queryRaw`SELECT id FROM "Organisation" WHERE id = ${organisationId} FOR UPDATE`;
  }

  private async requireWorkAccount(db: Prisma.TransactionClient, userId: string) {
    const personal = await db.membership.findFirst({
      where: { userId, organisation: { isPersonal: true } },
      select: { id: true },
    });
    if (personal) throw new ForbiddenException('This email is already used for a personal workspace. Use a different work email to join the company.');
  }

  // Public links reveal only the company name, and only while the token is valid.
  @Post('company-join/inspect')
  @Header('Cache-Control', 'no-store')
  async inspect(@Body() body: unknown) {
    const company = await this.link(this.prisma, this.parseToken(body));
    return { name: company.name };
  }

  @Post('company-join/request')
  @UseGuards(BearerAuthGuard)
  async request(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const hashed = this.parseToken(body), userId = req.user!.sub!;
    const known = await this.link(this.prisma, hashed);
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, known.id);
      const organisation = await this.link(tx, hashed), organisationId = organisation.id;
      const where = { organisationId_userId: { organisationId, userId } };
      if (await tx.membership.findUnique({ where, select: { id: true } })) return { organisation, status: 'APPROVED' };
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      await this.requireWorkAccount(tx, userId);

      const existing = await tx.organisationJoinRequest.findUnique({ where, select: { status: true } });
      if (existing?.status === 'APPROVED') return { organisation, status: 'DECLINED' };
      if (existing) return { organisation, status: existing.status };
      await tx.organisationJoinRequest.create({ data: { organisationId, userId } });
      const admins = await tx.membership.findMany({ where: { organisationId, role: { in: ['OWNER','ADMIN'] } }, select: { userId: true } });
      if (admins.length) await tx.notification.createMany({ data: admins.map(admin => ({
        organisationId, userId: admin.userId, type: 'COMPANY_JOIN_REQUEST',
        title: 'New request to join your organisation', body: 'Open Organisation & team to review the request.',
      })) });
      return { organisation, status: 'PENDING' };
    });
  }

  @Get('company-join/pending')
  @UseGuards(BearerAuthGuard)
  async pending(@Req() req: AuthenticatedRequest) {
    const request = await this.prisma.organisationJoinRequest.findFirst({
      where: { userId: req.user!.sub!, status: 'PENDING' }, orderBy: { createdAt: 'desc' },
      select: { organisationId: true },
    });
    return { organisationId: request?.organisationId ?? null };
  }

  @Get('company-join/requests/:organisationId')
  @Header('Cache-Control', 'no-store')
  @UseGuards(BearerAuthGuard)
  async myRequest(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const where = { organisationId_userId: { organisationId, userId: req.user!.sub! } };
    const select = { organisation: { select: { id: true, name: true } } } as const;
    const member = await this.prisma.membership.findUnique({ where, select });
    if (member) return { ...member, status: 'APPROVED' };
    const request = await this.prisma.organisationJoinRequest.findUnique({ where, select: { ...select, status: true } });
    if (!request) throw new NotFoundException('You have not requested to join this organisation.');
    return { ...request, status: request.status === 'APPROVED' ? 'DECLINED' : request.status };
  }

  @Get('organisations/:organisationId/join-requests')
  @UseGuards(BearerAuthGuard)
  async queue(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const { joinTokenExpiresAt } = await this.directory(this.prisma, organisationId, req.user!.sub!);
    const requests = await this.prisma.organisationJoinRequest.findMany({
      where: { organisationId, status: 'PENDING' }, orderBy: { createdAt: 'asc' },
      select: { userId: true, createdAt: true, user: { select: { email: true, name: true, emailVerifiedAt: true } } },
    });
    return { requests, expiresAt: joinTokenExpiresAt };
  }

  @Post('organisations/:organisationId/join-link')
  @Header('Cache-Control', 'no-store')
  @UseGuards(BearerAuthGuard)
  async rotate(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const actorUserId = req.user!.sub!, token = randomBytes(32).toString('base64url'), expiresAt = new Date(Date.now() + week);
    await this.prisma.$transaction(async tx => {
      await this.lock(tx, organisationId);
      await this.directory(tx, organisationId, actorUserId);
      await tx.organisation.update({ where: { id: organisationId }, data: { joinTokenHash: hash(token), joinTokenExpiresAt: expiresAt } });
      await tx.auditLog.create({ data: { organisationId, actorUserId, entityType: 'Organisation', entityId: organisationId, action: 'COMPANY_JOIN_LINK_ROTATED' } });
    });
    return { token, expiresAt };
  }

  @Delete('organisations/:organisationId/join-link')
  @UseGuards(BearerAuthGuard)
  async revoke(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string) {
    const actorUserId = req.user!.sub!;
    await this.prisma.$transaction(async tx => {
      await this.lock(tx, organisationId);
      await this.directory(tx, organisationId, actorUserId);
      await tx.organisation.update({ where: { id: organisationId }, data: { joinTokenHash: null, joinTokenExpiresAt: null } });
      await tx.auditLog.create({ data: { organisationId, actorUserId, entityType: 'Organisation', entityId: organisationId, action: 'COMPANY_JOIN_LINK_REVOKED' } });
    });
    return { revoked: true };
  }

  @Post('organisations/:organisationId/join-requests/:userId')
  @UseGuards(BearerAuthGuard)
  async decide(@Req() req: AuthenticatedRequest, @Param('organisationId') organisationId: string, @Param('userId') userId: string, @Body() body: unknown) {
    const decision = decisionSchema.safeParse(body);
    if (!decision.success) throw new BadRequestException('Confirm the identity and select a job function before approving.');
    const input = decision.data, actorUserId = req.user!.sub!;
    return this.prisma.$transaction(async tx => {
      await this.lock(tx, organisationId);
      await this.directory(tx, organisationId, actorUserId);
      const where = { organisationId_userId: { organisationId, userId } };
      const request = await tx.organisationJoinRequest.findUnique({ where });
      if (!request || request.status !== 'PENDING') throw new ConflictException('This request is no longer pending.');
      if (await tx.membership.findUnique({ where, select: { id: true } })) throw new ConflictException('This person already has access. Change their job function in Team members.');
      const status = input.decision === 'APPROVE' ? 'APPROVED' : 'DECLINED';
      if (input.decision === 'APPROVE') {
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
        await this.requireWorkAccount(tx, userId);

        await tx.membership.create({ data: { organisationId, userId, role: 'CONTRIBUTOR', businessRole: input.businessRole } });
        await tx.notification.create({ data: {
          organisationId, userId, type: 'COMPANY_JOIN_APPROVED', title: 'Company access approved',
          body: 'Your company has approved your access and assigned your role.',
        } });
      }
      await tx.organisationJoinRequest.update({ where, data: { status } });
      await tx.auditLog.create({ data: { organisationId, actorUserId, entityType: 'OrganisationJoinRequest', entityId: userId, action: 'COMPANY_JOIN_' + status,
        after: input.decision === 'APPROVE' ? { userId, status, businessRole: input.businessRole } : { userId, status } } });
      return { status };
    });
  }
}
