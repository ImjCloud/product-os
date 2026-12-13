import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Prisma, PrivateChat } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite, WORKSPACE_WRITE_ROLES } from '../auth/roles';
import { PrismaService } from '../database/prisma.service';

type Scope = NonNullable<AuthenticatedRequest['organisationMembership']>;
type Db = Prisma.TransactionClient;
const id = z.string().trim().min(1).max(100);
const messageInput = z.object({ body: z.string().trim().min(1).max(5000), clientId: z.string().uuid() }).strict();
const newChatInput = messageInput.extend({ peerId: id });
const listInput = z.object({ search: z.string().trim().max(100).optional() }).strict();
const historyInput = z.object({ before: id.optional() }).strict();
const readInput = z.object({ throughMessageId: id }).strict();
const followInput = z.object({ following: z.boolean() }).strict();
const participants = ({ organisationId, userId }: Scope): Prisma.PrivateChatWhereInput =>
  ({ organisationId, OR: [{ peerAId: userId }, { peerBId: userId }] });
const writable = { companySetupOnly: false, role: { in: [...WORKSPACE_WRITE_ROLES] } };
const person = { select: { id: true, name: true, email: true } } as const;
const peers = { peerA: person, peerB: person };
const messageSelect = { id: true, senderId: true, body: true, createdAt: true } as const;
function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException('Invalid private chat request.');
  return result.data;
}

@Controller('private-chats')
@UseGuards(OrganisationGuard)
export class PrivateChatsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('people')
  @Header('Cache-Control', 'private, no-store')
  async people(@Req() req: AuthenticatedRequest) {
    assertCanWrite(req);
    const scope = req.organisationMembership!;
    await this.assertCompany(this.prisma, scope);
    const rows = await this.prisma.membership.findMany({
      where: { organisationId: scope.organisationId, userId: { not: scope.userId }, ...writable },
      select: { user: person }, orderBy: [{ user: { name: 'asc' } }, { userId: 'asc' }],
    });
    return rows.map(row => row.user);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const scope = req.organisationMembership!, { search } = parse(listInput, query);
    await this.assertCompany(this.prisma, scope);
    const privateMatch = (peer: 'peerA' | 'peerB', peerId: 'peerAId' | 'peerBId'): Prisma.PrivateChatWhereInput => ({
      [peerId]: { not: scope.userId },
      [peer]: { OR: ['name', 'email'].map(field => ({ [field]: { contains: search, mode: 'insensitive' } })) },
    });
    const rows = await this.prisma.privateChat.findMany({
      where: { AND: [participants(scope), ...(search ? [{ OR: [
        privateMatch('peerA', 'peerAId'), privateMatch('peerB', 'peerBId'),
        { messages: { some: { body: { contains: search, mode: 'insensitive' } } } },
      ] } as Prisma.PrivateChatWhereInput] : [])] },
      include: peers, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 100,
    });
    return rows.map(row => this.summary(row, scope));
  }

  @Get(':chatId')
  @Header('Cache-Control', 'private, no-store')
  detail(@Req() req: AuthenticatedRequest, @Param('chatId') chatId: string, @Query() query: unknown) {
    const scope = req.organisationMembership!, { before } = parse(historyInput, query);
    return this.prisma.$transaction(async tx => {
      await this.assertCompany(tx, scope);
      const chat = await tx.privateChat.findFirst({ where: { id: chatId, ...participants(scope) }, include: peers });
      if (!chat) throw this.notFound();
      // Resolve a cursor only within this already-authorised chat.
      const cursor = before ? await tx.privateChatMessage.findFirst({
        where: { id: before, chatId }, select: { id: true, createdAt: true },
      }) : null;
      if (before && !cursor) throw this.notFound();
      const rows = await tx.privateChatMessage.findMany({
        where: { chatId, ...(cursor ? { OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }] } : {}) },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 51, select: messageSelect,
      });
      return { chat: this.summary(chat, scope), messages: rows.slice(0, 50).reverse(), older: rows.length > 50 ? rows[49].id : null };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Post()
  @Header('Cache-Control', 'private, no-store')
  start(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    assertCanWrite(req);
    const scope = req.organisationMembership!, input = parse(newChatInput, body);
    if (input.peerId === scope.userId) throw new BadRequestException('Choose a teammate.');
    const [peerAId, peerBId] = [scope.userId, input.peerId].sort();
    const pair = { organisationId: scope.organisationId, peerAId, peerBId };
    return this.prisma.$transaction(async tx => {
      await this.assertCompany(tx, scope);
      await this.assertRecipient(tx, scope, input.peerId);
      // One immutable pair even if both people start at the same time.
      await tx.$executeRaw`INSERT INTO "PrivateChat" (id, "organisationId", "peerAId", "peerBId", "updatedAt")
        VALUES (${randomUUID()}, ${pair.organisationId}, ${peerAId}, ${peerBId}, CURRENT_TIMESTAMP)
        ON CONFLICT ("organisationId", "peerAId", "peerBId") DO NOTHING`;
      const { id: chatId } = await tx.privateChat.findUniqueOrThrow({
        where: { organisationId_peerAId_peerBId: pair }, select: { id: true },
      });
      return this.save(tx, await this.lock(tx, scope, chatId), scope, input);
    });
  }

  @Post(':chatId/messages')
  @Header('Cache-Control', 'private, no-store')
  reply(@Req() req: AuthenticatedRequest, @Param('chatId') chatId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const scope = req.organisationMembership!, input = parse(messageInput, body);
    return this.prisma.$transaction(async tx => {
      await this.assertCompany(tx, scope);
      const chat = await this.lock(tx, scope, chatId);
      await this.assertRecipient(tx, scope, chat.peerAId === scope.userId ? chat.peerBId : chat.peerAId);
      return this.save(tx, chat, scope, input);
    });
  }

  @Patch(':chatId/read')
  @Header('Cache-Control', 'private, no-store')
  async read(@Req() req: AuthenticatedRequest, @Param('chatId') chatId: string, @Body() body: unknown) {
    const scope = req.organisationMembership!, { throughMessageId } = parse(readInput, body);
    await this.assertCompany(this.prisma, scope);
    const chat = await this.prisma.privateChat.findFirst({ where: { id: chatId, ...participants(scope) } });
    if (!chat) throw this.notFound();
    // A stale open tab cannot mark a newer unseen message as read.
    await this.prisma.privateChat.updateMany({
      where: { id: chatId, ...participants(scope), lastMessageId: throughMessageId },
      data: chat.peerAId === scope.userId ? { unreadA: false, updatedAt: chat.updatedAt } : { unreadB: false, updatedAt: chat.updatedAt },
    });
    return { ok: true };
  }

  @Patch(':chatId/follow')
  @Header('Cache-Control', 'private, no-store')
  follow(@Req() req: AuthenticatedRequest, @Param('chatId') chatId: string, @Body() body: unknown) {
    const scope = req.organisationMembership!, { following } = parse(followInput, body);
    return this.prisma.$transaction(async tx => {
      await this.assertCompany(tx, scope);
      const chat = await this.lock(tx, scope, chatId);
      await tx.privateChat.update({ where: { id: chatId }, data: {
        ...(chat.peerAId === scope.userId ? { followingA: following } : { followingB: following }), updatedAt: chat.updatedAt,
      } });
      return { following };
    });
  }

  private async assertCompany(tx: Db, scope: Scope) {
    if (!await tx.organisation.findFirst({ where: { id: scope.organisationId, isPersonal: false }, select: { id: true } })) {
      throw new ForbiddenException('Private chat is available only in company workspaces.');
    }
  }

  private async assertRecipient(tx: Db, scope: Scope, userId: string) {
    if (!await tx.membership.findFirst({ where: { organisationId: scope.organisationId, userId, ...writable }, select: { id: true } })) {
      throw new NotFoundException('Teammate unavailable for private chat.');
    }
  }

  private async lock(tx: Db, scope: Scope, id: string) {
    const [chat] = await tx.$queryRaw<PrivateChat[]>`SELECT * FROM "PrivateChat" WHERE id = ${id}
      AND "organisationId" = ${scope.organisationId} AND ("peerAId" = ${scope.userId} OR "peerBId" = ${scope.userId}) FOR UPDATE`;
    if (!chat) throw this.notFound();
    return chat;
  }

  private async save(tx: Db, chat: PrivateChat, scope: Scope, input: z.output<typeof messageInput>) {
    const existing = await tx.privateChatMessage.findUnique({
      where: { chatId_senderId_clientId: { chatId: chat.id, senderId: scope.userId, clientId: input.clientId } },
      select: messageSelect,
    });
    if (existing) {
      if (existing.body !== input.body) throw new ConflictException('This message was already sent with different text.');
      return { chatId: chat.id, message: existing };
    }
    const message = await tx.privateChatMessage.create({
      data: { chatId: chat.id, senderId: scope.userId, clientId: input.clientId, body: input.body }, select: messageSelect,
    });
    await tx.privateChat.update({ where: { id: chat.id }, data: {
      lastMessageId: message.id, unreadA: chat.peerAId !== scope.userId, unreadB: chat.peerBId !== scope.userId,
    } });
    // Deliberately no generic notifications, email, push, shared audit or record linking.
    return { chatId: chat.id, message };
  }

  private summary(row: Prisma.PrivateChatGetPayload<{ include: typeof peers }>, scope: Scope) {
    const a = row.peerAId === scope.userId;
    return { id: row.id, peer: a ? row.peerB : row.peerA, updatedAt: row.updatedAt, lastMessageId: row.lastMessageId,
      unread: a ? row.unreadA : row.unreadB, following: a ? row.followingA : row.followingB };
  }

  private notFound() { return new NotFoundException('Private chat unavailable.'); }
}
