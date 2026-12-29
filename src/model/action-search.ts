import type { ModelAction } from '../protocol/model';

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

/** Return original offsets so a filtered page and an injected binding refer to the same action. */
export function matchingActions(actions: readonly ModelAction[], query = '', kind = '') {
  const needle = query.trim().toLowerCase();
  const matches: number[] = [];
  actions.forEach((action, index) => {
    if (kind && (kind === 'audio' ? !hasAudio(action) : action.kind !== kind)) return;
    if (
      !needle ||
      action.name.toLowerCase().includes(needle) ||
      action.description.toLowerCase().includes(needle)
    )
      matches.push(index);
  });
  return matches;
}
