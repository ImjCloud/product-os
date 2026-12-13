import { CallHandler, Controller, ExecutionContext, Get, Injectable, Logger, Module, NestInterceptor, Post, Req, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { timingSafeEqual } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { tap } from 'rxjs';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedRequest } from '../auth/organisation.guard';
import { NotificationEmailService } from './notification-email';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationSettingsController } from './notification-settings.controller';

@Injectable()
export class NotificationDeliveryInterceptor implements NestInterceptor {
  private readonly logger = new Logger(NotificationDeliveryInterceptor.name);
  constructor(private readonly delivery: NotificationDeliveryService, private readonly email: NotificationEmailService) {}
  intercept(context: ExecutionContext, next: CallHandler) {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest & { method?: string; path?: string }>();
    if (/(?:^|\/)private-chats(?:\/|$)/.test(req.path || '')) return next.handle();
    return next.handle().pipe(tap(() => {
      const org = req.organisationMembership?.organisationId;
      const relevant = ['POST', 'PATCH', 'DELETE'].includes(req.method || '') || req.path === '/api/notifications/inbox';
      if (!org || !relevant || !this.email.configuration()) return;
      const task = this.delivery.dispatch(org).catch(() => { this.logger.warn('Notification delivery deferred; queued work will be retried.'); });
      // The durable outbox survives a terminated function. waitUntil keeps normal sends off the response path.
      if (process.env.VERCEL === '1') { try { waitUntil(task); } catch { this.logger.warn('Background request context unavailable; durable notifications remain queued.'); } }
    }));
  }
}

@Controller('internal/notifications')
export class NotificationJobsController {
  constructor(private readonly delivery: NotificationDeliveryService) {}
  private authorize(req: { headers: Record<string, string | string[] | undefined> }) {
    const secret = process.env.CRON_SECRET;
    if (!secret || secret.length < 32) throw new ServiceUnavailableException('Notification job access is not configured.');
    const raw = req.headers.authorization;
    const actual = Buffer.from(typeof raw === 'string' ? raw : '');
    const expected = Buffer.from('Bearer ' + secret);
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new UnauthorizedException('Job authorization is required.');
  }
  @Get('deliver')
  run(@Req() req: { headers: Record<string, string | string[] | undefined> }) { this.authorize(req); return this.delivery.dispatch(undefined, 10); }
  @Post('deliver')
  runNow(@Req() req: { headers: Record<string, string | string[] | undefined> }) { return this.run(req); }
}

@Module({ imports: [AuthModule], controllers: [NotificationSettingsController, NotificationJobsController], providers: [NotificationEmailService, NotificationDeliveryService, NotificationDeliveryInterceptor, { provide: APP_INTERCEPTOR, useExisting: NotificationDeliveryInterceptor }], exports: [NotificationEmailService, NotificationDeliveryService] })
export class NotificationDeliveryModule {}
