import { taskDisplayState,taskStateLabel } from '../../apps/web/lib/task-display-state';
describe('Clear task statuses',()=>{
  it('distinguishes a pending task from a pending review',()=>{
    expect(taskStateLabel(taskDisplayState('TODO',null))).toBe('Pending');
    expect(taskStateLabel(taskDisplayState('IN_PROGRESS','PENDING'))).toBe('Awaiting review');
  });
  it('only shows Returned while the assignee still needs to resume',()=>{
    expect(taskDisplayState('IN_PROGRESS','REJECTED',true)).toBe('RETURNED');
    expect(taskDisplayState('IN_PROGRESS','REJECTED',false)).toBe('IN_PROGRESS');
  });
  it('keeps completed work distinct from approvals',()=>{
    expect(taskStateLabel(taskDisplayState('DONE','APPROVED'))).toBe('Completed');
    expect(taskStateLabel(taskDisplayState('DONE','PENDING'))).toBe('Completed');
  });
});
