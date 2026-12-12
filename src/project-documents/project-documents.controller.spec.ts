import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProjectDocumentsController } from './project-documents.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Project initiation document access and storage', () => {
  const org = 'org-a', project = 'project-a', id = 'doc-a', actor = 'ba-a';
  const request = { organisationMembership: { organisationId: org, userId: actor, role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
  const pdf = Buffer.from('%PDF-1.7\nproject NDA', 'utf8');
  const file = { buffer: pdf, originalname: 'agreement.pdf', size: pdf.length };
  const initial = { id, title: 'Signed NDA', documentType: 'NDA', fileName: 'agreement.pdf', fileSize: pdf.length, createdAt: new Date(), uploadedById: actor, version: 1 };
  const revised = { ...initial, id: 'doc-b', fileName: 'agreement-revised.pdf', uploadedById: 'ceo-a', version: 2 };
  let db: any, tx: any, controller: ProjectDocumentsController;

  beforeEach(() => {
    const membership = { findUnique: jest.fn().mockResolvedValue({ businessRole: 'BUSINESS_ANALYST', role: 'CONTRIBUTOR' }) };
    const projectLookup = { findFirst: jest.fn().mockResolvedValue({ id: project, projectManagerId: 'pm-a', archivedAt: null }) };
    tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: project }]),
      membership, product: projectLookup,
      projectDocument: {
        create: jest.fn().mockResolvedValue(initial),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      notification: { createMany: jest.fn() },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-a' }) },
    };
    db = {
      membership, product: projectLookup,
      projectDocument: {
        findMany: jest.fn().mockResolvedValue([{ ...initial, versions: [] }]),
        findFirst: jest.fn().mockResolvedValue(null),
      },
      user: { findMany: jest.fn().mockResolvedValue([{ id: actor, name: 'BA', email: 'ba@example.test' }, { id: 'ceo-a', name: 'Executive', email: 'ceo@example.test' }]) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    controller = new ProjectDocumentsController(db as PrismaService);
  });

  it('stores an authorised BA upload and audit in one transaction', async () => {
    const result = await controller.upload(request, project, file, ' Signed NDA ', 'NDA');
    expect(result.id).toBe(id);
    expect(tx.projectDocument.findFirst).toHaveBeenCalledWith({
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
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER', role: 'CONTRIBUTOR' });
    await expect(controller.download(request, project, id)).rejects.toThrow(ForbiddenException);
    expect(db.projectDocument.findMany).not.toHaveBeenCalled();
  });

  it('permits only the actually assigned manager', async () => {
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER', role: 'CONTRIBUTOR' });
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
    tx.projectDocument.findFirst.mockResolvedValueOnce({ id });
    await expect(controller.upload(request, project, file, 'Signed NDA', 'NDA')).rejects.toThrow(ConflictException);
    expect(tx.projectDocument.create).not.toHaveBeenCalled();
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

  it('lists one stable document with current version metadata and uploader', async () => {
    db.projectDocument.findMany.mockResolvedValueOnce([{ ...initial, versions: [revised] }]);
    await expect(controller.list(request, project)).resolves.toEqual([{
      ...revised, id, versionId: revised.id, canUploadVersion: true, uploadedByName: 'Executive',
    }]);
    expect(db.projectDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId: org, productId: project, rootId: null },
    }));
  });

  it('keeps ordered versions scoped to the same organisation and project', async () => {
    db.projectDocument.findMany.mockResolvedValueOnce([revised, initial]);
    await expect(controller.history(request, project, id)).resolves.toEqual([
      { ...revised, uploadedByName: 'Executive' }, { ...initial, uploadedByName: 'BA' },
    ]);
    expect(db.projectDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId: org, productId: project, OR: [{ id, rootId: null }, { rootId: id }] },
      orderBy: { version: 'desc' },
    }));
    db.projectDocument.findMany.mockResolvedValueOnce([]);
    await expect(controller.history(request, project, 'foreign-root')).rejects.toThrow(NotFoundException);
  });

  it('appends a new version under the original root without writing to earlier rows', async () => {
    tx.projectDocument.findFirst.mockResolvedValueOnce({ title: initial.title, documentType: initial.documentType, versions: [{ version: 2 }] });
    tx.projectDocument.create.mockResolvedValueOnce({ ...revised, id: 'doc-c', version: 3 });
    tx.$queryRaw.mockResolvedValueOnce([{ id: project }]).mockResolvedValueOnce([{ userId: 'pm-a' }]);
    await expect(controller.uploadVersion(request, project, id, file)).resolves.toMatchObject({ id: 'doc-c', version: 3 });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.projectDocument.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { organisationId: org, productId: project, id, rootId: null },
    }));
    expect(tx.projectDocument.create).toHaveBeenCalledTimes(1);
    expect(tx.projectDocument.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ rootId: id, organisationId: org, productId: project, title: 'Signed NDA', documentType: 'NDA', version: 3 }),
    }));
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'VERSION_UPLOADED', entityId: id, after: expect.objectContaining({ version: 3, versionId: 'doc-c' }),
    }) });
    expect(tx.notification.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({
      userId: 'pm-a', type: 'PROJECT_DOCUMENT_VERSION_UPLOADED', entityId: id,
    })] });
  });

  it('keeps archived versions readable and blocks read-only members from appending', async () => {
    const pmRequest = { organisationMembership: { organisationId: org, userId: 'pm-a', role: 'CONTRIBUTOR' } } as unknown as AuthenticatedRequest;
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER', role: 'CONTRIBUTOR' });
    await expect(controller.list(pmRequest, project)).resolves.toEqual([expect.objectContaining({ canUploadVersion: true })]);
    db.membership.findUnique.mockResolvedValueOnce({ businessRole: 'PROJECT_MANAGER', role: 'VIEWER' });
    await expect(controller.uploadVersion(pmRequest, project, id, file)).rejects.toThrow(ForbiddenException);
    db.product.findFirst.mockResolvedValueOnce({ id: project, archivedAt: new Date(), projectManagerId: null });
    await expect(controller.uploadVersion(request, project, id, file)).rejects.toThrow(BadRequestException);
    expect(tx.projectDocument.create).not.toHaveBeenCalled();
  });

  it('does not return missing documents', async () => {
    await expect(controller.download(request, project, id)).rejects.toThrow(NotFoundException);
  });
});
