import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ActionItemsController } from './action-items.controller';
import { PrismaService } from '../database/prisma.service';

jest.mock('../releases/release-completion', () => ({
  ...jest.requireActual('../releases/release-completion'),
  lockProductForMutation: jest.fn().mockResolvedValue(undefined),
  createReleasesForCompletedRequirements: jest.fn().mockResolvedValue([]),
}));
jest.mock('../releases/release-work', () => ({
  ...jest.requireActual('../releases/release-work'),
  assertActionReleaseScopeChange: jest.fn().mockResolvedValue(undefined),
}));

describe('Managed shared task permission boundaries', () => {
  const org = 'org-a', project = 'project-a', taskId = 'task-a';
  const staff = { organisationMembership: { organisationId: org, userId: 'staff-a', role: 'CONTRIBUTOR' } } as any;
  const pm = { organisationMembership: { organisationId: org, userId: 'pm-a', role: 'PRODUCT_MANAGER' } } as any;
  let db: any, tx: any, controller: ActionItemsController, task: any;
  beforeEach(() => {
    task = { id: taskId, organisationId: org, productId: project, title: 'Shared item', status: 'IN_PROGRESS',
      visibility: 'SHARED', assigneeId: 'staff-b', createdById: 'staff-a', requirementId: null };
    tx = {
      product: { findFirst: jest.fn().mockResolvedValue({ projectManagerId: 'pm-a' }) },
      actionItem: { findFirst: jest.fn().mockImplementation(async () => task), findMany: jest.fn().mockResolvedValue([task]),
        update: jest.fn().mockResolvedValue({ ...task, status: 'DONE' }), updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: taskId, ...data })), delete: jest.fn() },
      approvalRequest: { findFirst: jest.fn().mockResolvedValue(null) },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
      notification: { create: jest.fn() },
    };
    db = { actionItem: { findFirst: jest.fn().mockResolvedValue({ productId: project }) },
      $transaction: jest.fn((fn: any) => fn(tx)) };
    controller = new ActionItemsController(db as PrismaService);
  });

  it('does not allow one employee to edit another employee shared task', async () => {
    await expect(controller.update(staff, taskId, { title: 'Unauthorized edit' })).rejects.toThrow(ForbiddenException);
    expect(tx.actionItem.update).not.toHaveBeenCalled();
  });

  it('allows assigned staff to update progress, but not change task content', async () => {
    task.assigneeId = 'staff-a';
    await expect(controller.update(staff, taskId, { description: 'Change the requirement' })).rejects.toThrow(ForbiddenException);
    await expect(controller.update(staff, taskId, { status: 'DONE' })).rejects.toThrow(BadRequestException);
  });

  it('freezes a shared task while completion review is pending', async () => {
    tx.approvalRequest.findFirst.mockResolvedValueOnce({ id: 'pending-a' });
    await expect(controller.update(pm, taskId, { priority: 'URGENT' })).rejects.toThrow(BadRequestException);
    expect(tx.actionItem.update).not.toHaveBeenCalled();
  });

  it('restricts shared-task bulk edits and deletion to the project manager', async () => {
    await expect(controller.bulkUpdate(staff, project, { ids: [taskId], status: 'TODO' })).rejects.toThrow(ForbiddenException);
    await expect(controller.remove(staff, taskId)).rejects.toThrow(ForbiddenException);
    expect(tx.actionItem.updateMany).not.toHaveBeenCalled();
    expect(tx.actionItem.delete).not.toHaveBeenCalled();
  });

  it('preserves independent private work, including completion without managerial approval', async () => {
    task.visibility = 'PRIVATE'; task.assigneeId = null;
    await expect(controller.bulkUpdate(staff, project, { ids: [taskId], status: 'DONE' })).resolves.toMatchObject({ updated: 1, status: 'DONE' });
    expect(tx.actionItem.updateMany).toHaveBeenCalled();
    await expect(controller.create(staff, project, { title: 'My private task', visibility: 'PRIVATE', status: 'DONE' })).resolves.toHaveProperty('status', 'DONE');
  });
});
