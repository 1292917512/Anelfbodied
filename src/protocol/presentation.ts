import { z } from 'zod';
import { actionSchema, actionResultSchema, type Action, type Receipt } from './schema';

/** Local display identity and lightweight results. Answers stay in the journal until requested. */
export interface ReceiptSummary extends Receipt {
  rowId: number;
  steps?: Action['action'][];
  source: 'agent' | 'channel' | 'preview';
  detailsThrough: number;
}

/** Messages between a host adapter and its presentation process. */
export const presentationOrderSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('execute'),
      id: z.string().min(1).max(100),
      action: actionSchema,
      replyId: z.string().min(1).max(100).optional(),
    })
    .strict(),
  z.object({ type: z.literal('cancel'), id: z.string().min(1).max(100) }).strict(),
]);
export const presentationReplySchema = z
  .object({
    id: z.string().min(1).max(100),
    result: actionResultSchema,
  })
  .strict();
export type PresentationOrder = z.infer<typeof presentationOrderSchema>;
