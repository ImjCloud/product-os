import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';

const executiveRoles = new Set(['CEO', 'CIO', 'EXECUTIVE']);
const clientSchema = z.object({
  name: z.string().trim().min(2).max(180),
  contactName: z.string().trim().max(180).default(''),
  email: z.string().trim().max(254).pipe(z.union([z.literal(''), z.string().email()])).default(''),
  phone: z.string().trim().max(40).default(''),
  website: z.string().trim().max(500).pipe(z.union([
    z.literal(''),
    z.string().url().refine(value => /^https?:\/\//i.test(value), 'Use an http(s) website.'),
  ])).default(''),
  relationshipStartedAt: z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)]).default(''),
}).strict();
const opportunitySchema = z.object({
  name: z.string().trim().min(2).max(180),
  summary: z.string().trim().max(2000).default(''),
}).strict();
const opportunitySelect = { id: true, name: true, summary: true, createdAt: true } as const;
const clientSelect = { id: true, name: true, contactName: true, email: true, phone: true, website: true, relationshipStartedAt: true } as const;

@Controller('executive/client-directory')
@UseGuards(OrganisationGuard)
export class ClientDirectoryController {
  constructor(private readonly prisma: PrismaService) {}

  private async membership(req: AuthenticatedRequest) {
    const membership = req.organisationMembership!;
    if (!membership.businessRole || !executiveRoles.has(membership.businessRole)) {
      throw new ForbiddenException('Only authorised executives can access the client directory.');
    }
    const organisation = await this.prisma.organisation.findUnique({ where: { id: membership.organisationId }, select: { isPersonal: true } });
    if (!organisation || organisation.isPersonal) throw new ForbiddenException('The client directory is only available in company workspaces.');
    return membership;
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() req: AuthenticatedRequest) {
    const { organisationId } = await this.membership(req);
    return this.prisma.clientDirectoryEntry.findMany({
      where: { organisationId }, orderBy: [{ name: 'asc' }, { id: 'asc' }], select: clientSelect,
    });
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.save(req, body);
  }

  @Patch(':id')
  update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.save(req, body, id);
  }

  @Get(':clientId/opportunities')
  @Header('Cache-Control', 'no-store')
  async opportunities(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string) {
    const { organisationId } = await this.membership(req);
    const client = await this.prisma.clientDirectoryEntry.findUnique({
      where: { organisationId_id: { organisationId, id: clientId } },
      select: { opportunities: { orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: opportunitySelect } },
    });
    if (!client) throw new NotFoundException('Client not found.');
    return client.opportunities;
  }

  @Post(':clientId/opportunities')
  createOpportunity(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string, @Body() body: unknown) {
    return this.saveOpportunity(req, clientId, body);
  }

  @Patch(':clientId/opportunities/:id')
  updateOpportunity(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string, @Param('id') id: string, @Body() body: unknown) {
    return this.saveOpportunity(req, clientId, body, id);
  }

  private async saveOpportunity(req: AuthenticatedRequest, clientId: string, body: unknown, id?: string) {
    const { organisationId, userId } = await this.membership(req);
    assertCanWrite(req);
    const parsed = opportunitySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Enter an opportunity name (2–180 characters) and optional summary (up to 2,000 characters).');
    try {
      return await this.prisma.$transaction(async tx => {
        const opportunity = id
          ? await tx.clientOpportunity.update({ where: { id, clientId, organisationId }, data: parsed.data, select: opportunitySelect })
          : await tx.clientOpportunity.create({ data: { ...parsed.data, client: { connect: { organisationId_id: { organisationId, id: clientId } } } }, select: opportunitySelect });
        await tx.auditLog.create({ data: {
          organisationId, actorUserId: userId, entityId: opportunity.id, entityType: 'ClientOpportunity',
          action: id ? 'UPDATED' : 'CREATED', after: { clientId },
        } });
        return opportunity;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new NotFoundException(id ? 'Opportunity not found.' : 'Client not found.');
      }
      throw error;
    }
  }

  private async save(req: AuthenticatedRequest, body: unknown, id?: string) {
    const { organisationId, userId } = await this.membership(req);
    assertCanWrite(req);
    const parsed = clientSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues[0]?.message ?? 'Check the client details.');
    const { relationshipStartedAt: date, ...fields } = parsed.data;
    const relationshipStartedAt = date ? new Date(date + 'T00:00:00.000Z') : null;
    if (relationshipStartedAt && (Number.isNaN(relationshipStartedAt.getTime()) || relationshipStartedAt.toISOString().slice(0, 10) !== date)) {
      throw new BadRequestException('Choose a valid relationship start date.');
    }
    const values = { ...fields, email: fields.email.toLowerCase(), nameKey: fields.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase(), relationshipStartedAt };
    try {
      return await this.prisma.$transaction(async tx => {
        const entry = id
          ? await tx.clientDirectoryEntry.update({ where: { id, organisationId }, data: values, select: clientSelect })
          : await tx.clientDirectoryEntry.create({ data: { ...values, organisationId }, select: clientSelect });
        await tx.auditLog.create({ data: {
          organisationId, actorUserId: userId, entityId: entry.id, entityType: 'ClientDirectoryEntry', action: id ? 'UPDATED' : 'CREATED',
        } });
        return entry;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2002') throw new ConflictException('A client with this name already exists in this organisation.');
        if (error.code === 'P2025') throw new NotFoundException('Client not found.');
      }
      throw error;
    }
  }
}
