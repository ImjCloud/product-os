import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { OrganisationsController } from './organisations.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Organisation access and administration', () => {
  const organisationId = 'org-1';
  const request = { user: { sub: 'user-1' } } as AuthenticatedRequest;
  let tx: any;
  let controller: OrganisationsController;

  beforeEach(() => {
    tx = {
      membership: {
        findUnique: jest.fn().mockResolvedValue({ id: 'membership-1', role: 'OWNER' }),
        delete: jest.fn().mockResolvedValue({ id: 'membership-1' }),
      },
      organisation: {
        findUnique: jest.fn().mockResolvedValue({ id: organisationId, name: 'Old name', slug: 'stable-slug' }),
        update: jest.fn().mockResolvedValue({ id: organisationId, name: 'New name', slug: 'stable-slug' }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    const prisma = { $transaction: jest.fn((callback: (trx: unknown) => Promise<unknown>) => callback(tx)) };
    controller = new OrganisationsController(prisma as unknown as PrismaService);
  });

  it('renames an organisation only for its owner and preserves the stable slug', async () => {
    const updated = await controller.rename(request, organisationId, { name: ' New name ' });
    expect(updated).toMatchObject({ name: 'New name', slug: 'stable-slug' });
    expect(tx.organisation.update).toHaveBeenCalledWith({
      where: { id: organisationId }, data: { name: 'New name' },
      select: { id: true, name: true, slug: true, isPersonal: true, createdAt: true, updatedAt: true },
    });
    expect(tx.membership.findUnique).toHaveBeenCalledWith({
      where: { organisationId_userId: { organisationId, userId: 'user-1' } },
      select: { role: true },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organisationId, actorUserId: 'user-1', action: 'RENAMED',
        before: { name: 'Old name' }, after: { name: 'New name' },
      }),
    });
  });

  it('does not create a duplicate audit event when the name is unchanged', async () => {
    const original = await controller.rename(request, organisationId, { name: 'Old name' });
    expect(original).toHaveProperty('slug', 'stable-slug');
    expect(tx.organisation.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects non-owner renaming and invalid extra fields', async () => {
    tx.membership.findUnique.mockResolvedValue({ id: 'membership-1', role: 'ADMIN' });
    await expect(controller.rename(request, organisationId, { name: 'New name' })).rejects.toThrow(ForbiddenException);
    expect(tx.organisation.update).not.toHaveBeenCalled();
    await expect(controller.rename(request, organisationId, { name: 'New name', slug: 'hijack' })).rejects.toThrow(BadRequestException);
  });

  it('lets an existing non-owner leave their own organisation with an audit event', async () => {
    tx.membership.findUnique.mockResolvedValue({ id: 'membership-1', role: 'CONTRIBUTOR' });
    await expect(controller.leave(request, organisationId)).resolves.toEqual({ left: true });
    expect(tx.membership.delete).toHaveBeenCalledWith({ where: { id: 'membership-1' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organisationId, actorUserId: 'user-1', action: 'MEMBER_LEFT',
        before: { userId: 'user-1', role: 'CONTRIBUTOR' },
      }),
    });
  });

  it('never allows the owner to orphan an organisation', async () => {
    await expect(controller.leave(request, organisationId)).rejects.toThrow(ForbiddenException);
    expect(tx.membership.delete).not.toHaveBeenCalled();
  });

  it('does not reveal or change a foreign organisation to a non-member', async () => {
    tx.membership.findUnique.mockResolvedValue(null);
    await expect(controller.rename(request, 'other-org', { name: 'New name' })).rejects.toThrow(ForbiddenException);
    await expect(controller.leave(request, 'other-org')).rejects.toThrow(NotFoundException);
    expect(tx.organisation.update).not.toHaveBeenCalled();
    expect(tx.membership.delete).not.toHaveBeenCalled();
  });
});
