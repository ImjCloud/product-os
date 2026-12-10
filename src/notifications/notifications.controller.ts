import { Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { Prisma, Notification } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { IMPORTANT_NOTIFICATION_TYPES } from '../notification-delivery/notification-email';
import { notificationPage, NOTIFICATION_TARGET_TYPES, resolveNotificationTarget, visibleNotificationSql } from './notification-access';

export const inboxQuerySchema = z.object({ page: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine(value => value <= 100000).default('1') }).strict();
// Only the source workflow may create an event that can trigger an important email.
const reservedEventTypes = new Set<string>(IMPORTANT_NOTIFICATION_TYPES);
const createSchema = z.object({
  userId: z.string().trim().min(1).max(100),
  type: z.string().trim().min(1).max(60).refine(value => !reservedEventTypes.has(value.toUpperCase()), 'This notification type is reserved for workspace events.').default('GENERAL'),
  title: z.string().trim().min(1).max(180), body: z.string().trim().min(1).max(2000),
  entityType: z.string().trim().min(1).max(80).nullable().optional(), entityId: z.string().trim().min(1).max(100).nullable().optional(),
}).strict().refine(value => Boolean(value.entityType) === Boolean(value.entityId), 'Provide both entityType and entityId for a linked notification.');

@Controller('notifications')
@UseGuards(OrganisationGuard)
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest) {
    const { organisationId, userId } = req.organisationMembership!;
    return this.prisma.$transaction(async tx => (await notificationPage(tx, organisationId, userId, 1, 100)).notifications, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Get('inbox')
  async inbox(@Req() req: AuthenticatedRequest, @Query() query: unknown = {}) {
    const parsed = inboxQuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { organisationId, userId } = req.organisationMembership!;
    return this.prisma.$transaction(tx => notificationPage(tx, organisationId, userId, parsed.data.page), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Get(':notificationId/target')
  async target(@Req() req: AuthenticatedRequest, @Param('notificationId') id: string) {
    const { organisationId, userId } = req.organisationMembership!;
    return this.prisma.$transaction(async tx => {
      const [item] = await tx.$queryRaw<Notification[]>(Prisma.sql`SELECT n.* FROM "Notification" n WHERE n.id = ${id} AND ${visibleNotificationSql(organisationId, userId)}`);
      if (!item) throw new NotFoundException('The linked record is no longer available.');
      const target = await resolveNotificationTarget(tx, organisationId, userId, item.entityType, item.entityId);
      if (item.entityType && (NOTIFICATION_TARGET_TYPES as readonly string[]).includes(item.entityType) && !target) throw new NotFoundException('The linked record is no longer available.');
      return { available: Boolean(target), target };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Patch(':notificationId/read')
  async markRead(@Req() req: AuthenticatedRequest, @Param('notificationId') id: string) {
    const { organisationId, userId } = req.organisationMembership!;
    const [item] = await this.prisma.$queryRaw<Notification[]>(Prisma.sql`
      UPDATE "Notification" n SET "readAt" = COALESCE(n."readAt", CURRENT_TIMESTAMP)
      WHERE n.id = ${id} AND ${visibleNotificationSql(organisationId, userId)} RETURNING n.*
    `);
    if (!item) throw new NotFoundException('Notification not found.');
    return item;
  }

  @Post('read-all')
  async readAll(@Req() req: AuthenticatedRequest) {
    const { organisationId, userId } = req.organisationMembership!;
    const updated = await this.prisma.$executeRaw(Prisma.sql`UPDATE "Notification" n SET "readAt" = CURRENT_TIMESTAMP WHERE n."readAt" IS NULL AND ${visibleNotificationSql(organisationId, userId)}`);
    return { updated };
  }

  @Post()
  async create(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    assertCanWrite(req);
    const { organisationId, userId } = req.organisationMembership!;
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const data = parsed.data;
    return this.prisma.$transaction(async tx => {
      const member = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId, userId: data.userId } }, select: { userId: true } });
      if (!member) throw new BadRequestException('Recipient must belong to this organisation.');
      if (data.entityType && (NOTIFICATION_TARGET_TYPES as readonly string[]).includes(data.entityType)) {
        const source = await resolveNotificationTarget(tx, organisationId, userId, data.entityType, data.entityId!);
        const destination = source && await resolveNotificationTarget(tx, organisationId, data.userId, data.entityType, data.entityId!);
        if (!source || !destination) throw new BadRequestException('The linked record must be available to both you and the recipient.');
      }
      return tx.notification.create({ data: { ...data, organisationId } });
    });
  }
}
