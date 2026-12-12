import { Prisma } from '@prisma/client';

export const DOCUMENT_VERSION_ALERT = 'PROJECT_DOCUMENT_VERSION_UPLOADED';
const EXECUTIVE_ROLES = ['CEO', 'CIO', 'EXECUTIVE'];
type DocumentProject = { projectManagerId: string | null; leadAnalystId: string | null; assistantAnalystId: string | null };

export function canReadProjectDocuments(role: string | null | undefined, userId: string, project: DocumentProject) {
  if (EXECUTIVE_ROLES.includes(role ?? '')) return true;
  if (role === 'PROJECT_MANAGER') return project.projectManagerId === userId;
  return role === 'BUSINESS_ANALYST' && (!project.leadAnalystId || project.leadAnalystId === userId || project.assistantAnalystId === userId);
}

/** m = current organisation membership; p = project. Reused for the audience and delivery-time access. */
export const projectDocumentMemberSql = Prisma.sql`
  m."organisationId" = p."organisationId" AND m.role <> 'ROLE_ADMIN' AND NOT m."companySetupOnly"
  AND (m."businessRole" IN (${Prisma.join(EXECUTIVE_ROLES)})
    OR (m."businessRole" = 'PROJECT_MANAGER' AND m."userId" = p."projectManagerId")
    OR (m."businessRole" = 'BUSINESS_ANALYST' AND
      (p."leadAnalystId" IS NULL OR m."userId" IN (p."leadAnalystId", p."assistantAnalystId"))))
`;
