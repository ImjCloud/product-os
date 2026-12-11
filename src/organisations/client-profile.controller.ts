import { BadRequestException, Body, Controller, ForbiddenException, Get, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { OrganisationGuard, AuthenticatedRequest } from '../auth/organisation.guard';

const editFunctions = new Set(['CEO', 'CIO', 'EXECUTIVE', 'BUSINESS_ANALYST']);
const emailSchema = z.union([z.literal(''), z.string().email().max(254)]);
const websiteSchema = z.union([z.literal(''), z.string().url().max(500).refine(url => url.startsWith('https://') || url.startsWith('http://'), 'Use an http(s) website.')]);
const dateSchema = z.union([z.literal(''), z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]);
const editSchema = z.object({
  contactName: z.string().trim().max(180).optional(),
  email: emailSchema.optional(),
  phone: z.string().trim().max(40).optional(),
  website: websiteSchema.optional(),
  relationshipStartedAt: dateSchema.optional(),
  notes: z.string().trim().max(5000).optional(),
}).strict().refine(data => Object.keys(data).length > 0, 'Provide at least one field.');

@Controller('organisations/:organisationId/client-profile')
@UseGuards(OrganisationGuard)
export class ClientProfileController {
  constructor(private readonly prisma: PrismaService) {}

  private async check(req: AuthenticatedRequest, id: string) {
    const selected = req.organisationMembership!;
    if (selected.organisationId !== id) throw new ForbiddenException('Organisation access denied.');
    const membership = await this.prisma.membership.findUnique({
      where: { organisationId_userId: { organisationId: id, userId: selected.userId } },
      select: { businessRole: true },
    });
    if (!membership?.businessRole || !editFunctions.has(membership.businessRole)) {
      throw new ForbiddenException('Business Analyst or Executive access is required for client records.');
    }
  }

  @Get()
  async detail(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string) {
    await this.check(req, id);
    return this.prisma.clientProfile.findUnique({ where: { organisationId: id } });
  }

  @Patch()
  async update(@Req() req: AuthenticatedRequest, @Param('organisationId') id: string, @Body() body: unknown) {
    await this.check(req, id);
    const parsed = editSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const data = parsed.data;
    let startedAt: Date | null | undefined;
    if (data.relationshipStartedAt !== undefined) {
      if (!data.relationshipStartedAt) startedAt = null;
      else {
        startedAt = new Date(data.relationshipStartedAt + 'T00:00:00.000Z');
        if (Number.isNaN(startedAt.getTime()) || startedAt.toISOString().slice(0, 10) !== data.relationshipStartedAt) {
          throw new BadRequestException('Choose a valid relationship start date.');
        }
      }
    }
    const { relationshipStartedAt: _ignored, ...rest } = data;
    return this.prisma.$transaction(async tx => {
      const before = await tx.clientProfile.findUnique({ where: { organisationId: id } });
      const values = { ...rest, ...(startedAt === undefined ? {} : { relationshipStartedAt: startedAt }) };
      const result = await tx.clientProfile.upsert({
        where: { organisationId: id },
        create: { organisationId: id, ...values },
        update: values,
      });
      await tx.auditLog.create({ data: {
        organisationId: id,
        actorUserId: req.organisationMembership!.userId,
        entityType: 'ClientProfile',
        entityId: id,
        action: before ? 'UPDATED' : 'CREATED',
        before: before as unknown as Prisma.InputJsonValue || undefined,
        after: result as unknown as Prisma.InputJsonValue,
      } });
      return result;
    });
  }
}
