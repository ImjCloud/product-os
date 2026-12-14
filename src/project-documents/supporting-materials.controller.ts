import { Controller, Get, Header, NotFoundException, Param, Req, StreamableFile, UseGuards } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { OrganisationGuard, type AuthenticatedRequest } from '../auth/organisation.guard';
import { PrismaService } from '../database/prisma.service';
import { visibleEvidenceSql } from '../evidence/evidence-access';
import { canReadProjectDocuments } from './project-document-access';
import { safeMaterialUrl } from './supporting-materials';

type Target = { taskId: string } | { requirementId: string };
type VisibleMaterial = { id:string;kind:string;label:string;fileName:string|null;version:number|null;url:string|null };
const select = { id:true,label:true,sourceUrl:true,shareWithAssignee:true,document:{select:{id:true,title:true,fileName:true,version:true,organisationId:true,productId:true}},
  evidenceId:true } satisfies Prisma.SupportingMaterialSelect;

@Controller()
@UseGuards(OrganisationGuard)
export class SupportingMaterialsController {
  constructor(private readonly prisma:PrismaService){}

  @Get('action-items/:actionItemId/supporting-materials')
  @Header('Cache-Control','private, no-store')
  async taskMaterials(@Req() req:AuthenticatedRequest,@Param('actionItemId') taskId:string){
    return this.prisma.$transaction(db=>this.materials(db,req,{taskId}),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }

  @Get('requirements/:requirementId/supporting-materials')
  @Header('Cache-Control','private, no-store')
  async requirementMaterials(@Req() req:AuthenticatedRequest,@Param('requirementId') requirementId:string){
    return this.prisma.$transaction(db=>this.materials(db,req,{requirementId}),{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
  }

  @Get('action-items/:actionItemId/supporting-materials/:materialId/download')
  @Header('Cache-Control','private, no-store')
  taskFile(@Req() req:AuthenticatedRequest,@Param('actionItemId') taskId:string,@Param('materialId') id:string){return this.download(req,{taskId},id);}

  @Get('requirements/:requirementId/supporting-materials/:materialId/download')
  @Header('Cache-Control','private, no-store')
  requirementFile(@Req() req:AuthenticatedRequest,@Param('requirementId') requirementId:string,@Param('materialId') id:string){return this.download(req,{requirementId},id);}

  private async access(db:Prisma.TransactionClient, req:AuthenticatedRequest, target:Target){
    const { organisationId,userId,businessRole }=req.organisationMembership!;
    const projectSelection={archivedAt:true,projectManagerId:true,leadAnalystId:true,assistantAnalystId:true} as const;
    if('taskId' in target){
      const task=await db.actionItem.findFirst({where:{id:target.taskId,organisationId,product:{organisationId}},
        select:{id:true,productId:true,visibility:true,status:true,assigneeId:true,createdById:true,product:{select:projectSelection},
          requirement:{select:{id:true,organisationId:true,productId:true}}}});
      if(!task|| (task.product.archivedAt&&task.status!=='DONE') || (task.visibility==='PRIVATE'&&task.createdById!==userId)) throw new NotFoundException('Task materials are unavailable.');
      const privileged=canReadProjectDocuments(businessRole,userId,task.product);
      if(!privileged && !(task.visibility==='SHARED'&&task.assigneeId===userId)) throw new NotFoundException('Task materials are unavailable.');
      const where:Prisma.SupportingMaterialWhereInput={OR:[{actionItemId:task.id}]};
      const linked=task.requirement;
      if(linked?.organisationId===organisationId&&linked.productId===task.productId) where.OR!.push({requirementId:linked.id});
      if(!privileged){where.shareWithAssignee=true;where.evidenceId=null;}
      return {where,organisationId,productId:task.productId,userId};
    }
    const requirement=await db.requirement.findFirst({where:{id:target.requirementId,organisationId,product:{organisationId}},select:{id:true,productId:true,product:{select:projectSelection}}});
    if(!requirement||!canReadProjectDocuments(businessRole,userId,requirement.product)) throw new NotFoundException('Requirement materials are unavailable.');
    return {where:{requirementId:requirement.id} as Prisma.SupportingMaterialWhereInput,organisationId,productId:requirement.productId,userId};
  }

  private async materials(db:Prisma.TransactionClient, req:AuthenticatedRequest,target:Target){
    const {where,organisationId,productId,userId}=await this.access(db,req,target);
    const rows=await db.supportingMaterial.findMany({where,select,orderBy:[{createdAt:'asc'},{id:'asc'}]});
    const evidenceIds=rows.flatMap(row=>row.evidenceId?[row.evidenceId]:[]);
    const evidence=evidenceIds.length?await db.$queryRaw<{id:string;title:string;sourceUrl:string|null}[]>(Prisma.sql`
      SELECT e.id,e.title,e."sourceUrl" FROM "EvidenceItem" e WHERE e."productId"=${productId}
      AND e.id IN (${Prisma.join(evidenceIds)}) AND ${visibleEvidenceSql(organisationId,userId)}
    `):[];
    const byId=new Map(evidence.map(item=>[item.id,item]));
    return rows.flatMap<VisibleMaterial>(row=>{
      if(row.document?.organisationId===organisationId&&row.document.productId===productId) return [{
        id:row.id, kind:'DOCUMENT', label:row.document.title, fileName:row.document.fileName, version:row.document.version, url:null as string|null,
      }];
      const item=row.evidenceId?byId.get(row.evidenceId):undefined;
      if(!item&&!row.sourceUrl)return [];
      const url=item?.sourceUrl||row.sourceUrl;
      return [{id:row.id,kind:item?'EVIDENCE':'LINK',label:item?.title||row.label||'Reference',fileName:null,version:null,
        url:url&&safeMaterialUrl.safeParse(url).success?url:null}];
    });
  }

  private async download(req:AuthenticatedRequest,target:Target,id:string){
    const file=await this.prisma.$transaction(async db=>{
      const {where,organisationId,productId}=await this.access(db,req,target);
      const row=await db.supportingMaterial.findFirst({where:{...where,id,document:{organisationId,productId}},
        select:{document:{select:{fileContent:true,fileName:true}}}});
      return row?.document;
    },{isolationLevel:Prisma.TransactionIsolationLevel.RepeatableRead});
    if(!file)throw new NotFoundException('Supporting file is unavailable.');
    const name=encodeURIComponent(file.fileName.replace(/[\r\n'"\\]/g,'_'));
    return new StreamableFile(Buffer.from(file.fileContent),{type:'application/octet-stream',disposition:`attachment; filename*=UTF-8''${name}`});
  }
}
