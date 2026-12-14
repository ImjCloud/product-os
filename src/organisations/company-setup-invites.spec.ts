import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { AuthenticatedRequest } from '../auth/organisation.guard';
import type { PrismaService } from '../database/prisma.service';
import { OrganisationsController } from './organisations.controller';

const actor = (sub: string) => ({ user: { sub } }) as AuthenticatedRequest;
const token = 'a'.repeat(43);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const createCompany = { name: 'Pilot Client', kind: 'company', setupInvite: token };

function fixture() {
  const invite = { create: jest.fn(), updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
  const tx = {
    $queryRaw: jest.fn(),
    membership: { findFirst: jest.fn(), create: jest.fn() },
    companySetupInvite: invite,
    user: { findUnique: jest.fn().mockResolvedValue({ email: 'Owner@Example.com' }) },
    organisation: {
      findUnique: jest.fn(),
      create: jest.fn().mockResolvedValue({ id: 'new-company' }),
    },
    organisationJoinRequest: { findFirst: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const prisma = { companySetupInvite: invite, $transaction: jest.fn(callback => callback(tx)) };
  return { invite, tx, prisma, controller: new OrganisationsController(prisma as unknown as PrismaService) };
}

describe('single-use company setup invitations', () => {
  const originalInviters = process.env.COMPANY_SETUP_INVITER_IDS;
  const originalOwners = process.env.COMPANY_SETUP_OWNER_IDS;

  beforeEach(() => {
    process.env.COMPANY_SETUP_INVITER_IDS = 'operator';
    process.env.COMPANY_SETUP_OWNER_IDS = 'legacy-owner';
  });

  afterEach(() => {
    if (originalInviters === undefined) delete process.env.COMPANY_SETUP_INVITER_IDS;
    else process.env.COMPANY_SETUP_INVITER_IDS = originalInviters;
    if (originalOwners === undefined) delete process.env.COMPANY_SETUP_OWNER_IDS;
    else process.env.COMPANY_SETUP_OWNER_IDS = originalOwners;
  });

  it('does not let legacy-approved company creators issue invitations', async () => {
    const { controller, invite } = fixture();
    expect(controller.setupInviteCapability(actor('legacy-owner'))).toEqual({ canIssue: false });
    await expect(controller.issueSetupInvite(actor('legacy-owner'), {
      email: 'owner@example.com', recipientConfirmed: true,
    })).rejects.toBeInstanceOf(ForbiddenException);
    expect(invite.create).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation that the operator verified the recipient', async () => {
    const { controller, invite } = fixture();
    await expect(controller.issueSetupInvite(actor('operator'), {
      email: 'owner@example.com',
    })).rejects.toBeInstanceOf(BadRequestException);
    expect(invite.create).not.toHaveBeenCalled();
  });

  it('stores only the token digest with a normalized email and a 72-hour expiry', async () => {
    const { controller, invite } = fixture();
    const now = Date.now();
    const result = await controller.issueSetupInvite(actor('operator'), {
      email: ' Owner@Example.com ', recipientConfirmed: true,
    });
    expect(result.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.expiresAt.getTime()).toBeGreaterThanOrEqual(now + 72 * 60 * 60 * 1000);
    expect(result.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 72 * 60 * 60 * 1000);
    expect(invite.create).toHaveBeenCalledWith({ data: {
      tokenHash: hash(result.token), email: 'owner@example.com', issuedById: 'operator',
      expiresAt: result.expiresAt,
    } });
  });

  it('conditions atomic redemption on matching account, unused status and expiry', async () => {
    const { controller, tx, invite, prisma } = fixture();
    await expect(controller.create(actor('owner'), createCompany)).resolves.toMatchObject({ role: 'OWNER' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(invite.updateMany).toHaveBeenCalledWith({
      where: { tokenHash: hash(token), email: 'owner@example.com', usedAt: null, expiresAt: { gt: expect.any(Date) } },
      data: { usedAt: expect.any(Date), usedById: 'owner' },
    });
    expect(tx.membership.create).toHaveBeenCalledWith({ data: {
      userId: 'owner', organisationId: 'new-company', role: 'OWNER', companySetupOnly: true,
    } });
  });

  it('does not check slug availability or create any membership if redemption fails', async () => {
    const { controller, tx, invite } = fixture();
    invite.updateMany.mockResolvedValue({ count: 0 });
    await expect(controller.create(actor('wrong-account'), createCompany)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.organisation.findUnique).not.toHaveBeenCalled();
    expect(tx.organisation.create).not.toHaveBeenCalled();
    expect(tx.membership.create).not.toHaveBeenCalled();
  });

  it('rejects company invitations on the personal workspace create route', async () => {
    const { controller, prisma } = fixture();
    await expect(controller.create(actor('owner'), { ...createCompany, kind: 'personal' }))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('preserves the personal workspace conflict before any invite is consumed', async () => {
    const { controller, tx, invite } = fixture();
    tx.membership.findFirst.mockResolvedValue({ id: 'personal' });
    await expect(controller.create(actor('owner'), createCompany)).rejects.toBeInstanceOf(ForbiddenException);
    expect(invite.updateMany).not.toHaveBeenCalled();
  });

  it('returns a conflict for a used URL without creating org or membership', async () => {
    const { controller, tx } = fixture();
    tx.organisation.findUnique.mockResolvedValue({ id: 'used-slug' });
    await expect(controller.create(actor('owner'), createCompany)).rejects.toBeInstanceOf(ConflictException);
    expect(tx.organisation.create).not.toHaveBeenCalled();
    expect(tx.membership.create).not.toHaveBeenCalled();
  });
});
