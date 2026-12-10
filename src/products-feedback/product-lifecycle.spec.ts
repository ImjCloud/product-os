import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ProductsFeedbackController } from './products-feedback.controller';
import { PrismaService } from '../database/prisma.service';
import { AuthenticatedRequest } from '../auth/organisation.guard';

describe('Project archive and restore lifecycle', () => {
  const organisationId = 'organisation-1';
  const productId = 'product-1';
  const request = {
    organisationMembership: { organisationId, userId: 'owner-1', role: 'OWNER' },
  } as unknown as AuthenticatedRequest;
  let product: { id: string; organisationId: string; archivedAt: Date | null } | null;
  let tx: any;
  let prisma: any;
  let controller: ProductsFeedbackController;

  beforeEach(() => {
    product = { id: productId, organisationId, archivedAt: null };
    tx = {
      product: {
        findFirst: jest.fn().mockImplementation(async () => product),
        update: jest.fn().mockImplementation(async ({ data }: { data: { archivedAt: Date | null } }) => {
          product = { ...product!, ...data };
          return product;
        }),
      },
      auditLog: { create: jest.fn().mockResolvedValue({ id: 'audit-1' }) },
    };
    prisma = { $transaction: jest.fn((callback: (trx: unknown) => Promise<unknown>) => callback(tx)) };
    controller = new ProductsFeedbackController(prisma as PrismaService);
  });

  it('archives and restores through the same transaction as the audit record', async () => {
    const archived = await controller.archiveProduct(request, productId);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organisationId, entityId: productId, action: 'ARCHIVED' }),
    });

    const restored = await controller.restoreProduct(request, productId);
    expect(restored.archivedAt).toBeNull();
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ organisationId, entityId: productId, action: 'RESTORED' }),
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it('avoids duplicate audit records on repeated requests', async () => {
    await controller.archiveProduct(request, productId);
    await controller.archiveProduct(request, productId);
    expect(tx.product.update).toHaveBeenCalledTimes(1);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(1);
    await controller.restoreProduct(request, productId);
    await controller.restoreProduct(request, productId);
    expect(tx.product.update).toHaveBeenCalledTimes(2);
    expect(tx.auditLog.create).toHaveBeenCalledTimes(2);
  });

  it('does not allow viewers to archive projects', async () => {
    const viewer = { organisationMembership: { organisationId, userId: 'viewer-1', role: 'VIEWER' } } as unknown as AuthenticatedRequest;
    await expect(controller.archiveProduct(viewer, productId)).rejects.toThrow(ForbiddenException);
    await expect(controller.restoreProduct(viewer, productId)).rejects.toThrow(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects projects not belonging to the organisation', async () => {
    product = null;
    await expect(controller.archiveProduct(request, productId)).rejects.toThrow(NotFoundException);
    await expect(controller.restoreProduct(request, productId)).rejects.toThrow(NotFoundException);
    expect(tx.product.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('propagates audit failures instead of reporting a successful archive', async () => {
    tx.auditLog.create.mockRejectedValueOnce(new Error('Audit unavailable'));
    await expect(controller.archiveProduct(request, productId)).rejects.toThrow('Audit unavailable');
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});
