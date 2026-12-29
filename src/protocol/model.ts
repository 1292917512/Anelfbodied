import { z } from 'zod';
import type { BehaviorInfo } from '../behavior/registry';
export const modelActionName = z
  .string()
  .min(1)
  .max(120)
  .refine(
    (value) => [...value].every((char) => char.charCodeAt(0) >= 32),
    'Action names cannot contain control characters',
  );
export interface ModelAction {
  name: string;
  description: string;
  kind: string;
  hasAudio?: boolean;
  durationMs: number;
}
export const actionKinds = ['pose', 'animation', 'motion', 'expression', 'sound'] as const;
export const hasAudio = (action: ModelAction) => action.kind === 'sound' || !!action.hasAudio;

/** Count only known kinds. Never use model-provided strings as context keys. */
export function modelActionCounts(actions: readonly ModelAction[]) {
  const counts: Record<string, number> = {};
  for (const action of actions) {
    const kind = actionKinds.find((kind) => kind === action.kind) ?? 'other';
    counts[kind] = (counts[kind] ?? 0) + 1;
    if (hasAudio(action)) counts.audio = (counts.audio ?? 0) + 1;
  }
  return counts;
}
export interface ModelCapabilities {
  skinId: string;
  name: string;
  type: string;
  revision: string;
  status: 'loading' | 'ready' | 'error';
  detail?: string;
  actions: ModelAction[];
  bindings: Record<string, string>;
  behaviors?: BehaviorInfo[];
}
export const modelStatusSchema = z
  .object({
    revision: z.string().min(1).max(100),
    status: z.enum(['loading', 'ready', 'error']),
    detail: z.string().max(500).optional(),
  })
  .strict();
