import { BadRequestException, NotFoundException } from '@nestjs/common';
import { NotificationsController, inboxQuerySchema } from './notifications.controller';
import { resolveNotificationTarget, visibleNotificationSql } from './notification-access';
import { myWorkQuerySchema } from '../workspace-intelligence/workspace-intelligence.controller';
import { IMPORTANT_NOTIFICATION_TYPES } from '../notification-delivery/notification-email';

describe('My Work and notification boundaries', () => {
  const req: any = { organisationMembership: { organisationId: 'org-a', userId: 'user-b' } };
  it.each(['0', '-1', '01', '1.5', '1e2', '100001', '', ['1'], null])('rejects noncanonical or out-of-range inbox pages: %p', value => {
    expect(inboxQuerySchema.safeParse({ page: value }).success).toBe(false);
    expect(myWorkQuerySchema.safeParse({ actionPage: value }).success).toBe(false);
  });
  it('provides independent page defaults and rejects unexpected query fields', () => {
    expect(myWorkQuerySchema.parse({ approvalPage: '2' })).toEqual({ actionPage: 1, approvalPage: 2, followUpPage: 1, notificationPage: 1 });
    expect(myWorkQuerySchema.safeParse({ productId: 'foreign' }).success).toBe(false);
    expect(inboxQuerySchema.safeParse({ page: '1', limit: '10000' }).success).toBe(false);
  });
  it('does not issue a database query for invalid inbox parameters', async () => {
    const prisma: any = { $transaction: jest.fn() };
    await expect(new NotificationsController(prisma).inbox(req, { page: '0' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
  it('resolves a project assignment only when its target belongs to the organisation and is active', async () => {
    const tx: any = { product: { findFirst: jest.fn().mockResolvedValueOnce({ id: 'project-a' }).mockResolvedValueOnce(null) } };
    await expect(resolveNotificationTarget(tx, 'org-a', 'manager-a', 'Product', 'project-a')).resolves.toEqual({
      entityType: 'Product', entityId: 'project-a', productId: 'project-a',
    });
    expect(tx.product.findFirst).toHaveBeenCalledWith({
      where: { id: 'project-a', organisationId: 'org-a', archivedAt: null }, select: { id: true },
    });
    await expect(resolveNotificationTarget(tx, 'org-a', 'manager-a', 'Product', 'project-b')).resolves.toBeNull();
  });
  it('never treats an unsupported stored entity type as an executable destination', async () => {
    expect(await resolveNotificationTarget({} as any, 'org-a', 'user-b', 'javascript:alert(1)', 'anything')).toBeNull();
  });
  it('binds untrusted selectors as SQL values while retaining all private-record boundaries', () => {
    const organisationId = "org' OR TRUE --";
    const userId = "user' OR TRUE --";
    const sql = visibleNotificationSql(organisationId, userId);
    expect(sql.text).not.toContain(organisationId);
    expect(sql.text).not.toContain(userId);
    expect(sql.values).toContain(organisationId);
    expect(sql.values).toContain(userId);
    expect(sql.text).toContain('"PersonalActionShare"');
    expect(sql.text).toContain('"PersonalTrackerShare"');
    expect(sql.text).toContain('"createdById"');
    expect(sql.text).toContain('"archivedAt" IS NULL');
  });
  it('does not return or mark a notification outside the visible recipient boundary', async () => {
    const prisma: any = { $queryRaw: jest.fn().mockResolvedValue([]) };
    await expect(new NotificationsController(prisma).markRead(req, 'n-1')).rejects.toBeInstanceOf(NotFoundException);
    const query = prisma.$queryRaw.mock.calls[0][0];
    expect(query.values).toEqual(expect.arrayContaining(['n-1', 'org-a', 'user-b']));
    expect(query.text).toContain('COALESCE');
  });
});

describe('Generic notification event integrity', () => {
  const body = { userId: 'recipient', title: 'Shared update', body: 'Please review the requirement.', entityType: 'Requirement', entityId: 'requirement-a' };
  const request = (role = 'CONTRIBUTOR'): any => ({ organisationMembership: { organisationId: 'org-a', userId: 'sender', role } });

  it.each(IMPORTANT_NOTIFICATION_TYPES.flatMap(type => [type, ` ${type} `, type.toLowerCase(), `\t${type[0]}${type.slice(1).toLowerCase()}\n`]))('rejects forged server event %p before database work', async type => {
    const prisma: any = { $transaction: jest.fn(), notification: { create: jest.fn() } };
    await expect(new NotificationsController(prisma).create(request(), { ...body, type })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.notification.create).not.toHaveBeenCalled();
  });

  it.each(['OWNER', 'ADMIN', 'PRODUCT_MANAGER'])('does not allow %s to forge server events through the generic endpoint', async role => {
    const prisma: any = { $transaction: jest.fn() };
    await expect(new NotificationsController(prisma).create(request(role), { ...body, type: 'CONVERSATION_MENTION' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each([[undefined, 'GENERAL'], [' TEAM_UPDATE ', 'TEAM_UPDATE'], ['custom.MixedCase', 'custom.MixedCase']])('preserves normal custom notification type %p', async (type, expected) => {
    const tx: any = {
      membership: { findUnique: jest.fn().mockResolvedValue({ userId: 'recipient' }) },
      requirement: { findFirst: jest.fn().mockResolvedValue({ productId: 'product-a' }) },
      notification: { create: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'notice-a', ...data })) },
    };
    const prisma: any = { $transaction: jest.fn().mockImplementation(callback => callback(tx)) };
    const created = await new NotificationsController(prisma).create(request(), { ...body, ...(type === undefined ? {} : { type }) });
    expect(created).toMatchObject({ id: 'notice-a', organisationId: 'org-a', userId: 'recipient', type: expected, entityId: 'requirement-a' });
    expect(tx.membership.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId_userId: { organisationId: 'org-a', userId: 'recipient' } } }));
    expect(tx.requirement.findFirst).toHaveBeenCalledTimes(2);
    expect(tx.notification.create).toHaveBeenCalledTimes(1);
  });
});
