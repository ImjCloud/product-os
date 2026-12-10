import { BadRequestException, Body, Controller, Get, HttpException, Injectable, Patch, Post, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { createHmac, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { NotificationEmailService } from './notification-email';

const settingsSchema = z.object({ emailEnabled: z.boolean() }).strict();
const codeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Enter the six-digit code from your email.') }).strict();
const emptySchema = z.object({}).strict();
const FIFTEEN_MINUTES = 15 * 60_000;
export function verificationHash(userId: string, email: string, code: string) {
  return createHmac('sha256', process.env.JWT_SECRET || '').update('notification-email-verification\n' + userId + '\n' + email + '\n' + code).digest('hex');
}

@Injectable()
export class NotificationSettingsService {
  constructor(private readonly prisma: PrismaService, private readonly email: NotificationEmailService) {}

  async read(organisationId: string, userId: string) {
    const [user, preference, verification, pending, failed, last] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } }),
      this.prisma.notificationPreference.findUnique({ where: { organisationId_userId: { organisationId, userId } } }),
      this.prisma.notificationEmailVerification.findUnique({ where: { userId } }),
      this.prisma.notificationDelivery.count({ where: { notification: { organisationId, userId }, status: { in: ['PENDING', 'PROCESSING'] } } }),
      this.prisma.notificationDelivery.count({ where: { notification: { organisationId, userId }, status: 'FAILED' } }),
      this.prisma.notificationDelivery.findFirst({ where: { notification: { organisationId, userId }, status: 'SENT' }, orderBy: { sentAt: 'desc' }, select: { sentAt: true } }),
    ]);
    const now = Date.now();
    const retryAfterSeconds = verification ? Math.max(0, Math.ceil(((verification.requestCount >= 3 && verification.windowStartedAt.getTime() + 3600_000 > now ? verification.windowStartedAt.getTime() + 3600_000 : verification.requestedAt.getTime() + 60_000) - now) / 1000)) : 0;
    return { emailEnabled: preference?.emailEnabled ?? false, emailVerified: Boolean(user.emailVerifiedAt), emailAddress: user.email, emailAvailable: Boolean(this.email.configuration()), verificationPending: Boolean(!user.emailVerifiedAt && verification && verification.expiresAt.getTime() > now && verification.failedAttempts < 5), retryAfterSeconds, delivery: { pending, failed, lastSentAt: last?.sentAt ?? null } };
  }
}

@Controller('notification-settings')
@UseGuards(OrganisationGuard)
export class NotificationSettingsController {
  constructor(private readonly prisma: PrismaService, private readonly email: NotificationEmailService, private readonly settings: NotificationSettingsService) {}

  @Get()
  get(@Req() req: AuthenticatedRequest) { const { organisationId, userId } = req.organisationMembership!; return this.settings.read(organisationId, userId); }

  @Patch()
  async update(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = settingsSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { organisationId, userId } = req.organisationMembership!;
    await this.prisma.$transaction(async tx => {
      // A row lock serializes preference changes and verification without an in-memory limiter.
      await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { emailVerifiedAt: true } });
      if (parsed.data.emailEnabled && !this.email.configuration()) throw new ServiceUnavailableException('Email delivery is not configured yet.');
      if (parsed.data.emailEnabled && !user.emailVerifiedAt) throw new BadRequestException('Verify your email address before enabling email updates.');
      const before = await tx.notificationPreference.findUnique({ where: { organisationId_userId: { organisationId, userId } } });
      if ((before?.emailEnabled ?? false) === parsed.data.emailEnabled) return;
      const after = await tx.notificationPreference.upsert({ where: { organisationId_userId: { organisationId, userId } }, create: { organisationId, userId, emailEnabled: parsed.data.emailEnabled }, update: parsed.data });
      if (!after.emailEnabled) await tx.notificationDelivery.updateMany({ where: { notification: { organisationId, userId }, status: 'PENDING' }, data: { status: 'SKIPPED', lastErrorCode: 'OPTED_OUT' } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'NotificationPreference', entityId: after.id, action: 'UPDATED', after: { emailEnabled: after.emailEnabled } } });
    });
    return this.settings.read(organisationId, userId);
  }

  @Post('verify-request')
  async requestVerification(@Req() req: AuthenticatedRequest, @Body() body: unknown = {}) {
    if (!emptySchema.safeParse(body ?? {}).success) throw new BadRequestException('This request does not accept an email address or other fields.');
    const config = this.email.configuration(); if (!config) throw new ServiceUnavailableException('Email delivery is not configured yet.');
    const { userId } = req.organisationMembership!;
    const code = randomInt(0, 1000000).toString().padStart(6, '0');
    const now = new Date();
    const prepared = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
      if (user.emailVerifiedAt) throw new BadRequestException('Your email address is already verified.');
      const previous = await tx.notificationEmailVerification.findUnique({ where: { userId } });
      const sameWindow = previous && previous.windowStartedAt.getTime() + 3600_000 > now.getTime();
      if (previous && (now.getTime() - previous.requestedAt.getTime() < 60_000 || (sameWindow && previous.requestCount >= 3))) throw new HttpException('Please wait before requesting another verification email.', 429);
      const codeHash = verificationHash(userId, user.email, code);
      const data = { codeHash, expiresAt: new Date(now.getTime() + FIFTEEN_MINUTES), requestedAt: now, windowStartedAt: sameWindow ? previous.windowStartedAt : now, requestCount: sameWindow ? previous.requestCount + 1 : 1, failedAttempts: 0 };
      await tx.notificationEmailVerification.upsert({ where: { userId }, create: { userId, ...data }, update: data });
      return { email: user.email, codeHash };
    });
    try {
      await this.email.send({ from: config.from, to: [prepared.email], subject: 'Verify your Product OS notification email', text: 'Your Product OS verification code is ' + code + '.\n\nEnter this code in Product OS to verify your email address. It expires in 15 minutes. Email notifications stay off until you enable them.\n\nIf you did not request this code, you can ignore this email.' }, 'verification/' + randomUUID());
    } catch {
      await this.prisma.notificationEmailVerification.updateMany({ where: { userId, codeHash: prepared.codeHash }, data: { expiresAt: now } });
      throw new ServiceUnavailableException('The verification email could not be accepted. Please try again later.');
    }
    return { sent: true, expiresInSeconds: FIFTEEN_MINUTES / 1000, retryAfterSeconds: 60 };
  }

  @Post('verify')
  async verify(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = codeSchema.safeParse(body); if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const { organisationId, userId } = req.organisationMembership!;
    const result = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT 1 FROM "User" WHERE id = ${userId} FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
      if (user.emailVerifiedAt) return true;
      const record = await tx.notificationEmailVerification.findUnique({ where: { userId } });
      if (!record || record.expiresAt.getTime() <= Date.now() || record.failedAttempts >= 5) return false;
      const actual = Buffer.from(verificationHash(userId, user.email, parsed.data.code), 'hex');
      const expected = Buffer.from(record.codeHash, 'hex');
      if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
        await tx.notificationEmailVerification.update({ where: { userId }, data: { failedAttempts: { increment: 1 } } });
        return false; // Commit the failed attempt before returning the error outside the transaction.
      }
      await tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
      await tx.notificationEmailVerification.delete({ where: { userId } });
      await tx.auditLog.create({ data: { organisationId, actorUserId: userId, entityType: 'User', entityId: userId, action: 'NOTIFICATION_EMAIL_VERIFIED' } });
      return true;
    });
    if (!result) throw new BadRequestException('The code is incorrect or expired. Request a new code if needed.');
    return this.settings.read(organisationId, userId);
  }
}
