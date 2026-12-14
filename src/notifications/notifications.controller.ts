import { DOCUMENT_VERSION_ALERT } from '../project-documents/project-document-access';
import { Body, Controller, Get, Header, NotFoundException, Param, Patch, Post, Query, ForbiddenException, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { Prisma, Notification } from '@prisma/client';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { ACKNOWLEDGEMENT_TYPES, needsAcknowledgement } from './project-alerts';
import { IMPORTANT_NOTIFICATION_TYPES } from '../notification-delivery/notification-email';
import { notificationPage, NOTIFICATION_TARGET_TYPES, resolveNotificationTarget, visibleNotificationSql } from './notification-access';

export const inboxQuerySchema = z.object({ page: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine(value => value <= 100000).default('1') }).strict();
// Only the source workflow may create an event that can trigger an important email.
const reservedEventTypes = new Set<string>([...IMPORTANT_NOTIFICATION_TYPES, 'PROJECT_ANALYSIS_ASSIGNED', DOCUMENT_VERSION_ALERT]);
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

  @Get('task-updates')
  @Header('Cache-Control', 'private, no-store')
  async taskUpdates(@Req() req: AuthenticatedRequest, @Query('since') since?: string) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    const now = new Date();
    if (since === undefined) return { since: now.toISOString(), items: [] };
    const value = z.string().datetime().safeParse(since);
    if (!value.success) throw new BadRequestException('Invalid task updates timestamp.');
    const start = new Date(Math.max(new Date(value.data).getTime(), now.getTime() - 60 * 60 * 1000));
    const items = await this.prisma.$queryRaw<{ id:string; type:string; body:string }[]>`
      SELECT n.id, n.type, n.body
      FROM "Notification" n
      JOIN "ActionItem" a ON a.id = n."entityId" AND a."organisationId" = ${organisationId} AND a.visibility = 'SHARED'
      JOIN "Product" p ON p.id = a."productId" AND p."organisationId" = ${organisationId} AND p."archivedAt" IS NULL
      WHERE n."organisationId" = ${organisationId} AND n."userId" = ${userId}
        AND n."entityType" = 'ActionItem' AND n."readAt" IS NULL AND n."createdAt" >= ${start} AND a.status <> 'DONE'
        AND (
          (n.type = 'ACTION_ASSIGNED' AND a."assigneeId" = ${userId}) OR
          (${businessRole === 'PROJECT_MANAGER'} AND n.type = 'TASK_REVIEW_REQUESTED' AND p."projectManagerId" = ${userId} AND EXISTS (
            SELECT 1 FROM "ApprovalRequest" r WHERE r."organisationId" = ${organisationId} AND r."productId" = a."productId"
            AND r."targetType" = 'TASK_COMPLETION' AND r."targetId" = a.id AND r.status = 'PENDING'
            AND r."approverUserId" = ${userId} AND r."requesterUserId" = a."assigneeId"
            AND r."createdAt" <= n."createdAt"
          ))
        )
      ORDER BY n."createdAt" DESC, n.id DESC LIMIT 25
    `;
    return { since, items };
  }

  @Get(':notificationId/target')
  async target(@Req() req: AuthenticatedRequest, @Param('notificationId') id: string) {
    const { organisationId, userId } = req.organisationMembership!;
    return this.prisma.$transaction(async tx => {
      const [item] = await tx.$queryRaw<Notification[]>(Prisma.sql`SELECT n.* FROM "Notification" n WHERE n.id = ${id} AND ${visibleNotificationSql(organisationId, userId)}`);
      if (!item) throw new NotFoundException('The linked record is no longer available.');
      const target = await resolveNotificationTarget(tx, organisationId, userId, item.entityType, item.entityId);
      if (item.entityType && (NOTIFICATION_TARGET_TYPES as readonly string[]).includes(item.entityType) && !target) throw new NotFoundException('The linked record is no longer available.');
      return { available: Boolean(target), target, acknowledgementNeeded: needsAcknowledgement(item.type) && !item.acknowledgedAt };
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

  @Get('projects/:productId/acknowledgements')
  async projectAcknowledgements(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId, userId, businessRole } = req.organisationMembership!;
    if (businessRole !== 'PROJECT_MANAGER') throw new ForbiddenException('Only the assigned project manager can view project acknowledgements.');
    return this.prisma.$transaction(async tx => {
      const project = await tx.product.findFirst({
        where: { id: productId, organisationId, archivedAt: null, projectManagerId: userId }, select: { id: true },
      });
      if (!project) throw new ForbiddenException('Only the assigned project manager can view project acknowledgements.');
      return tx.$queryRaw(Prisma.sql`
        SELECT n.id, n.title, COALESCE(u.name, 'Team member') AS "recipientName",
          n."createdAt", n."acknowledgedAt", d.status AS "emailStatus"
        FROM "Notification" n JOIN "User" u ON u.id = n."userId"
        JOIN "Membership" m ON m."organisationId" = n."organisationId" AND m."userId" = n."userId"
        LEFT JOIN "NotificationDelivery" d ON d."notificationId" = n.id
        WHERE n."organisationId" = ${organisationId} AND n.type IN (${Prisma.join(ACKNOWLEDGEMENT_TYPES)})
          AND NOT m."companySetupOnly" AND m.role <> 'ROLE_ADMIN'
          AND ((n."entityType" = 'Product' AND n."entityId" = ${productId})
            OR (n."entityType" = 'ActionItem' AND EXISTS (
              SELECT 1 FROM "ActionItem" a WHERE a.id = n."entityId"
                AND a."organisationId" = ${organisationId} AND a."productId" = ${productId} AND a.visibility = 'SHARED'
            )))
        ORDER BY n."createdAt" DESC, n.id DESC LIMIT 25
      `);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Patch(':notificationId/acknowledge')
  async acknowledge(@Req() req: AuthenticatedRequest, @Param('notificationId') id: string) {
    const { organisationId, userId } = req.organisationMembership!;
    const [item] = await this.prisma.$queryRaw<Notification[]>(Prisma.sql`
      UPDATE "Notification" n SET "readAt" = COALESCE(n."readAt", CURRENT_TIMESTAMP),
        "acknowledgedAt" = COALESCE(n."acknowledgedAt", CURRENT_TIMESTAMP)
      WHERE n.id = ${id} AND n.type IN (${Prisma.join(ACKNOWLEDGEMENT_TYPES)})
        AND ${visibleNotificationSql(organisationId, userId)} RETURNING n.*
    `);
    if (!item) throw new NotFoundException('Acknowledgement is not available for this notification.');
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
