import { TaskReviewController } from './task-review.controller';
import { ActionItemsController } from './action-items.controller';
import { staffWorkspaceAllows } from '../auth/staff-workspace';

const user={organisationMembership:{organisationId:'org',userId:'staff1',businessRole:'STAFF',role:'CONTRIBUTOR'}} as any;
const file={buffer:Buffer.from('%PDF-1.4 synthetic example'),originalname:'proof.pdf',size:25};
function setup(){
 const tx={$queryRaw:jest.fn().mockResolvedValue([{id:'prod'}]),
  product:{findFirst:jest.fn().mockResolvedValue({id:'prod',projectManagerId:'manager1'})},
  actionItem:{findFirst:jest.fn().mockResolvedValue({id:'task',productId:'prod',title:'Review handoff',status:'IN_PROGRESS'})},
  membership:{findUnique:jest.fn().mockResolvedValue({businessRole:'PROJECT_MANAGER'})},
  approvalRequest:{findFirst:jest.fn().mockResolvedValue(null),create:jest.fn().mockResolvedValue({id:'review',status:'PENDING'})},
  projectDocument:{findFirst:jest.fn().mockResolvedValue(null),create:jest.fn().mockResolvedValue({id:'file1'})},
  auditLog:{create:jest.fn()},notification:{create:jest.fn()}};
 const db={actionItem:tx.actionItem,$transaction:jest.fn(async(f)=>f(tx))};
 return {tx,db,controller:new TaskReviewController(db as any)};
}
it('archives the file and links it to the review, in the same transaction',async()=>{
 const {tx,controller}=setup();
 await expect(controller.submit(user,'task',{note:'Completed the fictional handoff.'},file)).resolves.toEqual({submitted:true,reviewId:'review',status:'PENDING'});
 expect(tx.projectDocument.create).toHaveBeenCalledWith({data:expect.objectContaining({organisationId:'org',productId:'prod',uploadedById:'staff1',fileName:'proof.pdf'}),select:{id:true}});
 expect(tx.approvalRequest.create).toHaveBeenCalledWith({data:expect.objectContaining({targetId:'task',requesterUserId:'staff1',submittedDocumentId:'file1'})});
 expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
});
it('reuses the exact archived file on a later review rather than duplicating the bytes',async()=>{
 const {tx,controller}=setup();tx.projectDocument.findFirst.mockResolvedValueOnce({id:'earlier-file'});
 await controller.submit(user,'task',{note:'Attached the same evidence.'},file);
 expect(tx.projectDocument.create).not.toHaveBeenCalled();
 expect(tx.approvalRequest.create).toHaveBeenCalledWith({data:expect.objectContaining({submittedDocumentId:'earlier-file'})});
});
it('does not archive a file for an unassigned task or an invalid upload',async()=>{
 const one=setup();one.tx.actionItem.findFirst.mockResolvedValueOnce(null);
 await expect(one.controller.submit(user,'other',{note:'Completed.'},file)).rejects.toThrow();
 expect(one.tx.projectDocument.create).not.toHaveBeenCalled();
 const two=setup();
 await expect(two.controller.submit(user,'task',{note:'Completed.'},{...file,originalname:'script.html'})).rejects.toThrow('Supported files');
 expect(two.tx.approvalRequest.create).not.toHaveBeenCalled();
});
it('rejects downloading another reviewed file even if its ID is known',async()=>{
 const {db,tx}=setup();const controller=new ActionItemsController(db as any);
 await expect(controller.staffSubmissionFile(user,'task','foreign-review')).rejects.toThrow('Submission file not found.');
 expect(tx.approvalRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:expect.objectContaining({id:'foreign-review',organisationId:'org',productId:'prod',targetId:'task',requesterUserId:'staff1',submittedDocument:{organisationId:'org',productId:'prod'}})}));
});
it('keeps the general Project Documents route off-limits for staff',()=>{
 expect(staffWorkspaceAllows('GET','/api/action-items/:actionItemId/submission-file/:reviewId')).toBe(true);
 expect(staffWorkspaceAllows('GET','/api/staff/work-done')).toBe(true);
 expect(staffWorkspaceAllows('GET','/api/products/:productId/documents/:documentId/download')).toBe(false);
});

it('counts and lists only the staff member’s completed shared tasks across this workspace',async()=>{
 const items={count:jest.fn().mockResolvedValue(30),findMany:jest.fn().mockResolvedValue([
  {id:'t1',title:'First task',productId:'p1',product:{name:'Project one'}},
  {id:'t2',title:'Second task',productId:'p2',product:{name:'Project two'}},
 ])};
 const controller=new ActionItemsController({actionItem:items,$transaction:async(p:Promise<unknown>[])=>Promise.all(p)} as any);
 const result=await controller.staffHistory(user,'1');
 expect(result).toEqual({total:30,rows:[{id:'t1',title:'First task',productId:'p1',projectName:'Project one'},{id:'t2',title:'Second task',productId:'p2',projectName:'Project two'}],hasMore:true});
 expect(items.count).toHaveBeenCalledWith({where:{organisationId:'org',assigneeId:'staff1',visibility:'SHARED',status:'DONE',product:{organisationId:'org'}}});
});
