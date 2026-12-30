import type { ChatLine } from '../../contracts/channel';
import { guideForDisplay } from './guide';

export interface HistoryRow {
  id: number | string;
  role: string;
  content: string;
}

export const historyLimit = 100;

export function historyCursor(lines: ChatLine[]): number | undefined {
  let cursor = 0;
  for (const { id } of lines) {
    if (!id.startsWith('history-')) continue;
    const value = Number(id.slice('history-'.length));
    if (Number.isSafeInteger(value) && value > cursor) cursor = value;
  }
  return cursor || undefined;
}

/** Preserve persisted row order. Equal messages on different rows are distinct. */
export function mergeHistory(
  previous: ChatLine[],
  rows: HistoryRow[],
  controlToken?: string,
  linked?: (localId: string, historyId: string) => void,
): ChatLine[] {
  const saved = new Map<string, ChatLine>();
  const local: ChatLine[] = [];
  for (const line of previous) {
    if (line.id.startsWith('history-')) saved.set(line.id, line);
    else local.push(line);
  }
  for (const row of rows.slice(-historyLimit)) {
    if (!row || !['user', 'assistant'].includes(row.role) || typeof row.content !== 'string')
      continue;
    if (typeof row.id !== 'number' && typeof row.id !== 'string') continue;
    const id = 'history-' + row.id;
    const text = guideForDisplay(row.content, controlToken).slice(0, 16000);
    if (!saved.has(id)) {
      const match = local.findIndex(
        (line) => line.role === row.role && line.text.trim() === text.trim(),
      );
      if (match >= 0) {
        linked?.(local[match]!.id, id);
        local.splice(match, 1);
      }
    }
    saved.set(id, { id, role: row.role, text });
  }
  return [...saved.values(), ...local].slice(-historyLimit);
}
