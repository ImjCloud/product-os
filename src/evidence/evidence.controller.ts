import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { EvidenceItem, Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';
import { visibleActionItemFilter } from '../action-items/action-item-access';
import { visibleEvidenceSql } from './evidence-access';
import { resolveNotificationTarget } from '../notifications/notification-access';

const TARGETS = ['INITIATIVE','REQUIREMENT','ACTION_ITEM','DECISION','RISK','DEPENDENCY','STAKEHOLDER','ISSUE','CHANGE_REQUEST','PROCESS_ANALYSIS','TEST_CASE','TEST_EXECUTION','RELEASE','DEPLOYMENT','BENEFIT'] as const;
const TARGET_ENTITIES:Record<string,string>={INITIATIVE:'Initiative',REQUIREMENT:'Requirement',ACTION_ITEM:'ActionItem',DECISION:'Decision',RISK:'Risk',DEPENDENCY:'Dependency',STAKEHOLDER:'Stakeholder',ISSUE:'Issue',CHANGE_REQUEST:'ChangeRequest',PROCESS_ANALYSIS:'ProcessAnalysis',TEST_CASE:'TestCase',TEST_EXECUTION:'TestExecution',RELEASE:'Release',DEPLOYMENT:'Deployment',BENEFIT:'BenefitMeasure'};
const TYPES = ['DOCUMENT','SCREENSHOT','TEST_RESULT','APPROVAL','MEETING_NOTE','REPORT','URL','OTHER'] as const;
const STATUSES = ['UNVERIFIED','VERIFIED','REJECTED'] as const;
@Controller('products/:productId/evidence')
@UseGuards(OrganisationGuard)
export class EvidenceController {
  constructor(private readonly prisma: PrismaService) {}
  private async product(productId:string, organisationId:string) {
    const row=await this.prisma.product.findFirst({where:{id:productId,organisationId,archivedAt:null},select:{id:true}});
    if(!row) throw new NotFoundException('Product not found.');
  }
  private async targetExists(type:string,id:string,productId:string,organisationId:string,userId:string) {
    const found=await resolveNotificationTarget(this.prisma,organisationId,userId,TARGET_ENTITIES[type]||null,id);
    if(!found||found.productId!==productId)throw new BadRequestException('The linked record does not exist or is unavailable in this product and organisation.');
  }

  private async linkedInitiative(type:string,id:string,productId:string,organisationId:string):Promise<string|null> {
    if(type==='INITIATIVE') return id;
    const models:Record<string,string>={REQUIREMENT:'requirement',ACTION_ITEM:'actionItem',DECISION:'decision',RISK:'risk',DEPENDENCY:'dependency',STAKEHOLDER:'stakeholder',ISSUE:'issue',CHANGE_REQUEST:'changeRequest',PROCESS_ANALYSIS:'processAnalysis',TEST_CASE:'testCase',BENEFIT:'benefitMeasure'};
    const model=models[type]; if(!model)return null;
    const row=await (this.prisma as any)[model].findFirst({where:{id,productId,organisationId},select:{initiativeId:true}});
    return row?.initiativeId||null;
  }
  @Get('coverage') async coverage(@Req() req:AuthenticatedRequest,@Param('productId') productId:string) {
    const org=req.organisationMembership!.organisationId; await this.product(productId,org);
    const [evidence,requirements,testCases,releases,decisions,risks,changes,processes]=await Promise.all([
      this.prisma.$queryRaw<Pick<EvidenceItem,'targetType'|'targetId'|'verificationStatus'>[]>(Prisma.sql`SELECT e."targetType", e."targetId", e."verificationStatus" FROM "EvidenceItem" e WHERE e."productId" = ${productId} AND ${visibleEvidenceSql(org,req.organisationMembership!.userId)}`),
      this.prisma.requirement.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.testCase.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.release.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.decision.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.risk.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.changeRequest.findMany({where:{organisationId:org,productId},select:{id:true}}),
      this.prisma.processAnalysis.findMany({where:{organisationId:org,productId},select:{id:true}}),
    ]);
    const coverage=[['Requirements','REQUIREMENT',requirements],['Test cases','TEST_CASE',testCases],['Releases','RELEASE',releases],['Decisions','DECISION',decisions],['Risks','RISK',risks],['Change requests','CHANGE_REQUEST',changes],['Process analyses','PROCESS_ANALYSIS',processes]] as const;
    const byType=coverage.map(([label,type,records])=>{const linked=new Set(evidence.filter(x=>x.targetType===type).map(x=>x.targetId));const covered=records.filter(x=>linked.has(x.id)).length;return {label,targetType:type,total:records.length,covered,withoutEvidence:records.length-covered,coveragePercent:records.length?Math.round(covered/records.length*100):null};});
    return {generatedAt:new Date().toISOString(),summary:{total:evidence.length,verified:evidence.filter(x=>x.verificationStatus==='VERIFIED').length,unverified:evidence.filter(x=>x.verificationStatus==='UNVERIFIED').length,rejected:evidence.filter(x=>x.verificationStatus==='REJECTED').length},byType};
  }
  @Get('targets') async targetOptions(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Query('targetType') targetType:string) {
    const org=req.organisationMembership!.organisationId; await this.product(productId,org);
    if(!(TARGETS as readonly string[]).includes(targetType)) throw new BadRequestException('Choose a supported evidence target type.');
    const config:Record<string,{model:string;select:any;label:(row:any)=>string}>={
      INITIATIVE:{model:'initiative',select:{id:true,name:true},label:r=>r.name}, REQUIREMENT:{model:'requirement',select:{id:true,title:true},label:r=>r.title}, ACTION_ITEM:{model:'actionItem',select:{id:true,title:true},label:r=>r.title},
      DECISION:{model:'decision',select:{id:true,title:true},label:r=>r.title}, RISK:{model:'risk',select:{id:true,title:true},label:r=>r.title}, DEPENDENCY:{model:'dependency',select:{id:true,title:true},label:r=>r.title},
      STAKEHOLDER:{model:'stakeholder',select:{id:true,name:true,role:true},label:r=>`${r.name}${r.role?` · ${r.role}`:''}`}, ISSUE:{model:'issue',select:{id:true,title:true},label:r=>r.title},
      CHANGE_REQUEST:{model:'changeRequest',select:{id:true,title:true},label:r=>r.title}, PROCESS_ANALYSIS:{model:'processAnalysis',select:{id:true,title:true},label:r=>r.title}, TEST_CASE:{model:'testCase',select:{id:true,key:true,title:true},label:r=>`${r.key} · ${r.title}`},
      TEST_EXECUTION:{model:'testExecution',select:{id:true,status:true,executedAt:true},label:r=>`${r.status} · ${new Date(r.executedAt).toLocaleString()}`}, RELEASE:{model:'release',select:{id:true,version:true,status:true},label:r=>`${r.version} · ${r.status}`},
      DEPLOYMENT:{model:'deployment',select:{id:true,environment:true,status:true,createdAt:true},label:r=>`${r.environment} · ${r.status} · ${new Date(r.createdAt).toLocaleDateString()}`}, BENEFIT:{model:'benefitMeasure',select:{id:true,title:true},label:r=>r.title}
    };
    const c=config[targetType]; const rows=await (this.prisma as any)[c.model].findMany({where:{organisationId:org,productId,...(targetType==='ACTION_ITEM'?visibleActionItemFilter(req.organisationMembership!.userId):targetType==='TEST_EXECUTION'?{testCase:{organisationId:org,productId}}:targetType==='DEPLOYMENT'?{release:{organisationId:org,productId}}:{})},select:c.select,orderBy:{createdAt:'desc'},take:300});
    return rows.map((row:any)=>({id:row.id,label:c.label(row)}));
  }
  @Get() async list(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Query('targetType') targetType?:string,@Query('targetId') targetId?:string,@Query('initiativeId') initiativeId?:string) {
    const org=req.organisationMembership!.organisationId; await this.product(productId,org);
    if(targetType && !(TARGETS as readonly string[]).includes(targetType))throw new BadRequestException('Unsupported evidence target type.');
    return this.prisma.$queryRaw<EvidenceItem[]>(Prisma.sql`SELECT e.* FROM "EvidenceItem" e
      WHERE e."productId" = ${productId} AND ${visibleEvidenceSql(org,req.organisationMembership!.userId)}
      ${targetType ? Prisma.sql`AND e."targetType" = ${targetType}` : Prisma.empty}
      ${targetId ? Prisma.sql`AND e."targetId" = ${targetId}` : Prisma.empty}
      ${initiativeId ? Prisma.sql`AND e."initiativeId" = ${initiativeId}` : Prisma.empty}
      ORDER BY e."createdAt" DESC, e.id DESC LIMIT 250`);
  }
  @Get(':id/target') async target(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Param('id') id:string) {
    const evidence=await this.detail(req,productId,id);
    const target=await resolveNotificationTarget(this.prisma,req.organisationMembership!.organisationId,req.organisationMembership!.userId,TARGET_ENTITIES[evidence.targetType]||null,evidence.targetId);
    if(!target||target.productId!==productId)throw new NotFoundException('The linked record is no longer available.');
    return {available:true,target};
  }
  @Get(':id') async detail(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Param('id') id:string) {
    const org=req.organisationMembership!.organisationId;await this.product(productId,org);
    const [row]=await this.prisma.$queryRaw<EvidenceItem[]>(Prisma.sql`SELECT e.* FROM "EvidenceItem" e WHERE e.id = ${id} AND e."productId" = ${productId} AND ${visibleEvidenceSql(org,req.organisationMembership!.userId)}`);
    if(!row)throw new NotFoundException('Evidence record not found.');
    return row;
  }

  @Post() async create(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Body() body:any) {
    assertCanWrite(req); const org=req.organisationMembership!.organisationId; await this.product(productId,org);
    const parsed=z.object({title:z.string().trim().min(2).max(180),evidenceType:z.enum(TYPES).default('DOCUMENT'),targetType:z.enum(TARGETS),targetId:z.string().min(1).max(100),initiativeId:z.string().max(100).nullable().optional(),description:z.string().max(10000).optional(),sourceUrl:z.string().url().max(2000).refine(value=>['http:','https:'].includes(new URL(value).protocol),'Only HTTP and HTTPS source links are allowed.').nullable().optional(),referenceCode:z.string().max(180).nullable().optional(),capturedAt:z.string().datetime().nullable().optional(),ownerLabel:z.string().max(160).nullable().optional()}).strict().safeParse(body);
    if(!parsed.success)throw new BadRequestException(parsed.error.flatten()); const d=parsed.data;
    await this.targetExists(d.targetType,d.targetId,productId,org,req.organisationMembership!.userId);
    const linkedInitiativeId=await this.linkedInitiative(d.targetType,d.targetId,productId,org);
    if(d.initiativeId&&linkedInitiativeId&&linkedInitiativeId!==d.initiativeId)throw new BadRequestException('Evidence initiative must match the initiative already linked to its target record.');
    const effectiveInitiativeId=d.initiativeId||linkedInitiativeId;
    if(effectiveInitiativeId){const initiative=await this.prisma.initiative.findFirst({where:{id:effectiveInitiativeId,productId,organisationId:org},select:{id:true}});if(!initiative)throw new BadRequestException('Initiative must belong to the same product and organisation.');}
    return this.prisma.$transaction(async tx=>{const row=await tx.evidenceItem.create({data:{organisationId:org,productId,title:d.title,evidenceType:d.evidenceType,targetType:d.targetType,targetId:d.targetId,initiativeId:effectiveInitiativeId,description:d.description||'',sourceUrl:d.sourceUrl||null,referenceCode:d.referenceCode||null,capturedAt:d.capturedAt?new Date(d.capturedAt):null,ownerLabel:d.ownerLabel||null}});await tx.auditLog.create({data:{organisationId:org,actorUserId:req.organisationMembership!.userId,entityType:'EvidenceItem',entityId:row.id,action:'CREATED',after:row as Prisma.InputJsonValue}});return row;});
  }
  @Patch(':id/verification') async verify(@Req() req:AuthenticatedRequest,@Param('productId') productId:string,@Param('id') id:string,@Body() body:any) {
    assertCanWrite(req);const org=req.organisationMembership!.organisationId;await this.product(productId,org);
    const parsed=z.object({verificationStatus:z.enum(STATUSES),verificationNotes:z.string().max(5000).optional()}).strict().safeParse(body);if(!parsed.success)throw new BadRequestException(parsed.error.flatten());
    const before=await this.detail(req,productId,id);
    return this.prisma.$transaction(async tx=>{const row=await tx.evidenceItem.update({where:{id},data:parsed.data});await tx.auditLog.create({data:{organisationId:org,actorUserId:req.organisationMembership!.userId,entityType:'EvidenceItem',entityId:id,action:'VERIFICATION_UPDATED',before:before as Prisma.InputJsonValue,after:row as Prisma.InputJsonValue}});return row;});
  }
}
