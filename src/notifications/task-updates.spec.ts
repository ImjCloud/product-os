import { BadRequestException } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import type { AuthenticatedRequest } from '../auth/organisation.guard';
import { staffWorkspaceAllows } from '../auth/staff-workspace';
import { newTaskUpdates, type TaskUpdate } from '../../apps/web/lib/task-updates';

const request=(businessRole:string)=>({organisationMembership:{organisationId:'pilot',userId:'owner',businessRole}}) as AuthenticatedRequest;
const row=(id:string,type:TaskUpdate['type']='ACTION_ASSIGNED'):TaskUpdate=>({id,body:'Fictional handoff',type});

describe('In-app task alerts',()=>{
  it('does not replay old notifications on first open',async()=>{
    const db={$queryRaw:jest.fn()};
    const result=await new NotificationsController(db as any).taskUpdates(request('STAFF'));
    expect(result.items).toEqual([]);
    expect(new Date(result.since).getTime()).toBeLessThanOrEqual(Date.now());
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
  it('only emits action types once and caps each set of pop-ups',()=>{
    const seen=new Set<string>();
    const items=[row('1'),row('2','TASK_REVIEW_REQUESTED'),row('3'),row('4')];
    expect(newTaskUpdates(items,seen).map(r=>r.id)).toEqual(['1','2','3']);
    expect(newTaskUpdates(items,seen)).toEqual([]);
    expect(newTaskUpdates([row('5'),row('5')],seen)).toHaveLength(1);
  });
  it('checks live assignments and pending reviews in the authenticated workspace',async()=>{
    const db={$queryRaw:jest.fn().mockResolvedValue([row('1')])};
    const controller=new NotificationsController(db as any);
    const since=new Date().toISOString();
    await expect(controller.taskUpdates(request('PROJECT_MANAGER'),since)).resolves.toEqual({since,items:[row('1')]});
    const [parts,...values]=db.$queryRaw.mock.calls[0];
    const sql=parts.join('');
    expect(sql).toContain('a."assigneeId"');
    expect(sql).toContain('p."projectManagerId"');
    expect(sql).toContain("r.status = 'PENDING'");
    expect(sql).toContain('n."readAt" IS NULL');
    expect(values).toEqual(expect.arrayContaining(['pilot','owner',true]));
    await expect(controller.taskUpdates(request('STAFF'),'wrong')).rejects.toBeInstanceOf(BadRequestException);
    expect(staffWorkspaceAllows('GET','/api/notifications/task-updates')).toBe(true);
    expect(staffWorkspaceAllows('POST','/api/notifications/task-updates')).toBe(false);
  });
});
