import { Injectable } from '@nestjs/common';
import { Prisma, Notification } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { ACKNOWLEDGEMENT_TYPES, isProjectWideAlert, needsAcknowledgement, projectAlertMemberships } from '../notifications/project-alerts';
import { resolveNotificationTarget, visibleNotificationSql } from '../notifications/notification-access';
import { EmailPayload, EmailSendError, IMPORTANT_NOTIFICATION_TYPES, NotificationEmailService, notificationEmail } from './notification-email';

const MAX_ATTEMPTS = 5;
const MAX_AGE_MS = 23 * 3600_000; // Resend retains idempotency keys for 24h; stay within that window.
type DeliveryResult = { ready: boolean; queued: number; accepted: number; skipped: number; failed: number; retried: number };

@Injectable()
export class NotificationDeliveryService {
  constructor(private readonly prisma: PrismaService, private readonly email: NotificationEmailService) {}

  async dispatch(organisationId?: string, limit = 3): Promise<DeliveryResult> {
    const result: DeliveryResult = { ready: Boolean(this.email.configuration()), queued: 0, accepted: 0, skipped: 0, failed: 0, retried: 0 };
    if (!result.ready) return result;
    const started = Date.now();
    const scope = organisationId ? Prisma.sql`AND n."organisationId" = ${organisationId}` : Prisma.empty;
    result.queued = await this.queueEligible(scope, started);

    for (let index = 0; index < Math.max(1, Math.min(10, limit)) && Date.now() - started < 25_000; index++) {
      const leaseToken = randomUUID();
      const now = new Date();
      const job = await this.claimNext(scope, now, leaseToken);
      if (!job) break;
      const finish = async (data: Prisma.NotificationDeliveryUpdateManyMutationInput) => this.prisma.notificationDelivery.updateMany({ where: { id: job.id, leaseToken }, data: { ...data, leaseUntil: null, leaseToken: null } });
      if (job.attempts > MAX_ATTEMPTS || now.getTime() - job.createdAt.getTime() >= MAX_AGE_MS) {
        await finish({ status: 'FAILED', lastErrorCode: 'DELIVERY_EXPIRED' }); result.failed++; continue;
      }
      const n = job.notification;
      const current = await this.eligibleRecipient(n);
      if (!current) { await finish({ status: 'SKIPPED', lastErrorCode: 'NO_LONGER_ELIGIBLE' }); result.skipped++; continue; }
      const config = this.email.configuration();
      if (!config) { await finish({ status: 'PENDING', nextAttemptAt: new Date(Date.now() + 60_000), lastErrorCode: 'EMAIL_NOT_CONFIGURED' }); break; }
      let payload = job.payload as EmailPayload | null;
      if (payload && (payload.to?.length !== 1 || payload.to[0] !== current.email)) { await finish({ status: 'SKIPPED', lastErrorCode: 'RECIPIENT_CHANGED' }); result.skipped++; continue; }
      if (!payload) {
        payload = notificationEmail(config, current.email, n.organisationId, n.id);
        const frozen = await this.prisma.notificationDelivery.updateMany({ where: { id: job.id, leaseToken }, data: { payload: payload as unknown as Prisma.InputJsonValue } });
        if (!frozen.count) continue;
      }
      try {
        const providerId = await this.email.send(payload, 'notification/' + job.id);
        await finish({ status: 'SENT', sentAt: new Date(), providerId, lastErrorCode: null }); result.accepted++;
      } catch (error) {
        const failure = error instanceof EmailSendError ? error : new EmailSendError('PROVIDER_UNAVAILABLE', true);
        const retry = failure.retryable && job.attempts < MAX_ATTEMPTS;
        await finish({ status: retry ? 'PENDING' : 'FAILED', nextAttemptAt: new Date(Date.now() + Math.max(failure.retryAfterSeconds, Math.min(3600, 60 * 2 ** (job.attempts - 1))) * 1000), lastErrorCode: failure.code });
        if (retry) result.retried++; else result.failed++;
        if (failure.code === 'PROVIDER_RATE_LIMIT') break;
      }
    }
    return result;
  }

  private async queueEligible(scope: Prisma.Sql, started: number) {
    const candidates = await this.prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT n.id FROM "Notification" n
      JOIN "NotificationPreference" p ON p."organisationId" = n."organisationId" AND p."userId" = n."userId" AND p."emailEnabled" = true
      JOIN "User" u ON u.id = n."userId" AND u."emailVerifiedAt" IS NOT NULL
      JOIN "Membership" m ON m."organisationId" = n."organisationId" AND m."userId" = n."userId"
      LEFT JOIN "NotificationDelivery" d ON d."notificationId" = n.id
      WHERE d.id IS NULL AND n."acknowledgedAt" IS NULL
        AND (n."readAt" IS NULL OR n.type IN (${Prisma.join(ACKNOWLEDGEMENT_TYPES)}))
        AND NOT m."companySetupOnly" AND m.role <> 'ROLE_ADMIN' AND n."createdAt" >= p."updatedAt"
        AND n."createdAt" >= (${new Date(started - 24 * 3600_000).toISOString()}::timestamptz AT TIME ZONE 'UTC')
        AND n.type IN (${Prisma.join(IMPORTANT_NOTIFICATION_TYPES)}) ${scope}
      ORDER BY n."createdAt", n.id LIMIT 100
    `);
    if (!candidates.length) return 0;
    return (await this.prisma.notificationDelivery.createMany({ data: candidates.map(row => ({ notificationId: row.id, createdAt: new Date(started), nextAttemptAt: new Date(started) })), skipDuplicates: true })).count;
  }

  private claimNext(scope: Prisma.Sql, now: Date, leaseToken: string) {
    return this.prisma.$transaction(async tx => {
      const [row] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT d.id FROM "NotificationDelivery" d JOIN "Notification" n ON n.id = d."notificationId"
        WHERE ((d.status = 'PENDING' AND d."nextAttemptAt" <= (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'))
          OR (d.status = 'PROCESSING' AND d."leaseUntil" < (${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'))) ${scope}
        ORDER BY d."createdAt", d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
      `);
      if (!row) return null;
      return tx.notificationDelivery.update({ where: { id: row.id }, data: { status: 'PROCESSING', attempts: { increment: 1 }, leaseToken, leaseUntil: new Date(now.getTime() + 60_000) }, include: { notification: true } });
    });
  }

  private eligibleRecipient(n: Notification) {
    return this.prisma.$transaction(async tx => {
      const member = await tx.membership.findUnique({ where: { organisationId_userId: { organisationId: n.organisationId, userId: n.userId } }, select: { userId: true, role: true, businessRole: true, companySetupOnly: true } });
      const preference = await tx.notificationPreference.findUnique({ where: { organisationId_userId: { organisationId: n.organisationId, userId: n.userId } } });
      const user = await tx.user.findUnique({ where: { id: n.userId }, select: { email: true, emailVerifiedAt: true } });
      if (!member || member.companySetupOnly || member.role === 'ROLE_ADMIN' || !preference?.emailEnabled || !user?.emailVerifiedAt || n.createdAt < preference.updatedAt) return null;
      const [visible] = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT n.id FROM "Notification" n WHERE n.id = ${n.id} AND n."acknowledgedAt" IS NULL
        AND (n."readAt" IS NULL OR ${needsAcknowledgement(n.type)}) AND ${visibleNotificationSql(n.organisationId, n.userId)}
      `);
      if (!visible || !(IMPORTANT_NOTIFICATION_TYPES as readonly string[]).includes(n.type)) return null;
      const target = await resolveNotificationTarget(tx, n.organisationId, n.userId, n.entityType, n.entityId);
      if (!target) return null;
      if (isProjectWideAlert(n.type) || n.type === 'PROJECT_MANAGER_ASSIGNED' || n.type === 'TASK_BLOCKER_ESCALATED' || n.type === 'TASK_REVIEW_REQUESTED') {
        const project = await tx.product.findFirst({ where: { id: target.productId, organisationId: n.organisationId, archivedAt: null }, select: { projectManagerId: true, leadAnalystId: true, assistantAnalystId: true } });
        if (!project) return null;
        if (isProjectWideAlert(n.type)) {
          const teammate = await tx.membership.findFirst({ where: { ...projectAlertMemberships(n.organisationId, target.productId, project.projectManagerId, [project.leadAnalystId, project.assistantAnalystId].filter((id): id is string => !!id)), userId: n.userId }, select: { id: true } });
          if (!teammate) return null;
        } else if (member.businessRole !== 'PROJECT_MANAGER' || project.projectManagerId !== n.userId) return null;
      }
      if (n.type === 'ACTION_ASSIGNED' || n.type === 'TASK_REVIEW_RETURNED' || n.type === 'TASK_REVIEW_APPROVED' || n.type === 'TASK_BLOCKER_ESCALATED') {
        if (target.entityType !== 'ActionItem') return null;
        const task = await tx.actionItem.findFirst({ where: { id: target.entityId, organisationId: n.organisationId, productId: target.productId }, select: { assigneeId: true, status: true } });
        if (!task || (n.type === 'TASK_BLOCKER_ESCALATED' ? task.status !== 'BLOCKED' : task.assigneeId !== n.userId)) return null;
      }
      if (n.type === 'TASK_REVIEW_REQUESTED' || n.type === 'APPROVAL_ASSIGNED') {
        const awaiting = await tx.approvalRequest.findFirst({
          where: { organisationId: n.organisationId, productId: target.productId, approverUserId: n.userId, status: 'PENDING',
            ...(n.type === 'TASK_REVIEW_REQUESTED' ? { targetType: 'TASK_COMPLETION', targetId: target.entityId } : { id: target.entityId }) },
          select: { id: true },
        });
        if (!awaiting) return null;
      }
      if (n.type === 'CONVERSATION_REPLY' && n.entityId) {
        const participant = await tx.conversationParticipant.findUnique({ where: { conversationId_userId: { conversationId: n.entityId, userId: n.userId } } });
        if (!participant?.following) return null;
      }
      return user;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }
}
