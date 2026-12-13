import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Query,
  Req, StreamableFile, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';
import { feedbackText, opportunityFields, privateOpportunityTemplate, readPrivateOpportunityWorkbook } from './private-opportunity-workbook';

const person = { id: true, user: { select: { name: true, email: true } } } as const;
const eligible = { companySetupOnly: false, role: { not: 'ROLE_ADMIN' as const } };
const ownerPerson = { select: { name: true, email: true } } as const;
const detailSelect = { id: true, title: true, client: true, notes: true, reference: true, ownerUserId: true,
  viewerMemberIds: true, updatedAt: true, owner: ownerPerson,
} as const;
const noteSelect = { id: true, text: true, reference: true, updatedAt: true } as const;
const noteInput = z.object({ text: feedbackText }).strict();
const listInput = z.object({ search: z.string().trim().max(180).optional(), after: z.string().max(100).optional() }).strict();
const shareInput = z.object({ viewers: z.array(z.string().min(1).max(100)).max(50) }).strict();
const upload = FileInterceptor('file', { limits: { fileSize: 3 * 1024 * 1024, files: 1, fields: 0, parts: 2 } });
const unavailable = () => new NotFoundException('Private opportunity unavailable.');
type WorkbookFile = { buffer: Buffer; originalname: string };
type Scope = { organisationId: string; memberId: string; userId: string };
const ownerWhere = ({ organisationId, userId }: Scope) => ({ organisationId, ownerUserId: userId });
const visibleWhere = ({ organisationId, memberId, userId }: Scope): Prisma.PrivateOpportunityWhereInput =>
  ({ organisationId, OR: [{ ownerUserId: userId }, { viewerMemberIds: { has: memberId } }] });
function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestException('Check the private opportunity fields and try again.');
  return parsed.data;
}

@Controller('private-opportunities')
@UseGuards(OrganisationGuard)
export class PrivateOpportunitiesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const scope = await this.scope(req), { search, after } = parse(listInput, query);
    const where = visibleWhere(scope);
    const cursor = after ? await this.prisma.privateOpportunity.findFirst({ where: { ...where, id: after },
      select: { id: true, updatedAt: true } }) : null;
    if (after && !cursor) throw unavailable();
    const rows = await this.prisma.privateOpportunity.findMany({
      where: { AND: [where,
        ...(search ? [{ OR: [{ title: { contains: search, mode: 'insensitive' as const } },
          { client: { contains: search, mode: 'insensitive' as const } }] }] : []),
        ...(cursor ? [{ OR: [{ updatedAt: { lt: cursor.updatedAt } }, { updatedAt: cursor.updatedAt, id: { lt: cursor.id } }] }] : []),
      ] },
      select: { id: true, title: true, client: true, updatedAt: true, ownerUserId: true,
        owner: ownerPerson, _count: { select: { feedback: true } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 31,
    });
    return { rows: rows.slice(0, 30).map(({ ownerUserId, ...row }) => ({ ...row, mine: ownerUserId === scope.userId })),
      next: rows.length > 30 ? rows[29].id : null };
  }

  @Get('shared-status')
  @Header('Cache-Control', 'private, no-store')
  async sharedStatus(@Req() req: AuthenticatedRequest) {
    const { organisationId, memberId, userId } = await this.scope(req);
    const shared = await this.prisma.privateOpportunity.findFirst({
      where: { organisationId, ownerUserId: { not: userId }, viewerMemberIds: { has: memberId } },
      select: { id: true },
    });
    return { available: !!shared };
  }

  @Get('people')
  @Header('Cache-Control', 'private, no-store')
  async people(@Req() req: AuthenticatedRequest) {
    const { organisationId, memberId } = await this.scope(req, true);
    return this.prisma.membership.findMany({ where: { organisationId, id: { not: memberId }, ...eligible }, select: person,
      orderBy: [{ user: { name: 'asc' } }, { id: 'asc' }] });
  }

  @Get('template')
  @Header('Cache-Control', 'private, no-store')
  async template(@Req() req: AuthenticatedRequest) {
    await this.scope(req, true);
    return new StreamableFile(await privateOpportunityTemplate(), {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="Private-opportunities.xlsx"',
    });
  }

  @Post('import/preview')
  @UseInterceptors(upload)
  @Header('Cache-Control', 'private, no-store')
  async preview(@Req() req: AuthenticatedRequest, @UploadedFile() file: WorkbookFile | undefined) {
    const scope = await this.scope(req, true);
    return this.plan(this.prisma, scope, await this.readUpload(file));
  }

  @Post('import')
  @UseInterceptors(upload)
  @Header('Cache-Control', 'private, no-store')
  async import(@Req() req: AuthenticatedRequest, @UploadedFile() file: WorkbookFile | undefined) {
    const scope = await this.scope(req, true), batch = await this.readUpload(file);
    return this.prisma.$transaction(async tx => {
      const plan = await this.plan(tx, scope, batch);
      if (plan.issues.length) throw new BadRequestException('The workbook has errors. Preview it again before importing.');
      const ids = new Map(plan.existing.map(record => [record.reference, record.id]));
      for (const { reference, ...fields } of batch.opportunities) {
        const record = await tx.privateOpportunity.upsert({
          where: { organisationId_ownerUserId_reference: { ...ownerWhere(scope), reference } },
          create: { ...ownerWhere(scope), reference, ...fields }, update: fields, select: { id: true },
        });
        ids.set(reference, record.id);
      }
      const touched = new Set<string>();
      for (const row of batch.feedback) {
        const opportunityId = ids.get(row.opportunityRef)!;
        await tx.privateOpportunityFeedback.upsert({
          where: { opportunityId_reference: { opportunityId, reference: row.reference } },
          create: { opportunityId, reference: row.reference, text: row.text }, update: { text: row.text },
        });
        touched.add(opportunityId);
      }
      if (touched.size) await tx.privateOpportunity.updateMany({ where: { ...ownerWhere(scope), id: { in: [...touched] } }, data: { updatedAt: new Date() } });
      return { opportunities: batch.opportunities.length, feedback: batch.feedback.length };
    }, { timeout: 15000 });
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  async create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const scope = await this.scope(req, true);
    return this.prisma.privateOpportunity.create({ data: {
      ...ownerWhere(scope), reference: 'OPP-' + randomUUID().toUpperCase(), ...parse(opportunityFields, body),
    }, select: { id: true } });
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  async detail(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    const scope = await this.scope(req);
    const row = await this.prisma.privateOpportunity.findFirst({
      where: { ...visibleWhere(scope), id }, select: { ...detailSelect, feedback: { select: noteSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } },
    });
    if (!row) throw unavailable();
    const { viewerMemberIds, ownerUserId, ...detail } = row;
    const mine = ownerUserId === scope.userId;
    return { ...detail, mine, ...(mine ? { viewers: viewerMemberIds } : {}) };
  }

  @Patch(':id')
  @Header('Cache-Control', 'private, no-store')
  async update(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = await this.scope(req, true);
    const result = await this.prisma.privateOpportunity.updateMany({
      where: { ...ownerWhere(scope), id }, data: parse(opportunityFields, body),
    });
    if (!result.count) throw unavailable();
    return { id };
  }

  @Patch(':id/viewers')
  @Header('Cache-Control', 'private, no-store')
  async share(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = await this.scope(req, true);
    const viewers = [...new Set(parse(shareInput, body).viewers)].filter(id => id !== scope.memberId);
    return this.prisma.$transaction(async tx => {
      const owned = await tx.privateOpportunity.findFirst({ where: { ...ownerWhere(scope), id }, select: { id: true } });
      if (!owned) throw unavailable();
      if (viewers.length && await tx.membership.count({ where: { ...eligible, organisationId: scope.organisationId, id: { in: viewers } } }) !== viewers.length) {
        throw new BadRequestException('Choose current members of this workspace.');
      }
      await tx.privateOpportunity.update({ where: { id }, data: { viewerMemberIds: viewers } });
      return { id };
    });
  }

  @Post(':id/feedback')
  @Header('Cache-Control', 'private, no-store')
  async addFeedback(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.writeNote(await this.scope(req, true), id, parse(noteInput, body).text);
  }

  @Patch(':id/feedback/:noteId')
  @Header('Cache-Control', 'private, no-store')
  async editFeedback(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Param('noteId') noteId: string, @Body() body: unknown) {
    return this.writeNote(await this.scope(req, true), id, parse(noteInput, body).text, noteId);
  }

  private async writeNote(scope: Scope, id: string, text: string, noteId?: string) {
    return this.prisma.$transaction(async tx => {
      const result = await tx.privateOpportunity.updateMany({ where: { ...ownerWhere(scope), id }, data: { updatedAt: new Date() } });
      if (!result.count) throw unavailable();
      if (!noteId) return tx.privateOpportunityFeedback.create({
        data: { opportunityId: id, text, reference: 'FB-' + randomUUID().toUpperCase() }, select: noteSelect,
      });
      const { count } = await tx.privateOpportunityFeedback.updateMany({ where: { id: noteId, opportunityId: id }, data: { text } });
      if (!count) throw unavailable();
      return { id: noteId };
    });
  }

  private async scope(req: AuthenticatedRequest, owner = false): Promise<Scope> {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    if (owner) {
      assertCanWrite(req);
      if (businessRole !== 'BUSINESS_ANALYST') throw new ForbiddenException('Only business analysts can manage private opportunities.');
    }
    const member = await this.prisma.membership.findFirst({
      where: { organisationId, userId, ...eligible, organisation: { isPersonal: false } }, select: { id: true },
    });
    if (!member) throw new ForbiddenException('Private opportunities are available to company workspace members.');
    return { organisationId, memberId: member.id, userId };
  }

  private readUpload(file: WorkbookFile | undefined) {
    if (!file?.buffer?.length || !file.originalname.toLowerCase().endsWith('.xlsx')) {
      throw new BadRequestException('Choose an Excel workbook (.xlsx) up to 3 MB.');
    }
    return readPrivateOpportunityWorkbook(file.buffer);
  }

  private async plan(db: Prisma.TransactionClient, scope: Scope, batch: Awaited<ReturnType<typeof readPrivateOpportunityWorkbook>>) {
    const refs = [...new Set([...batch.opportunities.map(row => row.reference), ...batch.feedback.map(row => row.opportunityRef)])];
    const existing = refs.length ? await db.privateOpportunity.findMany({
      where: { ...ownerWhere(scope), reference: { in: refs } }, select: { id: true, reference: true, viewerMemberIds: true },
    }) : [];
    const available = new Set([...existing.map(item => item.reference), ...batch.opportunities.map(item => item.reference)]);
    const issues = [...batch.issues];
    for (const row of batch.feedback) if (!available.has(row.opportunityRef)) issues.push({
      sheet: 'Feedback', row: row.row, column: 'Opportunity reference',
      message: 'Use a reference from the Opportunities sheet or a private opportunity you own.',
    });
    return { issues, opportunities: batch.opportunities.length, feedback: batch.feedback.length,
      existing: existing.map(({ id, reference }) => ({ id, reference })),
      sharedUpdates: existing.filter(item => item.viewerMemberIds.length).length };
  }
}
