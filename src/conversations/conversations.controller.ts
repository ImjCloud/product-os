import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  NotFoundException, Param, Patch, Post, Query, Req, UseGuards,
} from '@nestjs/common';
import { Conversation, Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuthenticatedRequest, OrganisationGuard } from '../auth/organisation.guard';
import { assertCanWrite } from '../auth/roles';
import { isExecutive } from '../auth/project-scope';
import { PrismaService } from '../database/prisma.service';
import { NOTIFICATION_TARGET_TYPES, resolveNotificationTarget } from '../notifications/notification-access';
import { lockProductForMutation } from '../releases/release-completion';
import {
  conversationFollowSchema, conversationMessageSchema, conversationReadSchema,
  conversationResolveSchema, conversationsQuerySchema, createConversationSchema, messagesQuerySchema,
} from './conversations.schemas';

type Db = Prisma.TransactionClient;
type Scope = NonNullable<AuthenticatedRequest['organisationMembership']>;
const PAGE_SIZE = 25, MESSAGE_PAGE_SIZE = 50;
const authorSelect = { id: true, name: true } as const;
const messageInclude = { author: { select: authorSelect } } as const;
type Message = Prisma.ConversationMessageGetPayload<{ include: typeof messageInclude }>;
type MessageInput = z.output<typeof conversationMessageSchema>;
const summaryInclude = (organisationId: string, userId: string) => ({
  createdBy: { select: authorSelect },
  messages: { where: { organisationId }, include: messageInclude, orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }], take: 1 },
  participants: { where: { organisationId, userId }, select: { following: true, lastReadAt: true, lastReadMessageId: true } },
  _count: { select: { messages: { where: { organisationId } } } },
});
type SummaryRow = Prisma.ConversationGetPayload<{ include: ReturnType<typeof summaryInclude> }>;
function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(result.error.flatten());
  return result.data;
}
const requestHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const messageHash = (data: MessageInput) => requestHash({ body: data.body, mentions: data.mentionedUserIds });
const activeProduct = (organisationId: string) => ({ organisationId, archivedAt: null });
const activeConversation = (organisationId: string, id: string) => ({ id, organisationId, product: activeProduct(organisationId) });

/** Alias c is the scoped conversation. Compare both fields so same-millisecond arrivals remain unread. */
function unreadSql(userId: string) {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "ConversationMessage" m
    LEFT JOIN "ConversationParticipant" p ON p."conversationId" = c.id AND p."organisationId" = c."organisationId" AND p."userId" = ${userId}
    WHERE m."conversationId" = c.id AND m."organisationId" = c."organisationId" AND m."authorId" <> ${userId}
      AND (p."lastReadAt" IS NULL OR m."createdAt" > p."lastReadAt"
        OR (m."createdAt" = p."lastReadAt" AND m.id > COALESCE(p."lastReadMessageId", '')))
  )`;
}

@Controller()
@UseGuards(OrganisationGuard)
export class ConversationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('products/:productId/conversations')
  async list(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Query() query: unknown = {}) {
    const scope = req.organisationMembership!, data = parse(conversationsQuerySchema, query);
    return this.prisma.$transaction(async tx => {
      await this.assertProduct(tx, scope.organisationId, productId);
      const status = data.status === 'all' ? Prisma.empty : data.status === 'open' ? Prisma.sql`AND c."resolvedAt" IS NULL` : Prisma.sql`AND c."resolvedAt" IS NOT NULL`;
      const where = Prisma.sql`c."organisationId" = ${scope.organisationId} AND c."productId" = ${productId} ${status}`;
      const [ids, [counts]] = await Promise.all([
        tx.$queryRaw<{ id: string; unread: boolean }[]>(Prisma.sql`SELECT c.id, ${unreadSql(scope.userId)} AS unread FROM "Conversation" c WHERE ${where} ORDER BY c."updatedAt" DESC, c.id DESC LIMIT ${PAGE_SIZE} OFFSET ${(data.page - 1) * PAGE_SIZE}`),
        tx.$queryRaw<{ total: number; unread: number }[]>(Prisma.sql`SELECT count(*)::integer AS total, count(*) FILTER (WHERE ${unreadSql(scope.userId)})::integer AS unread FROM "Conversation" c WHERE ${where}`),
      ]);
      const rows = await tx.conversation.findMany({ where: { id: { in: ids.map(row => row.id) }, organisationId: scope.organisationId, productId }, include: summaryInclude(scope.organisationId, scope.userId) });
      const byId = new Map(rows.map(row => [row.id, row]));
      const conversations = await Promise.all(ids.map(row => this.summary(tx, byId.get(row.id)!, scope, row.unread)));
      return { conversations, pagination: { page: data.page, pageSize: PAGE_SIZE, total: counts.total }, unreadCount: counts.unread };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  @Get('products/:productId/conversations/members')
  async members(@Req() req: AuthenticatedRequest, @Param('productId') productId: string) {
    const { organisationId } = req.organisationMembership!;
    return (await this.projectMembers(this.prisma, organisationId, productId))
      .map(({ userId, user }) => ({ userId, user }));
  }

  @Post('products/:productId/conversations')
  async create(@Req() req: AuthenticatedRequest, @Param('productId') productId: string, @Body() body: unknown) {
    assertCanWrite(req);
    const scope = req.organisationMembership!, data = parse(createConversationSchema, body);
    const hash = requestHash({ title: data.title, body: data.body, mentions: data.mentionedUserIds, contextType: data.contextType ?? null, contextId: data.contextId ?? null });
    return this.prisma.$transaction(async tx => {
      await lockProductForMutation(tx, scope.organisationId, productId);
      await this.assertProduct(tx, scope.organisationId, productId);
      const existing = await tx.conversation.findFirst({ where: { organisationId: scope.organisationId, productId, createdById: scope.userId, clientId: data.clientId } });
      if (existing) {
        this.assertReplay(existing.requestHash, hash);
        const message = await tx.conversationMessage.findFirstOrThrow({ where: { conversationId: existing.id, organisationId: scope.organisationId, authorId: scope.userId, clientId: data.clientId }, include: messageInclude });
        return this.sendResult(tx, scope, message, false);
      }
      await this.assertMentions(tx, scope.organisationId, productId, data.mentionedUserIds);
      if (scope.businessRole === 'STAFF' && data.contextType && !await this.staffCanLinkTask(tx, scope, productId, data.contextType, data.contextId!)) {
        throw new ForbiddenException('Staff can only link a task assigned to them.');
      }
      const context = data.contextType ? await this.sharedContext(tx, scope.organisationId, productId, data.contextType, data.contextId!) : null;
      if (data.contextType && !context) throw new BadRequestException('Choose a shared record from this product. Private or unavailable records cannot be linked to a team conversation.');
      const conversation = await tx.conversation.create({ data: {
        organisationId: scope.organisationId, productId, createdById: scope.userId, clientId: data.clientId, requestHash: hash,
        title: data.title, contextType: context?.entityType ?? null, contextId: context?.entityId ?? null,
      } });
      const message = await this.saveMessage(tx, conversation, scope, data, true);
      await tx.auditLog.create({ data: {
        organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'Conversation', entityId: conversation.id,
        action: 'CREATED', after: { title: conversation.title, contextType: conversation.contextType, contextId: conversation.contextId, messageId: message.id },
      } });
      return this.sendResult(tx, scope, message, true);
    });
  }

  @Get('conversations/:id')
  async detail(@Req() req: AuthenticatedRequest, @Param('id') id: string) {
    return this.readConversation(req.organisationMembership!, id, {});
  }

  @Get('conversations/:id/messages')
  async messages(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Query() query: unknown = {}) {
    const scope = req.organisationMembership!, data = parse(messagesQuerySchema, query);
    return this.readConversation(scope, id, data);
  }

  @Post('conversations/:id/messages')
  async reply(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const scope = req.organisationMembership!, data = parse(conversationMessageSchema, body);
    return this.prisma.$transaction(async tx => {
      const conversation = await this.lockConversation(tx, id, scope);
      const existing = await tx.conversationMessage.findFirst({ where: { organisationId: scope.organisationId, conversationId: id, authorId: scope.userId, clientId: data.clientId }, include: messageInclude });
      if (existing) {
        this.assertReplay(existing.requestHash, messageHash(data));
        return this.sendResult(tx, scope, existing, false);
      }
      if (conversation.resolvedAt) throw new ConflictException('This conversation is resolved. Reopen it before sending another message.');
      await this.assertMentions(tx, scope.organisationId, conversation.productId, data.mentionedUserIds);
      const message = await this.saveMessage(tx, conversation, scope, data);
      await tx.auditLog.create({ data: {
        organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'Conversation', entityId: id,
        action: 'MESSAGE_ADDED', after: { messageId: message.id, mentionedUserIds: data.mentionedUserIds },
      } });
      return this.sendResult(tx, scope, message, true);
    });
  }

  @Patch('conversations/:id/read')
  async read(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown = {}) {
    const scope = req.organisationMembership!, data = parse(conversationReadSchema, body);
    return this.prisma.$transaction(async tx => {
      await this.lockConversation(tx, id, scope);
      const through = await tx.conversationMessage.findFirst({ where: { organisationId: scope.organisationId, conversationId: id, ...(data.throughMessageId ? { id: data.throughMessageId } : {}) }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, createdAt: true } });
      if (data.throughMessageId && !through) throw new BadRequestException('Choose a message from this conversation.');
      if (through) await this.markReadThrough(tx, id, scope, through);
      const participant = await tx.conversationParticipant.findFirst({ where: { organisationId: scope.organisationId, conversationId: id, userId: scope.userId }, select: { lastReadAt: true } });
      return { lastReadAt: participant?.lastReadAt ?? null };
    });
  }

  @Patch('conversations/:id/follow')
  async follow(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const scope = req.organisationMembership!, data = parse(conversationFollowSchema, body);
    return this.prisma.$transaction(async tx => {
      await this.lockConversation(tx, id, scope);
      const participant = await tx.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: id, userId: scope.userId } },
        create: { organisationId: scope.organisationId, conversationId: id, userId: scope.userId, following: data.following, followPreferenceSet: true },
        update: { organisationId: scope.organisationId, following: data.following, followPreferenceSet: true }, select: { following: true },
      });
      return participant;
    });
  }

  @Patch('conversations/:id')
  async resolve(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    assertCanWrite(req);
    const scope = req.organisationMembership!, data = parse(conversationResolveSchema, body);
    return this.prisma.$transaction(async tx => {
      const conversation = await this.lockConversation(tx, id, scope);
      if (!this.canManage(conversation, scope)) throw new ForbiddenException('Only the conversation starter or a workspace administrator can resolve or reopen it.');
      if (Boolean(conversation.resolvedAt) !== data.resolved) {
        const resolvedAt = data.resolved ? new Date() : null;
        await tx.conversation.update({ where: { id }, data: { resolvedAt } });
        await tx.auditLog.create({ data: {
          organisationId: scope.organisationId, actorUserId: scope.userId, entityType: 'Conversation', entityId: id,
          action: data.resolved ? 'RESOLVED' : 'REOPENED', before: { resolvedAt: conversation.resolvedAt?.toISOString() ?? null }, after: { resolvedAt: resolvedAt?.toISOString() ?? null },
        } });
      }
      return { conversation: await this.loadSummary(tx, id, scope) };
    });
  }

  private async assertProduct(tx: Db, organisationId: string, productId: string) {
    if (!await tx.product.findFirst({ where: { id: productId, ...activeProduct(organisationId) }, select: { id: true } })) throw new NotFoundException('Active product not found.');
  }

  private readConversation(scope: Scope, id: string, query: z.output<typeof messagesQuerySchema>) {
    return this.prisma.$transaction(async tx => {
      const conversation = await this.loadSummary(tx, id, scope);
      return { conversation, ...await this.messagePage(tx, id, scope.organisationId, query) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async sendResult(tx: Db, scope: Scope, message: Message, created: boolean) {
    return { created, conversation: await this.loadSummary(tx, message.conversationId, scope), message: (await this.messagesDto(tx, [message], scope.organisationId))[0] };
  }

  private async lockConversation(tx: Db, id: string, scope: Scope) {
    const reference = await tx.conversation.findFirst({ where: activeConversation(scope.organisationId, id), select: { productId: true } });
    if (!reference) throw new NotFoundException('Conversation not found.');
    await lockProductForMutation(tx, scope.organisationId, reference.productId);
    const row = await tx.conversation.findFirst({ where: { ...activeConversation(scope.organisationId, id), productId: reference.productId } });
    if (!row) throw new NotFoundException('Conversation not found.');
    return row;
  }

  private async loadSummary(tx: Db, id: string, scope: Scope) {
    const row = await tx.conversation.findFirst({ where: activeConversation(scope.organisationId, id), include: summaryInclude(scope.organisationId, scope.userId) });
    if (!row) throw new NotFoundException('Conversation not found.');
    const [state] = await tx.$queryRaw<{ unread: boolean }[]>(Prisma.sql`SELECT ${unreadSql(scope.userId)} AS unread FROM "Conversation" c WHERE c.id = ${id} AND c."organisationId" = ${scope.organisationId}`);
    return this.summary(tx, row, scope, state.unread);
  }

  private canManage(row: { createdById: string }, scope: Scope) {
    return scope.role !== 'VIEWER' && (row.createdById === scope.userId || ['OWNER', 'ADMIN'].includes(scope.role));
  }

  private async summary(tx: Db, row: SummaryRow, scope: Scope, unread: boolean) {
    const context = row.contextType && row.contextId
      && (scope.businessRole !== 'STAFF' || await this.staffCanLinkTask(tx, scope, row.productId, row.contextType, row.contextId))
      ? await this.sharedContext(tx, scope.organisationId, row.productId, row.contextType, row.contextId) : null;
    const participant = row.participants[0], latest = row.messages[0];
    return {
      id: row.id, productId: row.productId, title: row.title, createdBy: row.createdBy,
      createdAt: row.createdAt, updatedAt: row.updatedAt, resolvedAt: row.resolvedAt,
      following: participant?.following ?? false, lastReadAt: participant?.lastReadAt ?? null, unread,
      messageCount: row._count.messages, lastMessage: latest ? { id: latest.id, body: latest.body.slice(0, 280), createdAt: latest.createdAt, author: latest.author } : null,
      context, contextUnavailable: Boolean(row.contextType || row.contextId) && !context, canManage: this.canManage(row, scope),
    };
  }

  private async staffCanLinkTask(tx: Db, scope: Scope, productId: string, entityType: string, id: string) {
    return entityType === 'ActionItem' && !!await tx.actionItem.findFirst({ where: {
      id, organisationId: scope.organisationId, productId, assigneeId: scope.userId, visibility: 'SHARED',
    }, select: { id: true } });
  }

  private async sharedContext(tx: Db, organisationId: string, productId: string, entityType: string, entityId: string) {
    if (['Conversation', 'PersonalActionItem', 'PersonalTracker'].includes(entityType) || !(NOTIFICATION_TARGET_TYPES as readonly string[]).includes(entityType)) return null;
    // Conversations are workspace-visible. An empty viewer never owns private records,
    // including evidence that inherits private-task access; linked metadata stays shared.
    const target = await resolveNotificationTarget(tx, organisationId, '', entityType, entityId);
    if (!target || target.productId !== productId) return null;
    return { ...target, title: target.entityType.replace(/([a-z])([A-Z])/g, '$1 $2') };
  }

  private assertReplay(existing: string, incoming: string) {
    if (existing !== incoming) throw new ConflictException('This send request was already used for different content. Refresh before sending again.');
  }

  private async projectMembers(tx: Db, organisationId: string, productId: string, ids?: string[]) {
    const product = await tx.product.findFirst({
      where: { id: productId, ...activeProduct(organisationId) },
      select: { leadAnalystId: true, assistantAnalystId: true, projectManagerId: true },
    });
    if (!product) throw new NotFoundException('Project not found.');
    const members = await tx.membership.findMany({
      where: { organisationId, companySetupOnly: false, role: { not: 'ROLE_ADMIN' },
        ...(ids ? { userId: { in: ids } } : {}) },
      select: { userId: true, businessRole: true, user: { select: { ...authorSelect, email: true } } },
    });
    if (!product.leadAnalystId || !members.length) return members;
    const staff = await tx.actionItem.findMany({
      where: { organisationId, productId, visibility: 'SHARED', assigneeId: { in: members.map(m => m.userId) } },
      distinct: ['assigneeId'], select: { assigneeId: true },
    });
    const assignees = new Set(staff.map(row => row.assigneeId));
    return members.filter(m => isExecutive(m.businessRole)
      || (m.businessRole === 'BUSINESS_ANALYST' && [product.leadAnalystId, product.assistantAnalystId].includes(m.userId))
      || (m.businessRole === 'PROJECT_MANAGER' && product.projectManagerId === m.userId)
      || assignees.has(m.userId));
  }

  private async assertMentions(tx: Db, organisationId: string, productId: string, ids: string[]) {
    if (!ids.length) return;
    const members = await this.projectMembers(tx, organisationId, productId, ids);
    if (members.length !== ids.length) throw new BadRequestException('Mention only current members of this workspace who can access this project.');
  }

  private async saveMessage(tx: Db, conversation: Conversation, scope: Scope, data: MessageInput, firstMessage = false) {
    // A transaction may have waited for the product guard. Its start time must not
    // place a newly committed message behind a read cursor; order sends monotonically.
    const [stamp] = await tx.$queryRaw<{ createdAt: Date }[]>(Prisma.sql`SELECT GREATEST(
      (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3),
      COALESCE((SELECT MAX("createdAt") FROM "ConversationMessage" WHERE "organisationId" = ${scope.organisationId} AND "conversationId" = ${conversation.id}), 'epoch'::timestamp) + INTERVAL '1 millisecond'
    ) AS "createdAt"`);
    const message = await tx.conversationMessage.create({ data: {
      organisationId: scope.organisationId, conversationId: conversation.id, authorId: scope.userId, createdAt: stamp.createdAt,
      clientId: data.clientId, requestHash: messageHash(data), body: data.body, mentionedUserIds: data.mentionedUserIds,
    }, include: messageInclude });
    await tx.conversation.update({ where: { id: conversation.id }, data: { updatedAt: message.createdAt } });
    await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId: conversation.id, userId: scope.userId } }, create: { organisationId: scope.organisationId, conversationId: conversation.id, userId: scope.userId, following: true }, update: { organisationId: scope.organisationId } });
    // Merely reading creates a watermark row; it is not an explicit opt-out.
    await tx.conversationParticipant.updateMany({ where: { organisationId: scope.organisationId, conversationId: conversation.id, userId: scope.userId, followPreferenceSet: false, following: false }, data: { following: true } });
    if (firstMessage) await this.markReadThrough(tx, conversation.id, scope, message);
    const followers = await tx.conversationParticipant.findMany({ where: { organisationId: scope.organisationId, conversationId: conversation.id, following: true }, select: { userId: true } });
    const candidateIds = [...new Set([...followers.map(row => row.userId), ...data.mentionedUserIds])].filter(id => id !== scope.userId);
    const members = candidateIds.length ? await this.projectMembers(tx, scope.organisationId, conversation.productId, candidateIds) : [];
    if (members.length) await tx.notification.createMany({ data: members.map(({ userId }) => {
      const mentioned = data.mentionedUserIds.includes(userId);
      return {
        organisationId: scope.organisationId, userId, type: mentioned ? 'CONVERSATION_MENTION' : 'CONVERSATION_REPLY',
        title: mentioned ? 'You were mentioned in a conversation' : 'New conversation reply',
        body: `${message.author.name || 'A workspace member'} ${mentioned ? 'mentioned you' : 'replied'} in “${conversation.title}”.`.slice(0, 2000),
        entityType: 'Conversation', entityId: conversation.id, conversationMessageId: message.id,
      };
    }) });
    return message;
  }

  private async markReadThrough(tx: Db, conversationId: string, scope: Scope, through: { id: string; createdAt: Date }) {
    const existing = await tx.conversationParticipant.findFirst({ where: { organisationId: scope.organisationId, conversationId, userId: scope.userId } });
    await tx.notification.updateMany({ where: {
      organisationId: scope.organisationId, userId: scope.userId, entityType: 'Conversation', entityId: conversationId, readAt: null,
      conversationMessage: { is: { organisationId: scope.organisationId, conversationId, OR: [
        { createdAt: { lt: through.createdAt } }, { createdAt: through.createdAt, id: { lte: through.id } },
      ] } },
    }, data: { readAt: new Date() } });
    if (existing?.lastReadAt && (existing.lastReadAt > through.createdAt || (existing.lastReadAt.getTime() === through.createdAt.getTime() && (existing.lastReadMessageId ?? '') >= through.id))) return;
    await tx.conversationParticipant.upsert({ where: { conversationId_userId: { conversationId, userId: scope.userId } },
      create: { organisationId: scope.organisationId, conversationId, userId: scope.userId, following: false, lastReadAt: through.createdAt, lastReadMessageId: through.id },
      update: { organisationId: scope.organisationId, lastReadAt: through.createdAt, lastReadMessageId: through.id },
    });
  }

  private async messagePage(tx: Db, conversationId: string, organisationId: string, data: z.output<typeof messagesQuerySchema>) {
    const cursorId = data.before ?? data.after;
    const cursor = cursorId ? await tx.conversationMessage.findFirst({ where: { id: cursorId, conversationId, organisationId }, select: { id: true, createdAt: true } }) : null;
    if (cursorId && !cursor) throw new BadRequestException('The message cursor does not belong to this conversation.');
    const direction = data.after ? 'asc' : 'desc';
    const comparison = data.after ? 'gt' : 'lt';
    const boundary: Prisma.ConversationMessageWhereInput = cursor ? { OR: [
      { createdAt: { [comparison]: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { [comparison]: cursor.id } },
    ] } : {};
    const rows = await tx.conversationMessage.findMany({ where: { organisationId, conversationId, ...boundary }, include: messageInclude, orderBy: [{ createdAt: direction }, { id: direction }], take: MESSAGE_PAGE_SIZE + 1 });
    const hasMore = rows.length > MESSAGE_PAGE_SIZE, page = rows.slice(0, MESSAGE_PAGE_SIZE);
    if (!data.after) page.reverse();
    return { messages: await this.messagesDto(tx, page, organisationId), pagination: {
      pageSize: MESSAGE_PAGE_SIZE, olderCursor: !data.after && hasMore ? page[0]?.id ?? null : null,
      newerCursor: page.at(-1)?.id ?? data.after ?? null, hasMore,
    } };
  }

  private async messagesDto(tx: Db, messages: Message[], organisationId: string) {
    const ids = [...new Set(messages.flatMap(message => message.mentionedUserIds))];
    const members = ids.length ? await tx.membership.findMany({ where: { organisationId, userId: { in: ids } }, select: { user: { select: authorSelect } } }) : [];
    const byId = new Map(members.map(row => [row.user.id, row.user]));
    return messages.map(message => ({ id: message.id, body: message.body, createdAt: message.createdAt, author: message.author,
      mentionedUsers: message.mentionedUserIds.flatMap(id => byId.get(id) ?? []),
    }));
  }
}
