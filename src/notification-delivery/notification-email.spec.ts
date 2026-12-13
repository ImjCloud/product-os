import { firstValueFrom, of, throwError } from 'rxjs';
import { EmailSendError, NotificationEmailService, emailConfiguration, notificationEmail } from './notification-email';
import { NotificationDeliveryInterceptor, NotificationJobsController } from './notification-delivery.module';
import { verificationHash } from './notification-settings.controller';

describe('notification email transport boundaries', () => {
  const saved = { ...process.env };
  beforeEach(() => { process.env.RESEND_API_KEY = 'test-only-api-key-value'; process.env.NOTIFICATION_FROM = 'alerts@example.test'; process.env.APP_PUBLIC_URL = 'https://product-os.example.test/'; process.env.NOTIFICATION_DELIVERY_INTERVAL_MINUTES = '5'; process.env.CRON_SECRET = 'test-job-secret-'.repeat(4); delete process.env.VERCEL; });
  afterEach(() => { process.env = { ...saved }; jest.restoreAllMocks(); });
  const payload = { from: 'Product OS <alerts@example.test>', to: ['recipient@example.test'], subject: 'Update', text: 'Open the app.' };

  it('treats mail as unavailable until all optional settings are valid', () => {
    expect(emailConfiguration({})).toBeNull();
    const base = { NODE_ENV: 'production', RESEND_API_KEY: 'test-only-api-key-value', NOTIFICATION_FROM: 'alerts@example.test', NOTIFICATION_DELIVERY_INTERVAL_MINUTES: '5', CRON_SECRET: 'test-job-secret-'.repeat(4) };
    for (const APP_PUBLIC_URL of ['http://example.test/', 'https://user:password@example.test/', 'https://example.test/?redirect=evil', 'https://example.test/#fragment', 'https://example.test/other']) expect(emailConfiguration({ ...base, APP_PUBLIC_URL })).toBeNull();
    expect(emailConfiguration({ ...base, APP_PUBLIC_URL: 'https://product-os.example.test/' })?.appUrl).toBe('https://product-os.example.test/');
    for (const NOTIFICATION_DELIVERY_INTERVAL_MINUTES of ['', '0', '0.5', '16', '1440', 'unknown']) expect(emailConfiguration({ ...base, APP_PUBLIC_URL: 'https://product-os.example.test/', NOTIFICATION_DELIVERY_INTERVAL_MINUTES })).toBeNull();
    expect(emailConfiguration({ ...base, APP_PUBLIC_URL: 'https://product-os.example.test/', CRON_SECRET: '' })).toBeNull();
  });

  it('uses encoded record selectors without copying private work into the email', () => {
    const mail = notificationEmail(emailConfiguration()!, 'recipient@example.test', 'org&other=1', 'notice#1');
    expect(mail.text).toContain('workspace=org%26other%3D1');
    expect(mail.text).toContain('notification=notice%231');
    expect(mail.text).toContain('view=notifications');
    expect(mail.subject).toBe('A Product OS update needs your attention');
  });

  it('sends only to the fixed HTTPS provider and serializes retry payloads consistently', async () => {
    const fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ id: 'provider-id' }));
    const service = new NotificationEmailService();
    expect(await service.send(payload, 'notification/fixed-id')).toBe('provider-id');
    await service.send({ text: payload.text, subject: payload.subject, to: payload.to, from: payload.from }, 'notification/fixed-id');
    expect(fetcher.mock.calls[0][0]).toBe('https://api.resend.com/emails');
    expect(fetcher.mock.calls[0][1]?.redirect).toBe('error');
    expect(fetcher.mock.calls[0][1]?.body).toBe(fetcher.mock.calls[1][1]?.body);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({ 'Idempotency-Key': 'notification/fixed-id' });
  });

  it.each([
    [429, {}, 'PROVIDER_RATE_LIMIT', true],
    [503, {}, 'PROVIDER_UNAVAILABLE', true],
    [409, { name: 'concurrent_idempotent_requests' }, 'PROVIDER_UNAVAILABLE', true],
    [409, { name: 'invalid_idempotent_request' }, 'IDEMPOTENCY_CONFLICT', false],
    [401, { message: 'sensitive provider details' }, 'PROVIDER_REJECTED', false],
    [400, {}, 'PROVIDER_REJECTED', false],
  ])('classifies provider HTTP %s without retaining response secrets', async (status, body, code, retryable) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body, { status: status as number, headers: { 'retry-after': '180' } }));
    await expect(new NotificationEmailService().send(payload, 'notification/id')).rejects.toMatchObject({ code, retryable });
  });

  it('turns network failures into bounded retryable errors', async () => {
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network details must not persist'));
    await expect(new NotificationEmailService().send(payload, 'notification/id')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
  });

  it('retries an ambiguous successful response with the same delivery identity', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({}));
    await expect(new NotificationEmailService().send(payload, 'notification/id')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
  });

  it('does not invoke a transport when configuration is missing', async () => {
    delete process.env.RESEND_API_KEY;
    const fetcher = jest.spyOn(globalThis, 'fetch');
    await expect(new NotificationEmailService().send(payload, 'notification/id')).rejects.toEqual(new EmailSendError('EMAIL_NOT_CONFIGURED', false));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('binds verification hashes to user and current email', () => {
    process.env.JWT_SECRET = 'a'.repeat(48);
    const hash = verificationHash('user1', 'one@example.test', '123456');
    expect(hash).toHaveLength(64);
    expect(hash).not.toBe(verificationHash('user2', 'one@example.test', '123456'));
    expect(hash).not.toBe(verificationHash('user1', 'two@example.test', '123456'));
  });

  it('keeps delivery off the successful mutation response path', async () => {
    let finish!: () => void;
    const dispatch = jest.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const interceptor = new NotificationDeliveryInterceptor({ dispatch } as any, { configuration: () => ({}) } as any);
    const context = { switchToHttp: () => ({ getRequest: () => ({ method: 'POST', organisationMembership: { organisationId: 'org1' } }) }) } as any;
    expect(await firstValueFrom(interceptor.intercept(context, { handle: () => of('saved') }))).toBe('saved');
    expect(dispatch).toHaveBeenCalledWith('org1'); finish();
  });

  it('does not trigger mail for failed requests or conversation polling', async () => {
    const dispatch = jest.fn();
    const interceptor = new NotificationDeliveryInterceptor({ dispatch } as any, { configuration: () => ({}) } as any);
    const context = (method: string) => ({ switchToHttp: () => ({ getRequest: () => ({ method, path: '/api/conversations/id/messages', organisationMembership: { organisationId: 'org1' } }) }) }) as any;
    await expect(firstValueFrom(interceptor.intercept(context('POST'), { handle: () => throwError(() => new Error('not saved')) }))).rejects.toThrow('not saved');
    await firstValueFrom(interceptor.intercept(context('GET'), { handle: () => of('messages') }));
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps private-chat request traffic out of the email dispatcher', async () => {
    const dispatch = jest.fn();
    const interceptor = new NotificationDeliveryInterceptor({ dispatch } as any, { configuration: () => ({}) } as any);
    for (const [method, path] of [['POST', '/api/private-chats'], ['POST', '/api/private-chats/id/messages'], ['PATCH', '/api/private-chats/id/read'], ['PATCH', '/api/private-chats/id/follow']]) {
      const context = { switchToHttp: () => ({ getRequest: () => ({ method, path, organisationMembership: { organisationId: 'org1' } }) }) } as any;
      expect(await firstValueFrom(interceptor.intercept(context, { handle: () => of('saved') }))).toBe('saved');
    }
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('requires a separate job secret before scanning all organisations', async () => {
    const dispatch = jest.fn().mockResolvedValue({ ready: false });
    const controller = new NotificationJobsController({ dispatch } as any);
    delete process.env.CRON_SECRET;
    expect(() => controller.run({ headers: {} })).toThrow('not configured');
    process.env.CRON_SECRET = 'job-secret-'.repeat(5);
    expect(() => controller.run({ headers: { authorization: 'Bearer wrong' } })).toThrow('authorization');
    await controller.run({ headers: { authorization: 'Bearer ' + process.env.CRON_SECRET } });
    expect(dispatch).toHaveBeenCalledWith(undefined, 10);
  });
});
