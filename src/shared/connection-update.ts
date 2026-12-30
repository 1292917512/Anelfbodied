import { applyReceiptUpdate } from './receipt-update';
import { panelAdjustment } from './appearance-update';
import type { ChatLine, ConnectionState } from '../contracts/channel';
import type { ConnectionUpdate, PanelUpdate, Snapshot } from '../contracts/client';

const same = (a: ChatLine, b: ChatLine) => a.id === b.id && a.role === b.role && a.text === b.text;

/** Full replacement for a resync, a single line for a normal turn, no history for status. */
export function connectionUpdate(
  previous: ChatLine[] | undefined,
  next: ConnectionState,
): ConnectionUpdate {
  if (!previous) return next;
  const { messages, ...state } = next;
  const count = messages.length;
  if (previous.length === count && messages.every((line, i) => same(line, previous[i]!)))
    return state;
  const offset = previous.length + 1 - count;
  const line = messages.at(-1);
  if (
    line &&
    (offset === 0 || offset === 1) &&
    !previous.some((row) => row.id === line.id) &&
    messages.every((row, i) => i === count - 1 || same(row, previous[i + offset]!))
  )
    return { ...state, append: { line, count } };
  return next;
}

export function mergePanelUpdate(previous: Snapshot, patch: PanelUpdate): Snapshot {
  const { connection, receiptUpdates, adjustment, ...fields } = patch;
  if (adjustment) Object.assign(fields, panelAdjustment(previous, adjustment));
  if (receiptUpdates) fields.receipts = applyReceiptUpdate(previous.receipts, receiptUpdates);
  if (!connection) return { ...previous, ...fields };
  const { append, messages = previous.connection.messages, ...state } = connection;
  // An event that raced the initial read may already be reflected in the snapshot.
  const rows =
    append && !messages.some((row) => row.id === append.line.id)
      ? [...messages, append.line].slice(-append.count)
      : messages;
  return { ...previous, ...fields, connection: { ...state, messages: rows } };
}
