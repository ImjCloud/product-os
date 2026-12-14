import { z } from 'zod';
const uatFields = { uatRequired: z.boolean().optional(), uatCycleId: z.string().trim().min(1).max(128).nullable().optional() };
export const createReleaseSchema = z.object({ ...uatFields, requirementId: z.string().trim().min(1).max(128).optional(), version: z.string().trim().min(1).max(40), targetDate: z.string().datetime().nullable().optional() }).strict();
export const updateReleaseSchema = z.object({ ...uatFields, version: z.string().trim().min(1).max(40).optional(), targetDate: z.string().datetime().nullable().optional(), status: z.enum(['PLANNING','READY','RELEASED']).optional() }).strict().refine(v => Object.keys(v).length > 0);
export const checkSchema = z.object({
  completed: z.boolean().optional(),
  evidence: z.string().trim().max(600).nullable().optional(),
}).strict().refine(value => value.completed !== undefined || value.evidence !== undefined, 'Provide a check status or evidence.');
