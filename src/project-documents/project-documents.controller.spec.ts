import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectDocumentsController } from './project-documents.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Project initiation document access and storage', () => {
  const org = 'org-a', project = 'project-a', id = 'doc-a', actor = 'ba-a';
  const request = { organisationMembership: { organisationId: org, userId: actor, role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  const pdf = Buffer.from('%PDF-1.7\nproject NDA', 'utf8');
  const file = { buffer: pdf, originalname: 'agreement.pdf', size: pdf.length };
  let db: any, tx: any, controller: ProjectDocumentsController;

  beforeEach(() => {
    tx = {
      projectDocument: {
        create: jest.fn().mockResolvedValue({ id, title: 'Signed NDA', documentType: 'NDA', fileName: 'agreement.pdf', fileSize: pdf.length }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
    };
    db = {
      membership: { findUnique: jest.fn().mockResolvedValue({ businessRole: 'BUSINESS_ANALYST' }) },
      product: { findFirst: jest.fn().mockResolvedValue({ id: project, projectManagerId: 'pm-a', archivedAt: null }) },
      projectDocument: {
        findMany: jest.fn().mockResolvedValue([{ id, title: 'Signed NDA', fileName: 'agreement.pdf' }]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    controller = new ProjectDocumentsController(db as PrismaService);
  });

  it('stores an authorised BA upload and audit in one transaction', async () => {
    const result = await controller.upload(request, project, file, ' Signed NDA ', 'NDA');
    expect(result.id).toBe(id);
    expect(db.projectDocument.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ organisationId: org, productId: project, fileHash: expect.any(String) }),
      select: { id: true },
    });
    expect(tx.projectDocument.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ organisationId: org, productId: project, uploadedById: actor, documentType: 'NDA', title: 'Signed NDA' }),
    }));
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entityType: 'ProjectDocument', action: 'UPLOADED' }) });
  });

  it('never returns documents to staff or an unassigned manager', async () => {
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'STAFF' });
    await expect(controller.list(request, project)).rejects.toThrow(ForbiddenException);
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER' });
    await expect(controller.download(request, project, id)).rejects.toThrow(ForbiddenException);
    expect(db.projectDocument.findMany).not.toHaveBeenCalled();
  });

  it('permits only the actually assigned manager', async () => {
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER' });
    const pmRequest = { organisationMembership: { organisationId: org, userId: 'pm-a', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
    await expect(controller.list(pmRequest, project)).resolves.toHaveLength(1);
  });

  it('rejects access to another organisation project', async () => {
    db.product.findFirst.mockResolvedValue(null);
    await expect(controller.list(request, 'other-project')).rejects.toThrow(NotFoundException);
    expect(db.projectDocument.findMany).not.toHaveBeenCalled();
  });

  it('rejects spoofed or unsupported files and invalid metadata', async () => {
    await expect(controller.upload(request, project, { buffer: Buffer.from('evil'), originalname: 'signed.pdf', size: 4 }, 'Signed NDA', 'NDA')).rejects.toThrow(BadRequestException);
    await expect(controller.upload(request, project, file, 'Signed NDA', 'EXECUTABLE')).rejects.toThrow(BadRequestException);
    await expect(controller.upload(request, project, file, '', 'NDA')).rejects.toThrow(BadRequestException);
    await expect(controller.upload(request, project, { ...file, size: 5 * 1024 * 1024 }, 'Too big', 'NDA')).rejects.toThrow(BadRequestException);
    expect(tx.projectDocument.create).not.toHaveBeenCalled();
  });

  it('rejects duplicates instead of storing the same project file twice', async () => {
    db.projectDocument.findFirst.mockResolvedValueOnce({ id });
    await expect(controller.upload(request, project, file, 'Signed NDA', 'NDA')).rejects.toThrow(ConflictException);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('does not allow archived projects to accept new documents', async () => {
    db.product.findFirst.mockResolvedValueOnce({ id: project, archivedAt: new Date(), projectManagerId: null });
    await expect(controller.upload(request, project, file, 'Signed NDA', 'NDA')).rejects.toThrow(BadRequestException);
  });

  it('downloads only a matching project and organisation document as an attachment', async () => {
    db.projectDocument.findFirst.mockResolvedValueOnce({ fileContent: pdf, fileName: 'signed-agreement.pdf' });
    const download = await controller.download(request, project, id);
    expect(download).toBeDefined();
    expect(db.projectDocument.findFirst).toHaveBeenCalledWith({
      where: { id, organisationId: org, productId: project },
      select: { fileContent: true, fileName: true },
    });
  });

  it('does not return missing documents', async () => {
    await expect(controller.download(request, project, id)).rejects.toThrow(NotFoundException);
  });
});
