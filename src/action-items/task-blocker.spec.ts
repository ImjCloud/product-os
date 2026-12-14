import { needsBlockerResolution, taskBlockerState } from './task-blocker';

describe('Task blocker state', () => {
  it('never treats an old event as active when the task is not blocked', () => {
    expect(taskBlockerState('IN_PROGRESS', { kind:'BLOCKER_MANAGER_REQUESTED', body:'Old note' })).toBeNull();
    expect(taskBlockerState('BLOCKED', { kind:'BLOCKER_RESOLVED', body:'Old clearance' })).toEqual({ state:'ASSIGNEE_BLOCKED', note:null });
  });
  it('requires resolution for assigned blocked work, including unassigning or making it private as a workaround', () => {
    const task = { visibility:'SHARED', status:'BLOCKED', assigneeId:'staff-a' };
    expect(needsBlockerResolution(task,'IN_PROGRESS')).toBe(true);
    expect(needsBlockerResolution(task,'DONE')).toBe(true);
    expect(needsBlockerResolution(task,undefined,'PRIVATE')).toBe(true);
    expect(needsBlockerResolution(task,undefined,undefined,null)).toBe(true);
    expect(needsBlockerResolution(task,'BLOCKED','SHARED','staff-b')).toBe(false);
    expect(needsBlockerResolution({...task,assigneeId:null},'IN_PROGRESS')).toBe(false);
  });
});
