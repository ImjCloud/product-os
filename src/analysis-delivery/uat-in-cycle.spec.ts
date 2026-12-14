import { AnalysisDeliveryController } from './analysis-delivery.controller';

const req = { organisationMembership:{ organisationId:'org',userId:'sam',role:'CONTRIBUTOR',businessRole:'PROJECT_MANAGER' } } as any;

function setup(){
 const tx = {uatCycle:{findFirst:jest.fn().mockResolvedValue({id:'cycle'})},
  requirement:{findFirst:jest.fn().mockResolvedValue({id:'r1'})},
  testCase:{create:jest.fn().mockResolvedValue({id:'test1'}),findFirst:jest.fn().mockResolvedValue({id:'old'})},
  testExecution:{create:jest.fn().mockResolvedValue({id:'execution1'})},
  auditLog:{create:jest.fn().mockResolvedValue({})}};
 const db={product:{findFirst:jest.fn().mockResolvedValue({id:'product'})},$transaction:jest.fn(async f=>f(tx))};
 return {c:new AnalysisDeliveryController(db as any),tx,db};
}
it('adds a linked test and records its result in one transaction without signing off',async()=>{
 const {c,tx,db}=setup();
 await expect(c.recordUatTest(req,'product','cycle',{test:{title:'Handoff owner',expectedResult:'Name is visible',requirementId:'r1'},status:'PASSED',actualResult:'Name shown.',evidenceUrl:'https://example.test/sample'})).resolves.toEqual({id:'execution1'});
 expect(db.$transaction).toHaveBeenCalledTimes(1);
 expect(tx.testCase.create).toHaveBeenCalledWith({data:expect.objectContaining({requirementId:'r1',organisationId:'org',productId:'product'})});
 expect(tx.testExecution.create).toHaveBeenCalledWith({data:expect.objectContaining({testCaseId:'test1',uatCycleId:'cycle',status:'PASSED',evidenceUrl:'https://example.test/sample'})});
 expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
});
it('records an existing test without creating a second case',async()=>{
 const {c,tx}=setup();await c.recordUatTest(req,'product','cycle',{testCaseId:'old',status:'BLOCKED'});
 expect(tx.testCase.create).not.toHaveBeenCalled();
 expect(tx.testExecution.create).toHaveBeenCalledWith({data:expect.objectContaining({testCaseId:'old',status:'BLOCKED'})});
});
it.each(['javascript:alert(1)','https://user:secret@example.test','invalid'])('rejects invalid evidence %s without writing',async evidenceUrl=>{
 const {c,db}=setup();await expect(c.recordUatTest(req,'product','cycle',{testCaseId:'old',status:'PASSED',evidenceUrl})).rejects.toThrow();
 expect(db.$transaction).not.toHaveBeenCalled();
});
it('rejects a test for a requirement outside this project',async()=>{
 const {c,tx}=setup();tx.requirement.findFirst.mockResolvedValueOnce(null);
 await expect(c.recordUatTest(req,'product','cycle',{test:{title:'Handoff owner',expectedResult:'Name is visible',requirementId:'elsewhere'},status:'PASSED'})).rejects.toThrow('Choose a requirement in this project.');
 expect(tx.testCase.create).not.toHaveBeenCalled();expect(tx.testExecution.create).not.toHaveBeenCalled();
});
