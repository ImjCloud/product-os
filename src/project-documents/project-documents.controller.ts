import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Req, StreamableFile, UploadedFile, UseFilters, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { PrismaService } from '../database/prisma.service';
import { UploadExceptionFilter } from '../shared/upload-exception.filter';

const MAX_FILE_SIZE = 4 * 1024 * 1024;
const TYPES = ['NDA', 'SDD', 'PDD', 'AGREEMENT', 'REQUIREMENTS', 'OTHER'] as const;
const EXECUTIVE_ROLES = new Set(['CEO', 'CIO', 'EXECUTIVE', 'BUSINESS_ANALYST']);
const fileTypes: Record<string, { mime: string; magic: (b: Buffer) => boolean }> = {
  pdf: { mime: 'application/pdf', magic: b => b.subarray(0, 5).toString() === '%PDF-' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: b => b.subarray(0, 4).toString('hex') === '504b0304' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: b => b.subarray(0, 4).toString('hex') === '504b0304' },
  png: { mime: 'image/png', magic: b => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' },
  jpg: { mime: 'image/jpeg', magic: b => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
  jpeg: { mime: 'image/jpeg', magic: b => b.subarray(0, 3).toString('hex') === 'ffd8ff' },
};

@Controller('products/:productId/documents')
@UseGuards(OrganisationGuard)
@UseFilters(UploadExceptionFilter)
export class ProjectDocumentsController {
  constructor(private readonly prisma: PrismaService) {}

  private async authorise(req: AuthenticatedRequest, productId: string) {
    const { organisationId, userId } = req.organisationMembership!;
    const [membership, product] = await Promise.all([
      this.prisma.membership.findUnique({
        where: { organisationId_userId: { organisationId, userId } },
        select: { businessRole: true },
      }),
      this.prisma.product.findFirst({
        where: { id: productId, organisationId },
        select: { id: true, archivedAt: true, projectManagerId: true },
      }),
    ]);
    if (!product) throw new NotFoundException('Project not found.');
    const allowed = membership?.businessRole && (EXECUTIVE_ROLES.has(membership.businessRole) ||
      (membership.businessRole === 'PROJECT_MANAGER' && product.projectManagerId === userId));
    if (!allowed) throw new ForbiddenException('Project document access is restricted to Business Analysts, executives and the assigned project manager.');
    return { organisationId, userId, archived: !!product.archivedAt };
  }

  @Get()
  async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId } = await this.authorise(req, productId);
    return this.prisma.projectDocument.findMany({
      where: { organisationId, productId },
      select: { id: true, title: true, documentType: true, fileName: true, fileSize: true, createdAt: true, uploadedById: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Post('upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE, files: 1 } }))
  async upload(
    @Req() req: AuthenticatedRequest,
    @Param('productId') productId: string,
    @UploadedFile() file: { buffer?: Buffer; originalname?: string; size?: number } | undefined,
    @Body('title') title: string,
    @Body('documentType') documentType: string,
  ) {
    const { organisationId, userId, archived } = await this.authorise(req, productId);
    if (archived) throw new BadRequestException('Restore this project before uploading documents.');
    const label = typeof title === 'string' ? title.trim() : '';
    if (!label || label.length > 180) throw new BadRequestException('Document title must contain 1 to 180 characters.');
    if (!(TYPES as readonly string[]).includes(documentType)) throw new BadRequestException('Choose a supported document category.');
    if (!file?.buffer || !file.size || file.size > MAX_FILE_SIZE) throw new BadRequestException('Choose one document up to 4 MB.');
    const originalName = String(file.originalname || '');
    const fileName = originalName.replace(/[\x00-\x1f\x7f\/\\]/g, '_').slice(0, 180);
    const ext = fileName.toLowerCase().split('.').pop() || '';
    const kind = fileTypes[ext];
    if (!kind || !kind.magic(file.buffer)) throw new BadRequestException('Supported files: PDF, DOCX, XLSX, PNG and JPEG. Check that the file is valid.');
    const fileHash = createHash('sha256').update(file.buffer).digest('hex');
    const existing = await this.prisma.projectDocument.findFirst({ where: { organisationId, productId, fileHash }, select: { id: true } });
    if (existing) throw new ConflictException('This exact file is already saved to this project.');
    return this.prisma.$transaction(async tx => {
      const created = await tx.projectDocument.create({
        data: { organisationId, productId, uploadedById: userId, title: label, documentType,
          fileName, mimeType: kind.mime, fileSize: file.buffer!.length,
          fileHash, fileContent: new Uint8Array(file.buffer!) },
        select: { id: true, title: true, documentType: true, fileName: true, fileSize: true, createdAt: true, uploadedById: true },
      });
      await tx.auditLog.create({ data: {
        organisationId, actorUserId: userId, entityType: 'ProjectDocument', entityId: created.id,
        action: 'UPLOADED', after: { projectId: productId, title: created.title, fileName: created.fileName, category: documentType } as Prisma.InputJsonValue,
      } });
      return created;
    });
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
