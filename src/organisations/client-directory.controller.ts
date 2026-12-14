import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite, WORKSPACE_WRITE_ROLES } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';

import { carryOpportunityContacts, opportunityContacts, opportunityContactSelect, replaceOpportunityContacts } from './opportunity-contacts';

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
  contacts: opportunityContacts.optional(),
}).strict();
const opportunitySelect = { contacts: { select: opportunityContactSelect, orderBy: { contact: { name: 'asc' } } }, productId: true, id: true, name: true, summary: true, createdAt: true } as const;
const clientSelect = { id: true, name: true, contactName: true, email: true, phone: true, website: true, relationshipStartedAt: true } as const;

function clientValues({ relationshipStartedAt: date, ...fields }: z.infer<typeof clientSchema>) {
  const relationshipStartedAt = date ? new Date(date + 'T00:00:00.000Z') : null;
  if (relationshipStartedAt && (Number.isNaN(relationshipStartedAt.getTime()) || relationshipStartedAt.toISOString().slice(0, 10) !== date)) {
    throw new BadRequestException('Choose a valid relationship start date.');
  }
  return { ...fields, email: fields.email.toLowerCase(), nameKey: fields.name.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase(), relationshipStartedAt };
}

const newClientOpportunitySchema = z.object({ client: clientSchema, opportunity: opportunitySchema }).strict();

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

  @Get('opportunities')
  @Header('Cache-Control', 'no-store')
  async listOpportunities(@Req() req: AuthenticatedRequest) {
    const { organisationId } = await this.membership(req);
    return this.prisma.clientOpportunity.findMany({
      where: { organisationId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { ...opportunitySelect, client: { select: { id: true, name: true } } },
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

  @Get('opportunity-assignees')
  @Header('Cache-Control', 'no-store')
  async assignees(@Req() req: AuthenticatedRequest) {
    const { organisationId } = await this.membership(req);
    return this.prisma.membership.findMany({
      where: { organisationId, companySetupOnly: false, role: { in: [...WORKSPACE_WRITE_ROLES] },
        businessRole: { in: ['BUSINESS_ANALYST', 'PROJECT_MANAGER'] } },
      select: { businessRole: true, user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: 'asc' } },
    });
  }

  @Get(':clientId/contacts')
  @Header('Cache-Control', 'no-store')
  async contacts(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string) {
    const { organisationId } = await this.membership(req);
    const client = await this.prisma.clientDirectoryEntry.findUnique({
      where: { organisationId_id: { organisationId, id: clientId } },
      select: { contactName:true, email:true, contacts:{ select:{id:true, name:true, email:true}, orderBy:[{name:'asc'},{id:'asc'}] } },
    });
    if (!client) throw new NotFoundException('Client not found.');
    // Older client records already have one primary contact; surface it without a data migration.
    return client.contactName && client.email && !client.contacts.some(contact=>contact.email===client.email)
      ? [{ id:null, name:client.contactName, email:client.email }, ...client.contacts] : client.contacts;
  }

  @Post(':clientId/opportunities/:id/move-to-work')
  async moveToWork(@Req() req: AuthenticatedRequest, @Param('clientId') clientId: string, @Param('id') id: string, @Body() body: unknown) {
    const { organisationId, userId } = await this.membership(req);
    assertCanWrite(req);
    const memberId = z.string().min(1).max(100);
    const parsed = z.object({ leadAnalystId: memberId, assistantAnalystId: memberId.optional(), projectManagerId: memberId.optional() }).strict().safeParse(body);
    if (!parsed.success) throw new BadRequestException('Choose a lead business analyst and any optional team members.');
    const { leadAnalystId, assistantAnalystId, projectManagerId } = parsed.data;
    if (new Set([leadAnalystId, assistantAnalystId, projectManagerId].filter(Boolean)).size !== [leadAnalystId, assistantAnalystId, projectManagerId].filter(Boolean).length) {
      throw new BadRequestException('Choose a different person for each role.');
    }
    try {
      return await this.prisma.$transaction(async tx => {
        const [locked] = await tx.$queryRaw<{id:string}[]>`
          SELECT id FROM "ClientOpportunity" WHERE id = ${id} AND "clientId" = ${clientId}
          AND "organisationId" = ${organisationId} FOR UPDATE
        `;
        if (!locked) throw new NotFoundException('Opportunity not found.');
        const source = await tx.clientOpportunity.findUniqueOrThrow({
          where: { id }, select: { name: true, summary: true, productId: true, client: {select:{name:true}}, contacts: { select: opportunityContactSelect } },
        });
        if (source.productId) return { productId: source.productId, created: false };
        const team = await tx.membership.findMany({
          where: { organisationId, userId: { in: [leadAnalystId, ...(assistantAnalystId ? [assistantAnalystId] : []), ...(projectManagerId ? [projectManagerId] : [])] },
            companySetupOnly: false, role: { in: [...WORKSPACE_WRITE_ROLES] } },
          select: { userId: true, businessRole: true },
        });
        const role = (id: string) => team.find(person => person.userId === id)?.businessRole;
        if (role(leadAnalystId) !== 'BUSINESS_ANALYST' || (assistantAnalystId && role(assistantAnalystId) !== 'BUSINESS_ANALYST')
          || (projectManagerId && role(projectManagerId) !== 'PROJECT_MANAGER')) {
          throw new BadRequestException('Choose eligible analysts and a project manager from this company.');
        }
        const project = await tx.product.create({
          data: { organisationId, name: source.name, description: source.summary || undefined, leadAnalystId, assistantAnalystId, projectManagerId },
          select: { id: true },
        });
        await carryOpportunityContacts(tx, { organisationId, clientId, opportunityId: id }, project.id, source.client.name, source.contacts);
        await tx.clientOpportunity.update({ where: { id }, data: { productId: project.id } });
        await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityId: project.id, entityType: 'Product',
          action: 'OPPORTUNITY_MOVED_TO_WORK', after: { opportunityId: id, clientId, leadAnalystId, assistantAnalystId: assistantAnalystId ?? null, projectManagerId: projectManagerId ?? null, stakeholderCount: source.contacts.length } } });
        await tx.notification.createMany({ data: team.map(person => ({
          organisationId, userId: person.userId, entityType: 'Product', entityId: project.id,
          type: person.businessRole === 'PROJECT_MANAGER' ? 'PROJECT_MANAGER_ASSIGNED' : 'PROJECT_ANALYSIS_ASSIGNED',
          title: person.businessRole === 'PROJECT_MANAGER' ? 'Project assigned to you' : 'Project requirements ready',
          body: source.name,
        })) });
        return { productId: project.id, created: true };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('A project already uses this name. Rename the opportunity before moving it to work.');
      }
      throw error;
    }
  }

  @Post('opportunities')
  async createWithNewClient(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const { organisationId, userId } = await this.membership(req);
    assertCanWrite(req);
    const parsed = newClientOpportunitySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Check the client and opportunity details.');
    const values = clientValues(parsed.data.client);
    try {
      return await this.prisma.$transaction(async tx => {
        const client = await tx.clientDirectoryEntry.create({ data: { organisationId, ...values }, select: clientSelect });
        const { contacts, ...opportunityValues } = parsed.data.opportunity;
        const opportunity = await tx.clientOpportunity.create({
          data: { ...opportunityValues, client: { connect: { organisationId_id: { organisationId, id: client.id } } } },
          select: opportunitySelect,
        });
        await tx.auditLog.createMany({ data: [
          { organisationId, actorUserId: userId, entityId: client.id, entityType: 'ClientDirectoryEntry', action: 'CREATED' },
          { organisationId, actorUserId: userId, entityId: opportunity.id, entityType: 'ClientOpportunity', action: 'CREATED', after: { clientId: client.id } },
        ] });
        if (contacts?.length) await replaceOpportunityContacts(tx, { organisationId, clientId: client.id, opportunityId: opportunity.id }, contacts);
        return { client, opportunity: await tx.clientOpportunity.findUniqueOrThrow({where:{id:opportunity.id},select:opportunitySelect}) };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException('This client already exists. Refresh the overview and select the existing client.');
      }
      throw error;
    }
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
    if (!parsed.success) throw new BadRequestException('Check the opportunity name, summary and contact details.');
    const { contacts, ...values } = parsed.data;
    try {
      return await this.prisma.$transaction(async tx => {
        const opportunity = id
          ? await tx.clientOpportunity.update({ where: { id, clientId, organisationId, AND: [{ productId: null }] }, data: values, select: opportunitySelect })
          : await tx.clientOpportunity.create({ data: { ...values, client: { connect: { organisationId_id: { organisationId, id: clientId } } } }, select: opportunitySelect });
        await tx.auditLog.create({ data: {
          organisationId, actorUserId: userId, entityId: opportunity.id, entityType: 'ClientOpportunity',
          action: id ? 'UPDATED' : 'CREATED', after: { clientId },
        } });
        if (contacts !== undefined) await replaceOpportunityContacts(tx,{ organisationId, clientId, opportunityId: opportunity.id },contacts);
        return contacts === undefined ? opportunity : tx.clientOpportunity.findUniqueOrThrow({ where: { id: opportunity.id }, select: opportunitySelect });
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
    const values = clientValues(parsed.data);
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
