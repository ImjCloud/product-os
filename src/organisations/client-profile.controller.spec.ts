import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ClientProfileController } from './client-profile.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Client relationship contact records', () => {
  const organisationId = 'org-a';
  const req = { organisationMembership: { organisationId, userId: 'ba-user', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  let db: any;
  let tx: any;
  let controller: ClientProfileController;
  beforeEach(() => {
    tx = {
      clientProfile: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockImplementation(async ({create}: any) => create),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
    };
    db = {
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'BUSINESS_ANALYST' }) },
      clientProfile: { findUnique: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    controller = new ClientProfileController(db as PrismaService);
  });

  it('lets an assigned BA maintain client contact details with audit history', async () => {
    const data = await controller.update(req, organisationId, {
      contactName: 'Client Contact', email: 'contact@example.test',
      website: 'https://example.test', relationshipStartedAt: '2022-06-20',
    });
    expect(data.contactName).toBe('Client Contact');
    expect(tx.clientProfile.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId }, create: expect.objectContaining({ organisationId, contactName: 'Client Contact', relationshipStartedAt: new Date('2022-06-20T00:00:00.000Z') }),
    }));
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ organisationId, action: 'CREATED', entityType: 'ClientProfile' }) });
  });

  it('denies staff and project managers from client contact screens', async () => {
    for (const businessRole of ['STAFF','PROJECT_MANAGER',null]) {
      db.membership.findUnique.mockResolvedValueOnce({ businessRole });
      await expect(controller.detail(req, organisationId)).rejects.toThrow(ForbiddenException);
    }
    expect(db.clientProfile.findUnique).not.toHaveBeenCalled();
  });

  it('denies cross-organisation profile changes', async () => {
    await expect(controller.update(req, 'other-org', { contactName: 'Hidden' })).rejects.toThrow(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('validates dates, website schemes and unexpected fields', async () => {
    await expect(controller.update(req, organisationId, { relationshipStartedAt: '2026-02-31' })).rejects.toThrow(BadRequestException);
    await expect(controller.update(req, organisationId, { website: 'javascript:alert(1)' })).rejects.toThrow(BadRequestException);
    await expect(controller.update(req, organisationId, { contactName: 'Changed', businessRole: 'CEO' })).rejects.toThrow(BadRequestException);
    expect(tx.clientProfile.upsert).not.toHaveBeenCalled();
  });
});
