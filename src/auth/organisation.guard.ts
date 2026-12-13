import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { staffWorkspaceAllows } from './staff-workspace';
import { isExecutive, visibleProjectScope } from './project-scope';
import { PrismaService } from '../database/prisma.service';
import { BearerAuthGuard } from './bearer-auth.guard';
export interface AuthenticatedRequest {
  user?: { sub?: string };
  params?: Record<string, string>;
  method?: string;
  route?: { path?: string };
  headers: Record<string, string | string[] | undefined>;
  organisationMembership?: { organisationId: string; role: string; userId: string; companySetupOnly?: boolean; businessRole?: string | null };
}
const recordProjectTables = {
  actionItemId: 'ActionItem', taskId: 'ActionItem', requirementId: 'Requirement',
  feedbackId: 'Feedback', releaseId: 'Release', deploymentId: 'Deployment',
  initiativeId: 'Initiative', stakeholderId: 'Stakeholder', cycleId: 'UatCycle',
  benefitId: 'BenefitMeasure', metricId: 'Metric', importId: 'DocumentImport',
  candidateId: 'DocumentCandidate', trackerId: 'PersonalTracker',
} as const;

@Injectable()
export class OrganisationGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService, private readonly bearer: BearerAuthGuard) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    await this.bearer.canActivate(context);
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const userId = req.user?.sub;
    const raw = req.headers['x-organisation-id'];
    const organisationId = Array.isArray(raw) ? raw[0] : raw;
    // The organisation header is only a selector; membership is always verified server-side.
    if (!userId) throw new UnauthorizedException('Authenticated identity is required.');
    if (!organisationId) throw new ForbiddenException('Select an organisation.');
    const membership = await this.prisma.membership.findUnique({
      where: { organisationId_userId: { organisationId, userId } },
      select: { organisationId: true, userId: true, role: true, companySetupOnly: true, businessRole: true },
    });
    if (!membership) throw new ForbiddenException('You are not a member of this organisation.');
    // ROLE_ADMIN is restricted to explicitly annotated directory / job-function routes.
    // It cannot access project data merely by supplying the organisation header.
    if (membership.role === 'ROLE_ADMIN' && Reflect.getMetadata('allowRoleAdministrator', context.getHandler()) !== true) {
      throw new ForbiddenException('Role administrators can only manage organisation job functions.');
    }
    if (membership.companySetupOnly && Reflect.getMetadata('allowCompanySetupOwner', context.getHandler()) !== true) {
      throw new ForbiddenException('Company setup owners can only manage their organisation and team.');
    }
    const params = req.params ?? {};
    const path = req.route?.path ?? '';
    const staff = membership.businessRole === 'STAFF';
    if (staff && !staffWorkspaceAllows(req.method, path)) {
      throw new ForbiddenException('Staff access is limited to assigned work and team communications.');
    }
    let productId: string | undefined = params.productId;
    if (!productId) {
      const record = Object.entries(recordProjectTables).find(([key]) => params[key]);
      const table = record?.[1] ?? (params.id && /(?:^|\/)conversations\/:id(?:\/|$)/.test(path) ? 'Conversation' : undefined);
      const recordId = record ? params[record[0]] : params.id;
      if (table && recordId) {
        const [linked] = await this.prisma.$queryRaw<{ productId: string }[]>`
          SELECT "productId" FROM ${Prisma.raw('"' + table + '"')} WHERE id = ${recordId} AND "organisationId" = ${organisationId}
        `;
        productId = linked?.productId;
      } else if (params.actionId && path.includes('/personal-actions/')) {
        const action = await this.prisma.personalActionItem.findFirst({
          where: { id: params.actionId, organisationId }, select: { tracker: { select: { productId: true } } },
        });
        productId = action?.tracker.productId;
      } else if (params.milestoneId) {
        const milestone = await this.prisma.initiativeMilestone.findFirst({
          where: { id: params.milestoneId, initiative: { organisationId } }, select: { initiative: { select: { productId: true } } },
        });
        productId = milestone?.initiative.productId;
      }
    }
    if (productId) {
      const project = await this.prisma.product.findFirst({
        where: { id: productId, organisationId },
        select: { leadAnalystId: true, assistantAnalystId: true },
      });
      if (project?.leadAnalystId || (staff && project)) {
        const executive = isExecutive(membership.businessRole);
        if (!executive && !await this.prisma.product.findFirst({
          where: { id: productId, organisationId, ...visibleProjectScope(membership) }, select: { id: true },
        })) throw new ForbiddenException('You are not assigned to this project.');
        const writes = req.method && !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
        const executiveConversationWrite =
          (req.method === 'POST' && /\/(?:products\/:productId\/conversations|conversations\/:id\/messages)$/.test(path))
          || (req.method === 'PATCH' && /\/conversations\/:id(?:\/(?:read|follow))?$/.test(path));
        if (writes && executive && !executiveConversationWrite && !/\/products\/:productId\/(?:project-manager|documents)(?:\/|$)/.test(path)) {
          throw new ForbiddenException('Executive access covers oversight, project-manager assignment, project conversations and documents, not project work.');
        }
        if (writes && membership.businessRole === 'BUSINESS_ANALYST' && project.leadAnalystId !== userId
          && /\/products\/:productId(?:$|\/(?:archive|restore|project-manager)(?:\/|$))/.test(path)) {
          throw new ForbiddenException('Only the lead Business Analyst can change the project handoff.');
        }
      }
    }
    req.organisationMembership = membership;
    return true;
  }
}
