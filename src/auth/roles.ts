import { ForbiddenException } from '@nestjs/common';
import { AuthenticatedRequest } from './organisation.guard';
export const WORKSPACE_WRITE_ROLES = ['OWNER', 'ADMIN', 'PRODUCT_MANAGER', 'CONTRIBUTOR'] as const;
const WRITE_ROLES = new Set<string>(WORKSPACE_WRITE_ROLES);
export const canWriteWorkspace = (role: string) => WRITE_ROLES.has(role);
export function assertCanWrite(req: AuthenticatedRequest): void {
  if (!req.organisationMembership || !canWriteWorkspace(req.organisationMembership.role)) {
    throw new ForbiddenException('Your organisation role cannot make changes.');
  }
}

export function assertCanStartProject(req: AuthenticatedRequest): void {
  assertCanWrite(req);
  if (req.organisationMembership?.businessRole === 'STAFF') {
    throw new ForbiddenException('Staff receive assigned work and cannot create projects.');
  }
}
