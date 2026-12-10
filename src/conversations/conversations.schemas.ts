import { z } from 'zod';

const id = z.string().trim().min(1).max(100);
const mentionedUserIds = z.array(id).max(20).default([]).transform(ids => [...new Set(ids)].sort());
export const conversationMessageSchema = z.object({
  body: z.string().trim().min(1).max(5000), clientId: z.string().uuid(), mentionedUserIds,
}).strict();
export const createConversationSchema = conversationMessageSchema.extend({
  title: z.string().trim().min(1).max(180),
  contextType: z.string().trim().min(1).max(80).optional(), contextId: id.optional(),
}).strict().refine(data => Boolean(data.contextType) === Boolean(data.contextId), 'Provide both contextType and contextId for a linked conversation.');
export const conversationsQuerySchema = z.object({
  page: z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine(page => page <= 100000).default('1'),
  status: z.enum(['open', 'resolved', 'all']).default('open'),
}).strict();
export const messagesQuerySchema = z.object({ before: id.optional(), after: id.optional() }).strict()
  .refine(data => !(data.before && data.after), 'Use either before or after, not both.');
export const conversationReadSchema = z.object({ throughMessageId: id.optional() }).strict();
export const conversationFollowSchema = z.object({ following: z.boolean() }).strict();
export const conversationResolveSchema = z.object({ resolved: z.boolean() }).strict();
