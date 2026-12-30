import type { PanelReceipt, PanelUpdate } from '../contracts/client';

/** Unchanged summaries retain their identity while in the host process. */
export function receiptUpdate(
  previous: PanelReceipt[] | undefined,
  next: PanelReceipt[],
): PanelUpdate {
  if (!previous?.length) return { receipts: next };
  const known = new Set(previous);
  const rows = next.filter((row) => !known.has(row));
  if (rows.length === next.length) return { receipts: next };
  return { receiptUpdates: { rows, order: next.map(({ rowId }) => rowId) } };
}

export function applyReceiptUpdate(
  previous: PanelReceipt[],
  change: NonNullable<PanelUpdate['receiptUpdates']>,
) {
  const rows = new Map(previous.map((row) => [row.rowId, row]));
  for (const row of change.rows) rows.set(row.rowId, row);
  return change.order.map((id) => rows.get(id)).filter((row) => row !== undefined);
}
