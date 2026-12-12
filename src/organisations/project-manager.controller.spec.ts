import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectManagerController } from './project-manager.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Project manager handoff', () => {
  const organisationId = 'org-a';
  const productId = 'project-a';
  const request = { organisationMembership: { organisationId, userId: 'ba-user', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  let tx: any, db: any, controller: ProjectManagerController;
  beforeEach(() => {
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: productId }]),
      membership: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValueOnce({ businessRole: 'BUSINESS_ANALYST' }).mockResolvedValueOnce({
        businessRole: 'PROJECT_MANAGER', role: 'PRODUCT_MANAGER', user: { id: 'pm-a', name: 'Project Manager', email: 'pm@example.test' },
      }) },
      product: {
        findFirst: jest.fn().mockResolvedValue({ id: productId, name: 'Client delivery', projectManagerId: null }),
        update: jest.fn().mockResolvedValue({ id: productId, projectManagerId: 'pm-a' }),
      },
      approvalRequest: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
      notification: { create: jest.fn().mockResolvedValue({ id: 'note-a' }), createMany: jest.fn() },
    };
    db = {
      $transaction: jest.fn((fn: any) => fn(tx)),
      product: { findFirst: jest.fn().mockResolvedValue({ id: productId, projectManagerId: null }) },
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'PROJECT_MANAGER', user: { id: 'pm-a' } }) },
    };
    controller = new ProjectManagerController(db as PrismaService);
  });
  it('assigns a designated organisation project manager with audit and notification', async () => {
    const r = await controller.assign(request, productId, { projectManagerId: 'pm-a' });
    expect(r).toMatchObject({ projectManagerId: 'pm-a', changed: true });
    expect(tx.product.update).toHaveBeenCalledWith({ where: { id: productId }, data: { projectManagerId: 'pm-a' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'PROJECT_MANAGER_ASSIGNED', actorUserId: 'ba-user', organisationId }) });
    expect(tx.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'pm-a', entityId: productId }) });
  });
  it('transfers pending task completion reviews when ownership changes', async () => {
    tx.approvalRequest.updateMany.mockResolvedValueOnce({ count: 2 });
    await controller.assign(request, productId, { projectManagerId: 'pm-a' });
    expect(tx.approvalRequest.updateMany).toHaveBeenCalledWith({
      where: { organisationId, productId, targetType: 'TASK_COMPLETION', status: 'PENDING' },
      data: { approverUserId: 'pm-a' },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'TASK_REVIEWS_REASSIGNED', after: expect.objectContaining({ count: 2 }) }) });
  });
  it('denies ordinary staff before changing a project', async () => {
    tx.membership.findUnique.mockReset().mockResolvedValue({ businessRole: 'STAFF' });
    await expect(controller.assign(request, productId, { projectManagerId: 'pm-a' })).rejects.toThrow(ForbiddenException);
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('rejects a non-manager assignee in the same organisation', async () => {
    tx.membership.findUnique.mockReset().mockResolvedValueOnce({ businessRole: 'BUSINESS_ANALYST' }).mockResolvedValueOnce({ businessRole: 'STAFF' });
    await expect(controller.assign(request, productId, { projectManagerId: 'staff-user' })).rejects.toThrow(BadRequestException);
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('rejects a read-only manager candidate', async () => {
    tx.membership.findUnique.mockReset().mockResolvedValueOnce({ businessRole: 'EXECUTIVE' })
      .mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER', role: 'VIEWER' });
    await expect(controller.assign(request, productId, { projectManagerId: 'pm-a' })).rejects.toThrow(BadRequestException);
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('does not overwrite a manager who changed after the executive opened the project', async () => {
    await expect(controller.assign(request, productId, {
      projectManagerId: 'pm-a', expectedProjectManagerId: 'previous-manager',
    })).rejects.toThrow(ConflictException);
    expect(tx.product.update).not.toHaveBeenCalled();
  });
  it('refuses projects outside the organisation', async () => {
    tx.product.findFirst.mockResolvedValueOnce(null);
    await expect(controller.assign(request, productId, { projectManagerId: 'pm-a' })).rejects.toThrow(NotFoundException);
  });
  it('only accepts the project manager identifier', async () => {
    await expect(controller.assign(request, productId, { projectManagerId: 'pm-a', role: 'OWNER' })).rejects.toThrow(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it('reads assigned manager only within selected organisation', async () => {
    expect((await controller.detail(request, productId)).projectManagerId).toBeNull();
    db.product.findFirst.mockResolvedValueOnce(null);
    await expect(controller.detail(request, productId)).rejects.toThrow(NotFoundException);
  });
});
