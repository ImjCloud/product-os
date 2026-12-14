import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Req, StreamableFile, UploadedFile, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { PrismaService } from '../database/prisma.service';
import { UploadExceptionFilter } from '../shared/upload-exception.filter';
import { lockProductForMutation } from '../releases/release-completion';
import { canWriteWorkspace } from '../auth/roles';
import { canReadProjectDocuments, DOCUMENT_VERSION_ALERT, projectDocumentMemberSql } from './project-document-access';

export const MAX_FILE_SIZE = 4 * 1024 * 1024;
const TYPES = ['NDA', 'SDD', 'PDD', 'AGREEMENT', 'REQUIREMENTS', 'OTHER'] as const;
const fileTypes: Record<string, { mime: string; magic: (b: Buffer) => boolean }> = {
  pdf: { mime: 'application/pdf', magic: b => b.subarray(0, 5).toString() === '%PDF-' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: b => b.subarray(0, 4).toString('hex') === '504b0304' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: b => b.subarray(0, 4).toString('hex') === '504b0304' },
  png: { mime: 'image/png', magic: b => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
  jpg: { mime: 'image/jpeg', magic: b => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
  jpeg: { mime: 'image/jpeg', magic: b => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
};

export type DocumentFile = { buffer?: Buffer; originalname?: string; size?: number };
const documentMetadata = {
  id: true, title: true, documentType: true, fileName: true, fileSize: true, createdAt: true, uploadedById: true, version: true,
} satisfies Prisma.ProjectDocumentSelect;
type DocumentMetadata = Prisma.ProjectDocumentGetPayload<{ select: typeof documentMetadata }>;
const uploadFile = FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE, files: 1 } });

export function fileData(file: DocumentFile | undefined) {
  if (!file?.buffer?.length || !file.size || file.size > MAX_FILE_SIZE || file.buffer.length > MAX_FILE_SIZE) {
    throw new BadRequestException('Choose one document up to 4 MB.');
  }
  const fileName = String(file.originalname || '').replace(/[\x00-\x1f\x7f\/\\]/g, '_').slice(0, 180);
  const ext = fileName.toLowerCase().split('.').pop() || '';
  const kind = fileTypes[ext];
  if (!kind || !kind.magic(file.buffer)) throw new BadRequestException('Supported files: PDF, DOCX, XLSX, PNG and JPEG. Check that the file is valid.');
  return {
    fileName, mimeType: kind.mime, fileSize: file.buffer.length,
    fileHash: createHash('sha256').update(file.buffer).digest('hex'), fileContent: new Uint8Array(file.buffer),
  };
}

@Controller('products/:productId/documents')
@UseGuards(OrganisationGuard)
@UseFilters(UploadExceptionFilter)
export class ProjectDocumentsController {
  constructor(private readonly prisma: PrismaService) {}

  private async authorise(req: AuthenticatedRequest, productId: string, db: Prisma.TransactionClient = this.prisma) {
    const { organisationId, userId } = req.organisationMembership!;
    const [membership, product] = await Promise.all([
      db.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId } },
        select: { businessRole: true, role: true, companySetupOnly: true },
      }),
      db.product.findFirst({
        where: { id: productId, organisationId },
        select: { id: true, archivedAt: true, projectManagerId: true, leadAnalystId: true, assistantAnalystId: true },
      }),
    ]);
    if (!product) throw new NotFoundException('Project not found.');
    if (!membership || membership.companySetupOnly || membership.role === 'ROLE_ADMIN' || !canReadProjectDocuments(membership.businessRole, userId, product)) {
      throw new ForbiddenException('Project documents are available to the assigned team and authorised executives.');
    }
    return { organisationId, userId, archived: !!product.archivedAt, canVersion: canWriteWorkspace(membership.role) };
  }

  private async withUploaders<T extends DocumentMetadata>(rows: T[]) {
    if (!rows.length) return [];
    const ids = [...new Set(rows.map(row => row.uploadedById))];
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } }, select: { id: true, name: true, email: true },
    });
    const names = new Map(users.map(user => [user.id, user.name || user.email]));
    return rows.map(row => ({ ...row, uploadedByName: names.get(row.uploadedById) ?? null }));
  }

  @Get()
  async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId, archived, canVersion } = await this.authorise(req, productId);
    const roots = await this.prisma.projectDocument.findMany({
      where: { organisationId, productId, rootId: null },
      select: { ...documentMetadata, versions: {
        where: { organisationId, productId },
        orderBy: { version: 'desc' }, take: 1, select: documentMetadata,
      } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return this.withUploaders(roots.map(({ versions, ...root }) => {
      const current = versions[0] ?? root;
      return { ...current, id: root.id, versionId: current.id, canUploadVersion: canVersion && !archived };
    }));
  }

  @Get(':documentId/versions')
  async history(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Param('documentId') documentId: string) {
    const { organisationId } = await this.authorise(req, productId);
    const rows = await this.prisma.projectDocument.findMany({
      where: { organisationId, productId, OR: [{ id: documentId, rootId: null }, { rootId: documentId }] },
      select: documentMetadata, orderBy: { version: 'desc' },
    });
    if (!rows.length) throw new NotFoundException('Project document not found.');
    return this.withUploaders(rows);
  }

  @Post('upload')
  @UseInterceptors(uploadFile)
  async upload(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
    @UploadedFile() file: DocumentFile | undefined,
    @Body('title') title: string,
    @Body('documentType') documentType: string,
  ) {
    const label = typeof title === 'string' ? title.trim() : '';
    if (!label || label.length > 180) throw new BadRequestException('Document title must contain 1 to 180 characters.');
    if (!(TYPES as readonly string[]).includes(documentType)) throw new BadRequestException('Choose a supported document category.');
    return this.store(req, productId, fileData(file), { title: label, documentType });
  }

  @Post(':documentId/versions')
  @UseInterceptors(uploadFile)
  async uploadVersion(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
    @Param('documentId') documentId: string,
    @UploadedFile() file: DocumentFile | undefined,
  ) {
    return this.store(req, productId, fileData(file), { rootId: documentId });
  }

  private async store(req: AuthenticatedRequest, productId: string, file: ReturnType<typeof fileData>,
    entry: { title: string; documentType: string } | { rootId: string },
  ) {
    const { organisationId } = req.organisationMembership!;
    try {
      return await this.prisma.$transaction(async tx => {
        await lockProductForMutation(tx, organisationId, productId);
        const { userId, archived, canVersion } = await this.authorise(req, productId, tx);
        if (archived) throw new BadRequestException('Restore this project before uploading documents.');
        if (!canVersion) throw new ForbiddenException('Your role has read-only access to project documents.');
        const scope = { organisationId, productId };
        let title: string, documentType: string, version = 1, rootId: string | undefined;
        if ('rootId' in entry) {
          rootId = entry.rootId;
          const root = await tx.projectDocument.findFirst({
            where: { ...scope, id: rootId, rootId: null },
            select: { title: true, documentType: true, versions: {
              where: scope, orderBy: { version: 'desc' }, take: 1, select: { version: true },
            } },
          });
          if (!root) throw new NotFoundException('Project document not found.');
          ({ title, documentType } = root);
          version = (root.versions[0]?.version ?? 1) + 1;
        } else {
          ({ title, documentType } = entry);
        }
        const duplicate = await tx.projectDocument.findFirst({
          where: { ...scope, fileHash: file.fileHash }, select: { id: true },
        });
        if (duplicate) throw new ConflictException('This exact file is already saved to this project.');
        const created = await tx.projectDocument.create({
          data: { ...scope, ...file, uploadedById: userId, title, documentType, rootId, version },
          select: documentMetadata,
        });
        await tx.auditLog.create({ data: {
          organisationId, actorUserId: userId, entityType: 'ProjectDocument', entityId: rootId ?? created.id,
          action: rootId ? 'VERSION_UPLOADED' : 'UPLOADED',
          after: { projectId: productId, title, fileName: created.fileName, category: documentType, version, versionId: created.id },
        } });
        if (rootId) {
          const audience = await tx.$queryRaw<{ userId: string }[]>`
            SELECT m."userId" FROM "Membership" m JOIN "Product" p ON p."organisationId" = m."organisationId"
            WHERE p.id = ${productId} AND p."organisationId" = ${organisationId} AND m."userId" <> ${userId}
              AND ${projectDocumentMemberSql}
          `;
          if (audience.length) await tx.notification.createMany({
            data: audience.map(({ userId }) => ({
              organisationId, userId, type: DOCUMENT_VERSION_ALERT,
              title: 'New project document version', body: 'Version ' + version + ' is now current.',
              entityType: 'ProjectDocument', entityId: rootId,
            })),
          });
        }
        return created;
      });
    } catch (cause) {
      if (cause instanceof Prisma.PrismaClientKnownRequestError && cause.code === 'P2002') {
        throw new ConflictException('This file or version is already saved to this project.');
      }
      throw cause;
    }
  }

  @Get(':documentId/download')
  async download(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Param('documentId') documentId: string) {
    const { organisationId } = await this.authorise(req, productId);
    const row = await this.prisma.projectDocument.findFirst({
      where: { id: documentId, organisationId, productId },
      select: { fileContent: true, fileName: true },
    });
    if (!row) throw new NotFoundException('Project document not found.');
    const safeName = encodeURIComponent(row.fileName.replace(/[\r\n"'\\]/g, '_'));
    return new StreamableFile(Buffer.from(row.fileContent), {
      type: 'application/octet-stream',
      disposition: `attachment; filename*=UTF-8''${safeName}`,
    });
  }
}
