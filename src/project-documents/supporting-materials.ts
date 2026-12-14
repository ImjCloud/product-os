import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { canReadProjectDocuments } from './project-document-access';
import { visibleEvidenceSql } from '../evidence/evidence-access';

const label = z.string().trim().min(1).max(180);
const sourceId = z.string().trim().min(1).max(128);
export const safeMaterialUrl = z.string().trim().max(1200).refine(value=>{
  if (/[\r\n\t]/.test(value)) return false;
  try { const url = new URL(value); return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password; }
  catch { return false; }
}, 'Enter a complete web link without a username or password.');
export const supportingMaterialsSchema = z.array(z.discriminatedUnion('kind', [
  z.object({kind:z.literal('DOCUMENT'),id:sourceId,shareWithAssignee:z.boolean().optional()}).strict(),
  z.object({kind:z.literal('EVIDENCE'),id:sourceId}).strict(),
  z.object({kind:z.literal('LINK'),label,url:safeMaterialUrl,shareWithAssignee:z.boolean().optional()}).strict(),
])).max(12).optional();
type Items = NonNullable<z.infer<typeof supportingMaterialsSchema>>;
type Scope = { organisationId:string; productId:string; userId:string; businessRole?:string|null };
type Target = { requirementId:string } | { actionItemId:string };
export async function attachSupportingMaterials(db:Prisma.TransactionClient, scope:Scope, target:Target, materials?:Items) {
  if (!materials?.length) return;
  const { organisationId, productId, userId, businessRole } = scope;
  const project=await db.product.findFirst({where:{id:productId,organisationId,archivedAt:null},select:{projectManagerId:true,leadAnalystId:true,assistantAnalystId:true}});
  if(!project||!canReadProjectDocuments(businessRole,userId,project)) throw new ForbiddenException('Supporting materials are available to the assigned project team.');
  const documents=materials.filter(item=>item.kind==='DOCUMENT').map(item=>item.id);
  const evidence=materials.filter(item=>item.kind==='EVIDENCE').map(item=>item.id);
  const [savedDocuments,visibleEvidence]=await Promise.all([
    documents.length?db.projectDocument.findMany({where:{organisationId,productId,id:{in:documents}},select:{id:true}}):[],
    evidence.length?db.$queryRaw<{id:string}[]>(Prisma.sql`SELECT e.id FROM "EvidenceItem" e WHERE e."productId" = ${productId}
      AND e.id IN (${Prisma.join(evidence)}) AND ${visibleEvidenceSql(organisationId,userId)}`):[],
  ]);
  if(savedDocuments.length!==new Set(documents).size||visibleEvidence.length!==new Set(evidence).size) throw new BadRequestException('Choose supporting materials from this project that you have access to.');
  const unique = new Set<string>();
  const rows:Prisma.SupportingMaterialCreateManyInput[]=[];
  for(const item of materials){
    const key=item.kind==='LINK'?'LINK:'+new URL(item.url).href:item.kind+':'+item.id;
    if(unique.has(key)) throw new BadRequestException('Remove duplicate supporting materials.');
    unique.add(key);
    rows.push({...target,...(item.kind==='DOCUMENT'?{documentId:item.id,shareWithAssignee:item.shareWithAssignee}:item.kind==='EVIDENCE'?{evidenceId:item.id}:{label:item.label,sourceUrl:new URL(item.url).href,shareWithAssignee:item.shareWithAssignee})});
  }
  await db.supportingMaterial.createMany({data:rows});
}
