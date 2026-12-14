import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { TaskReviewController } from './task-review.controller';
import { createReleasesForCompletedRequirements } from '../releases/release-completion';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

jest.mock('../releases/release-completion', () => ({
  ...jest.requireActual('../releases/release-completion'),
  lockProductForMutation: jest.fn().mockResolvedValue(undefined),
  createReleasesForCompletedRequirements: jest.fn().mockResolvedValue([]),
}));

describe('Manager-reviewed task closure', () => {
  const organisationId = 'org-a', productId = 'project-a', taskId = 'task-a';
  const staff = { organisationMembership: { organisationId, userId: 'staff-a', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  const manager = { organisationMembership: { organisationId, userId: 'pm-a', role: 'PRODUCT_MANAGER', businessRole: 'PROJECT_MANAGER' } } as unknown as AuthenticatedRequest;
  let tx: any, db: any, controller: TaskReviewController;
  let task: any, pending: any;
  beforeEach(() => {
    task = { id: taskId, organisationId, productId, title: 'Finish integration', assigneeId: 'staff-a', status: 'IN_PROGRESS', visibility: 'SHARED', requirementId: null };
    pending = { id: 'approval-a', organisationId, productId, targetType: 'TASK_COMPLETION', targetId: taskId, approverUserId: 'pm-a', requesterUserId: 'staff-a', status: 'PENDING' };
    tx = {
      product: { findFirst: jest.fn().mockResolvedValue({ id: productId, projectManagerId: 'pm-a' }) },
      actionItem: {
        findFirst: jest.fn().mockImplementation(async () => task),
        update: jest.fn().mockImplementation(async ({ data }: any) => { task = { ...task, ...data }; return task; }),
      },
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'PROJECT_MANAGER' }) },
      approvalRequest: {
        findFirst: jest.fn().mockResolvedValue(pending),
        create: jest.fn().mockResolvedValue({ ...pending, status: 'PENDING' }),
        update: jest.fn().mockResolvedValue({ ...pending, status: 'APPROVED' }),
      },
      actionItemComment: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'comment-a' }) },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
      notification: { create: jest.fn().mockResolvedValue({ id: 'notification-a' }) },
    };
    db = {
      product: { findFirst: jest.fn().mockResolvedValue({ id: productId, projectManagerId: 'pm-a' }) },
      actionItem: { findFirst: jest.fn().mockResolvedValue({ productId }), findMany: jest.fn().mockResolvedValue([{ id: taskId, title: task.title, status: task.status }]) },
      approvalRequest: { findMany: jest.fn().mockResolvedValue([pending]) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    controller = new TaskReviewController(db as PrismaService);
  });

  it('submits assigned shared work for review and notifies its manager', async () => {
    tx.approvalRequest.findFirst.mockResolvedValueOnce(null);
    const result = await controller.submit(staff, taskId, { note: 'Completed and tested.' });
    expect(result).toMatchObject({ submitted: true, reviewId: 'approval-a' });
    expect(tx.approvalRequest.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organisationId, productId, targetType: 'TASK_COMPLETION', targetId: taskId,
      requesterUserId: 'staff-a', approverUserId: 'pm-a',
    }) });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'TASK_SUBMITTED' }) });
    expect(tx.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'pm-a', entityType: 'ActionItem', entityId: taskId }) });
  });

  it('uses the same note and in-progress rules for a business analyst assigned a task', async () => {
    const analyst = { organisationMembership: { organisationId, userId: 'staff-a', role: 'CONTRIBUTOR', businessRole: 'BUSINESS_ANALYST' } } as unknown as AuthenticatedRequest;
    tx.approvalRequest.findFirst.mockResolvedValue(null);
    task.status = 'TODO';
    await expect(controller.submit(analyst, taskId, { note: 'Prepared the acceptance criteria.' })).rejects.toThrow('Start work');
    task.status = 'IN_PROGRESS';
    await expect(controller.submit(analyst, taskId, { note: '' })).rejects.toThrow('Tell your reviewer');
    await expect(controller.submit(analyst, taskId, { note: 'Prepared the acceptance criteria.' })).resolves.toMatchObject({ submitted: true });
  });

  it('blocks an assigned task, records the reason and notifies only its project manager', async () => {
    tx.approvalRequest.findFirst.mockResolvedValueOnce(null);
    await expect(controller.escalate(staff, taskId, { note: 'Awaiting the signed design.' })).resolves.toEqual({ escalated: true });
    expect(tx.actionItem.update).toHaveBeenCalledWith({ where: { id: taskId }, data: { status: 'BLOCKED' } });
    expect(tx.actionItemComment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'BLOCKER', body: 'Awaiting the signed design.' }) });
    expect(tx.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'pm-a', entityId: taskId, type: 'TASK_BLOCKER_ESCALATED' }) });
  });

  it('does not escalate an active review or notify again for the same open blocker', async () => {
    const note = 'Awaiting the signed design.';
    await expect(controller.escalate(staff, taskId, { note })).rejects.toThrow(BadRequestException);
    task.status = 'BLOCKED';
    tx.approvalRequest.findFirst.mockResolvedValue(null);
    tx.actionItemComment.findFirst.mockResolvedValue({ id: 'comment-a', body: note });
    await expect(controller.escalate(staff, taskId, { note })).resolves.toEqual({ escalated: false });
    await expect(controller.submit(staff, taskId, {})).rejects.toThrow(BadRequestException);
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('never creates duplicate pending submissions', async () => {
    await expect(controller.submit(staff, taskId, {})).resolves.toMatchObject({ submitted: false, status: 'PENDING' });
    expect(tx.approvalRequest.create).not.toHaveBeenCalled();
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('allows only the designated project manager to approve, closing the task', async () => {
    const result = await controller.decide(manager, taskId, { decision: 'APPROVED', note: 'Verified and accepted.' });
    expect(result).toMatchObject({ decision: 'APPROVED', taskId });
    expect(tx.actionItem.update).toHaveBeenCalledWith({ where: { id: taskId }, data: { status: 'DONE' } });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'TASK_APPROVED' }) });
    expect(tx.notification.create).toHaveBeenCalledWith({ data: expect.objectContaining({ userId: 'staff-a', type: 'TASK_REVIEW_APPROVED' }) });
  });

  it('returns work for rework without marking it done', async () => {
    await controller.decide(manager, taskId, { decision: 'RETURNED', note: 'Fix acceptance criteria.' });
    expect(tx.actionItem.update).not.toHaveBeenCalled();
    expect(tx.actionItemComment.create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: 'REVIEW_FEEDBACK', body: 'Fix acceptance criteria.' }) });
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'TASK_RETURNED' }) });
  });

  it('does not allow staff to decide their own task or impersonate a project manager', async () => {
    await expect(controller.decide(staff, taskId, { decision: 'APPROVED', note: 'Approved by myself' })).rejects.toThrow(ForbiddenException);
    expect(tx.approvalRequest.update).not.toHaveBeenCalled();
  });

  it('does not allow unassigned staff to submit another member\'s task', async () => {
    db.actionItem.findFirst.mockResolvedValueOnce(null);
    await expect(controller.submit(staff, taskId, {})).rejects.toThrow(NotFoundException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('records project manager work separately and counts it toward release preparation', async () => {
    task.assigneeId = 'pm-a';
    task.requirementId = 'req-a';
    tx.approvalRequest.findFirst.mockResolvedValue(null);
    await expect(controller.completeMyWork(manager, taskId, { note: 'Completed the integration.', evidenceUrl: 'https://example.test/evidence' })).resolves.toMatchObject({ completed: true });
    expect(tx.actionItem.update).toHaveBeenCalledWith({ where: { id: taskId }, data: { status: 'DONE' } });
    expect(tx.approvalRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      requesterUserId: 'pm-a', approverUserId: null, decisionNote: 'Completed by the project manager',
    }) }));
    expect(createReleasesForCompletedRequirements).toHaveBeenCalledWith(tx, { organisationId, productId, userId: 'pm-a' }, ['req-a']);
    expect(tx.notification.create).not.toHaveBeenCalled();
  });

  it('blocks staff, someone else’s assignment, and inactive work from manager completion', async () => {
    await expect(controller.completeMyWork(staff, taskId, { note: 'My work.' })).rejects.toThrow(ForbiddenException);
    db.actionItem.findFirst.mockResolvedValueOnce(null);
    await expect(controller.completeMyWork(manager, taskId, { note: 'My work.' })).rejects.toThrow(NotFoundException);
    task.status = 'TODO';
    await expect(controller.completeMyWork(manager, taskId, { note: 'My work.' })).rejects.toThrow('Start the task');
    expect(tx.actionItem.update).not.toHaveBeenCalled();
  });

  it('will not bypass a pending review or accept a blank completion note', async () => {
    await expect(controller.completeMyWork(manager, taskId, { note: ' ' })).rejects.toThrow(BadRequestException);
    await expect(controller.completeMyWork(manager, taskId, { note: 'Finish the work.' })).rejects.toThrow('pending review');
    expect(tx.actionItem.update).not.toHaveBeenCalled();
  });

  it('requires substantive manager feedback when deciding a review', async () => {
    await expect(controller.decide(manager, taskId, { decision: 'APPROVED', note: 'x' })).rejects.toThrow(BadRequestException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('shows relevant pending submissions and assigned staff tasks', async () => {
    const data = await controller.list(staff, productId);
    expect(data).toMatchObject({ enabled: true, manager: false, assigned: [{ pendingReview: true }] });
    expect(db.approvalRequest.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organisationId, productId, targetType: 'TASK_COMPLETION', requesterUserId: 'staff-a' }),
    }));
  });
});
