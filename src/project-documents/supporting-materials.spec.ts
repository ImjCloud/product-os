import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { attachSupportingMaterials, supportingMaterialsSchema } from './supporting-materials';
import { staffWorkspaceAllows } from '../auth/staff-workspace';

describe('Supporting material access',()=>{
 const scope={organisationId:'company',productId:'sample',userId:'manager',businessRole:'PROJECT_MANAGER'};
 function db(){return {product:{findFirst:jest.fn().mockResolvedValue({projectManagerId:'manager'})},
  projectDocument:{findMany:jest.fn().mockResolvedValue([{id:'exact-v2'}])},$queryRaw:jest.fn().mockResolvedValue([]),
  supportingMaterial:{createMany:jest.fn().mockResolvedValue({count:1})}};}
 it('rejects unsafe link schemes, URL logins and implicit evidence sharing',()=>{
  for(const url of ['file:///tmp/sample','javascript:alert(1)','https://user:pass@example.test']){
   expect(supportingMaterialsSchema.safeParse([{kind:'LINK',label:'Help',url}]).success).toBe(false);
  }
  expect(supportingMaterialsSchema.safeParse([{kind:'EVIDENCE',id:'private',shareWithAssignee:true}]).success).toBe(false);
 });
 it('saves the selected document version without making a copy or sharing by default',async()=>{
  const tx=db();await attachSupportingMaterials(tx as any,scope,{actionItemId:'task'},[{kind:'DOCUMENT',id:'exact-v2'}]);
  expect(tx.projectDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({where:{organisationId:'company',productId:'sample',id:{in:['exact-v2']}}}));
  expect(tx.supportingMaterial.createMany).toHaveBeenCalledWith({data:[{actionItemId:'task',documentId:'exact-v2',shareWithAssignee:undefined}]});
 });
 it('rejects foreign documents, restricted evidence and unattached managers',async()=>{
  const tx=db();tx.projectDocument.findMany.mockResolvedValue([]);
  await expect(attachSupportingMaterials(tx as any,scope,{requirementId:'req'},[{kind:'DOCUMENT',id:'other-project'}])).rejects.toBeInstanceOf(BadRequestException);
  await expect(attachSupportingMaterials(tx as any,{...scope,userId:'another'}, {requirementId:'req'},[{kind:'LINK',label:'Notes',url:'https://example.test'}])).rejects.toBeInstanceOf(ForbiddenException);
  expect(tx.supportingMaterial.createMany).not.toHaveBeenCalled();
  expect(staffWorkspaceAllows('GET','/api/action-items/:actionItemId/supporting-materials/:materialId/download')).toBe(true);
  expect(staffWorkspaceAllows('GET','/api/products/:productId/documents')).toBe(false);
 });
});
