import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Req, SetMetadata, UseGuards, ForbiddenException, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite, WORKSPACE_WRITE_ROLES } from '../auth/roles';
const addSchema = z.object({ email: z.string().email().max(254), role: z.enum(['ADMIN','ROLE_ADMIN','PRODUCT_MANAGER','CONTRIBUTOR','VIEWER']).default('CONTRIBUTOR') }).strict();
const roleSchema = z.object({ role: z.enum(['ADMIN','ROLE_ADMIN','PRODUCT_MANAGER','CONTRIBUTOR','VIEWER']) }).strict();
export const businessRoleSchema = z.object({ businessRole: z.enum(['CEO','CIO','EXECUTIVE','BUSINESS_ANALYST','PROJECT_MANAGER','STAFF']).nullable() }).strict();
@Controller('organisations/:organisationId/members')
@UseGuards(OrganisationGuard)
export class MembersController {
  constructor(private readonly prisma: PrismaService) {}
  private assertSelected(req: AuthenticatedRequest, id: string) { if (req.organisationMembership!.organisationId !== id) throw new ForbiddenException('Organisation does not match the selected organisation.'); }
  @Get()
  @SetMetadata('allowRoleAdministrator', true)
  @SetMetadata('allowCompanySetupOwner', true)
  async list(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string) { this.assertSelected(req,id); return this.prisma.membership.findMany({ where: { organisationId: id }, include: { user: { select: { id: true, email: true, name: true } } }, orderBy: [{ role: 'asc' }, { createdAt: 'asc' }] }); }
  // Searchable source for the BA's later project-owner assignment flow.
  @Get('project-managers')
  async projectManagers(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string) {
    this.assertSelected(req, id);
    return this.prisma.membership.findMany({
      where: { organisationId: id, businessRole: 'PROJECT_MANAGER', companySetupOnly: false, role: { in: [...WORKSPACE_WRITE_ROLES] } },
      select: { userId: true, user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }
  @Post() async add(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string, @Body() body: unknown) {
    this.assertSelected(req, id);
    assertCanWrite(req);
    const input = addSchema.safeParse(body);
    if (!input.success) throw new BadRequestException(input.error.flatten());
    const actor = req.organisationMembership!;
    if (!['OWNER','ADMIN'].includes(actor.role)) throw new ForbiddenException('Only organisation owners and admins can add members.');
    if (['ADMIN','ROLE_ADMIN'].includes(input.data.role) && actor.role !== 'OWNER') throw new ForbiddenException('Only the owner can add another administrator.');
    const org = await this.prisma.organisation.findUnique({ where: { id }, select: { isPersonal: true } });
    if (!org || org.isPersonal) throw new ForbiddenException('Personal workspaces cannot add teammates. Set up a company workspace.');
    const user = await this.prisma.user.findUnique({ where: { email: input.data.email.toLowerCase() }, select: { id: true, name: true, email: true } });
    if (!user) throw new NotFoundException('No Product OS account exists for this email. Ask the person to register first.');
    const member = await this.prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Organisation" WHERE id = ${id} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR UPDATE`;
      const where = { organisationId_userId: { organisationId: id, userId: user.id } };
      if (await tx.membership.findUnique({ where, select: { id: true } })) throw new BadRequestException('This user is already a member.');
      const personal = await tx.membership.findFirst({ where: { userId: user.id, organisation: { isPersonal: true } }, select: { id: true } });
      if (personal) throw new ForbiddenException('This email is already used for a personal workspace. Ask the teammate to use a different work email.');
      const pending = await tx.organisationJoinRequest.findUnique({ where, select: { status: true } });
      if (pending?.status === 'PENDING') throw new BadRequestException('This teammate has a pending request. Approve it and assign their role under Company join link and requests.');
      const created = await tx.membership.create({ data: { organisationId: id, userId: user.id, role: input.data.role } });
      await tx.auditLog.create({ data: { organisationId: id, actorUserId: actor.userId, entityType: 'Membership', entityId: created.id, action: 'MEMBER_ADDED', after: { userId: user.id, email: user.email, role: created.role } } });
      return created;
    });
    return { ...member, user };
  }
  @SetMetadata('allowCompanySetupOwner', true)
  @Patch(':userId') async updateRole(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string, @Param('userId') userId: string, @Body() body: unknown) { this.assertSelected(req,id); if (!['OWNER','ADMIN'].includes(req.organisationMembership!.role)) throw new ForbiddenException('Only organisation owners and admins can change member roles.'); const p = roleSchema.safeParse(body); if (!p.success) throw new BadRequestException(p.error.flatten()); const before = await this.prisma.membership.findUnique({ where: { organisationId_userId: { organisationId: id, userId } } }); if (!before) throw new NotFoundException('Membership not found.'); if (before.role === 'OWNER') throw new ForbiddenException('Owner role cannot be changed through this endpoint.'); if (['ADMIN','ROLE_ADMIN'].includes(before.role) && req.organisationMembership!.role !== 'OWNER') throw new ForbiddenException('Only the owner can change an ADMIN role.'); if (['ADMIN','ROLE_ADMIN'].includes(p.data.role) && req.organisationMembership!.role !== 'OWNER') throw new ForbiddenException('Only the owner can promote a member to ADMIN.'); const updated = await this.prisma.$transaction(async tx => { const result = await tx.membership.update({ where: { id: before.id }, data: { role: p.data.role } }); await tx.auditLog.create({ data: { organisationId: id, actorUserId: req.organisationMembership!.userId, entityType: 'Membership', entityId: result.id, action: 'ROLE_CHANGED', before: { role: before.role }, after: { role: result.role, userId } } }); return result; }); return updated; }
  // An organisation job function is distinct from the existing security/access role.
  // Only a verified owner/admin can assign it; users never choose it during public signup.
  @Patch(':userId/business-role')
  @SetMetadata('allowRoleAdministrator', true)
  @SetMetadata('allowCompanySetupOwner', true)
  async updateBusinessRole(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string, @Param('userId') userId: string, @Body() body: unknown) {
    this.assertSelected(req, id);
    if (!['OWNER', 'ADMIN', 'ROLE_ADMIN'].includes(req.organisationMembership!.role)) throw new ForbiddenException('Only organisation role administrators can assign job functions.');
    if (req.organisationMembership!.role === 'ROLE_ADMIN' && userId === req.organisationMembership!.userId) throw new ForbiddenException('Role administrators cannot elevate their own job function.');
    const parsed = businessRoleSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.prisma.$transaction(async tx => {
      const before = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId: id, userId } } });
      if (!before) throw new NotFoundException('Membership not found.');
      if (before.companySetupOnly) throw new ForbiddenException('The company setup owner does not hold an operational job function.');
      if (['OWNER','ADMIN','ROLE_ADMIN'].includes(before.role) && req.organisationMembership!.role !== 'OWNER') throw new ForbiddenException('Only the owner can change administrator job functions.');
      if (before.businessRole === parsed.data.businessRole) return before;
      const updated = await tx.membership.update({ where: { id: before.id }, data: { businessRole: parsed.data.businessRole } });
      await tx.auditLog.create({ data: { organisationId: id, actorUserId: req.organisationMembership!.userId, entityType: 'Membership', entityId: before.id, action: 'BUSINESS_ROLE_CHANGED', before: { businessRole: before.businessRole }, after: { businessRole: updated.businessRole, userId } } });
      return updated;
    });
  }
  @SetMetadata('allowCompanySetupOwner', true)
  @Delete(':userId') async remove(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string, @Param('userId') userId: string) { this.assertSelected(req,id); if (!['OWNER','ADMIN'].includes(req.organisationMembership!.role)) throw new ForbiddenException('Only organisation owners and admins can remove members.'); const member = await this.prisma.membership.findUnique({ where: { organisationId_userId: { organisationId: id, userId } } }); if (!member) throw new NotFoundException('Membership not found.'); if (member.role === 'OWNER') throw new ForbiddenException('The organisation owner cannot be removed.'); if (['ADMIN','ROLE_ADMIN'].includes(member.role) && req.organisationMembership!.role !== 'OWNER') throw new ForbiddenException('Only the owner can remove an ADMIN.'); if (userId === req.organisationMembership!.userId) throw new BadRequestException('Use a different admin to remove your membership.'); await this.prisma.$transaction(async tx => { await tx.auditLog.create({ data: { organisationId: id, actorUserId: req.organisationMembership!.userId, entityType: 'Membership', entityId: member.id, action: 'MEMBER_REMOVED', before: { userId, role: member.role } } }); await tx.membership.delete({ where: { id: member.id } }); }); return { removed: true }; }
}
