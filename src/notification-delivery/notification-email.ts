import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { ACKNOWLEDGEMENT_TYPES, PROJECT_WIDE_ALERT_TYPES } from '../notifications/project-alerts';

export type EmailPayload = { from: string; to: string[]; subject: string; text: string };
export type EmailConfiguration = { apiKey: string; from: string; appUrl: string };
export const IMPORTANT_NOTIFICATION_TYPES = ['ACTION_ASSIGNED', 'APPROVAL_ASSIGNED', 'APPROVAL_APPROVED', 'APPROVAL_REJECTED', 'CONVERSATION_MENTION', 'CONVERSATION_REPLY', 'TASK_REVIEW_APPROVED', ...ACKNOWLEDGEMENT_TYPES, ...PROJECT_WIDE_ALERT_TYPES] as const;

/** A missing optional mail service must never prevent the core workspace from running. */
export function emailConfiguration(env: NodeJS.ProcessEnv = process.env): EmailConfiguration | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  const sender = z.string().email().max(254).safeParse(env.NOTIFICATION_FROM?.trim());
  // Set the interval only after a recurring worker has been configured and verified.
  // Request-triggered delivery alone cannot recover when an inactive workspace has a failed send.
  const interval = Number(env.NOTIFICATION_DELIVERY_INTERVAL_MINUTES);
  if (!apiKey || apiKey.length < 16 || !sender.success || !env.APP_PUBLIC_URL ||
      !Number.isInteger(interval) || interval < 1 || interval > 15 || (env.CRON_SECRET?.length ?? 0) < 32) return null;
  try {
    const url = new URL(env.APP_PUBLIC_URL);
    const local = env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return { apiKey, from: 'Product OS <' + sender.data + '>', appUrl: url.origin + '/' };
  } catch { return null; }
}

export function notificationLink(appUrl: string, organisationId: string, notificationId: string): string {
  const url = new URL(appUrl);
  url.searchParams.set('workspace', organisationId);
  url.searchParams.set('notification', notificationId);
  return url.toString();
}

/** Keep private work text out of mail. Opening a link always requires current application access. */
export function notificationEmail(config: EmailConfiguration, email: string, organisationId: string, notificationId: string): EmailPayload {
  const preferences = new URL(config.appUrl);
  preferences.searchParams.set('workspace', organisationId);
  preferences.searchParams.set('view', 'notifications');
  return {
    from: config.from, to: [email], subject: 'A Product OS update needs your attention',
    text: 'You have a project update that needs your attention in Product OS.\n\nOpen your update: ' + notificationLink(config.appUrl, organisationId, notificationId) + '\n\nYou receive these alerts because you enabled important email updates for this workspace. Manage your preferences: ' + preferences.toString(),
  };
}

export class EmailSendError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, readonly retryAfterSeconds = 60) { super(code); }
}

@Injectable()
export class NotificationEmailService {
  configuration() { return emailConfiguration(); }

  async send(payload: EmailPayload, idempotencyKey: string): Promise<string> {
    const config = this.configuration();
    if (!config) throw new EmailSendError('EMAIL_NOT_CONFIGURED', false);
    let response: Response;
    try {
      response = await fetch('https://api.resend.com/emails', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: 'Bearer ' + config.apiKey, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ from: payload.from, to: payload.to, subject: payload.subject, text: payload.text }),
      });
    } catch { throw new EmailSendError('PROVIDER_UNAVAILABLE', true); }
    const data = await response.json().catch(() => ({})) as { id?: unknown; name?: unknown };
    if (response.ok && typeof data.id === 'string' && data.id.length <= 200) return data.id;
    if (response.ok) throw new EmailSendError('PROVIDER_UNAVAILABLE', true); // An ambiguous acceptance must reuse its idempotency key.
    const retryAfter = Number(response.headers.get('retry-after'));
    if (response.status === 429) throw new EmailSendError('PROVIDER_RATE_LIMIT', true, Number.isFinite(retryAfter) ? Math.max(60, Math.min(3600, retryAfter)) : 60);
    if (response.status >= 500 || (response.status === 409 && data.name === 'concurrent_idempotent_requests')) throw new EmailSendError('PROVIDER_UNAVAILABLE', true);
    // Never persist provider response bodies: they may contain addresses or credentials.
    throw new EmailSendError(response.status === 409 ? 'IDEMPOTENCY_CONFLICT' : 'PROVIDER_REJECTED', false);
  }
}
