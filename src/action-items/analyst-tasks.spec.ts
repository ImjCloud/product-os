import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ActionItemsController } from './action-items.controller';
import type { AuthenticatedRequest } from '../auth/organisation.guard';

const request = (businessRole: string, userId='analyst') => ({ organisationMembership: { organisationId:'company', userId, businessRole, role:'CONTRIBUTOR' } }) as AuthenticatedRequest;

describe('BA delivery visibility', () => {
  const tx = {
    product:{ findFirst:jest.fn() },
    actionItem:{ findMany:jest.fn() },
    approvalRequest:{ findMany:jest.fn() },
    $queryRaw:jest.fn(),
  };
  const db = { $transaction: jest.fn(async cb=>cb(tx)) };
  const controller = new ActionItemsController(db as any);
  beforeEach(()=>{
    jest.clearAllMocks();
    tx.product.findFirst.mockResolvedValue({leadAnalystId:'analyst',assistantAnalystId:null,projectManagerId:'lead'});
    tx.actionItem.findMany.mockResolvedValue([]);
    tx.approvalRequest.findMany.mockResolvedValue([]);
    tx.$queryRaw.mockResolvedValue([]);
  });
  it('allows only the project’s analysts to use the project-wide summary', async ()=>{
    await expect(controller.analystTasks(request('STAFF'),'project')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.analystTasks(request('BUSINESS_ANALYST','other'),'project')).rejects.toBeInstanceOf(NotFoundException);
    expect(tx.actionItem.findMany).not.toHaveBeenCalled();
  });
  it('exposes ownership, assignment date and current review without leaking linked records from another scope', async ()=>{
    tx.actionItem.findMany.mockResolvedValue([{id:'task',title:'Client handoff', status:'IN_PROGRESS',assigneeId:'staff',assignee:{name:'Daniel'}, requirement:{id:'req',title:'Handoff',organisationId:'company',productId:'project'}, dependsOnTask:{id:'private',title:'Private draft',organisationId:'company',productId:'project',visibility:'PRIVATE'}}]);
    tx.approvalRequest.findMany.mockResolvedValue([{targetId:'task',requesterUserId:'staff'}]);
    tx.$queryRaw.mockResolvedValue([{id:'task', assignedAt:new Date('2026-12-14T14:00:00Z')}]);
    await expect(controller.analystTasks(request('BUSINESS_ANALYST'),'project')).resolves.toEqual([{
      id:'task',title:'Client handoff', status:'IN_REVIEW',assignee:'Daniel',assignedAt:new Date('2026-12-14T14:00:00Z'),requirement:{id:'req',title:'Handoff'},dependency:null,
    }]);
    expect(tx.actionItem.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organisationId:'company',productId:'project',visibility:'SHARED'}}));
  });
  it('blocks creating assigned shared tasks from the BA role even without a manager', async ()=>{
    await expect(controller.create(request('BUSINESS_ANALYST'),'project',{title:'Direct task',visibility:'SHARED',assigneeId:'staff'})).rejects.toBeInstanceOf(ForbiddenException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});
