import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { ReceiptSummary } from '../protocol/presentation';
import {
  actionSchemas,
  receiptSchema,
  terminal,
  type Action,
  type Receipt,
  type ReceiptQuery,
  ControlError,
} from '../protocol/schema';

const recordSchema = z.object({
  owner: z.string(),
  hash: z.string(),
  expiresAt: z.number(),
  steps: z
    .array(z.enum(Object.keys(actionSchemas) as Action['action'][]))
    .max(16)
    .optional(),
  receipt: receiptSchema,
});
const fileSchema = z.object({
  version: z.literal(1),
  records: z.array(recordSchema).max(2000),
  fences: z.record(z.string(), z.number()),
});
const header = Buffer.from('{"version":1,"records":[');
const byteLimit = 8_000_000;
type RecordEntry = z.infer<typeof recordSchema>;
export const recordKey = (owner: string, id: string): string => `${owner}/${id}`;

/** A bounded write-ahead receipt store; uncertain executions are never replayed. */
export class Journal {
  private readonly records = new Map<string, RecordEntry>();
  private readonly fences = new Map<string, number>();
  private readonly encoded = new WeakMap<RecordEntry, Buffer>();
  private readonly rows = new Map<string, number>();
  private readonly summariesByRecord = new WeakMap<RecordEntry, ReceiptSummary>();
  private nextRow = 1;
  constructor(
    private readonly file?: string,
    private readonly now = Date.now,
    private readonly limit = 2000,
  ) {
    if (file && existsSync(file)) {
      const content = readFileSync(file, 'utf8');
      let remaining = byteLimit - Buffer.byteLength(content);
      if (remaining < 0) throw new Error('Receipt journal exceeds size limit');
      const data = fileSchema.parse(JSON.parse(content));
      let interrupted = false;
      for (const record of data.records) {
        if (!terminal(record.receipt)) {
          interrupted = true;
          const recovered: Receipt = {
            ...record.receipt,
            status: 'unknown',
            updatedAt: now(),
            detail: 'Client restarted before execution was confirmed',
          };
          const growth =
            Buffer.byteLength(JSON.stringify(recovered)) -
            Buffer.byteLength(JSON.stringify(record.receipt));
          // Even a full v1 file can fit "unknown" in place of "running" or
          // "accepted". Keep the original progress and time if the note won't fit.
          if (growth <= remaining) {
            record.receipt = recovered;
            remaining -= growth;
          } else record.receipt.status = 'unknown';
        }
        this.records.set(recordKey(record.owner, record.receipt.id), record);
      }
      for (const [key, expiry] of Object.entries(data.fences)) this.fences.set(key, expiry);
      if (this.prune() || interrupted) this.save();
    }
  }
  get(owner: string, id: string): RecordEntry | undefined {
    const record = this.records.get(recordKey(owner, id));
    return record && structuredClone(record);
  }
  list(owner?: string, { session, limit = 100, compact }: ReceiptQuery = {}): Receipt[] {
    const entries = [...this.records.values()];
    const result: Receipt[] = [];
    for (let i = entries.length - 1; i >= 0 && result.length < limit; i--) {
      const row = entries[i]!;
      if (owner !== undefined && row.owner !== owner) continue;
      const receipt = row.receipt;
      if (session !== undefined && receipt.session !== session) continue;
      if (compact) {
        const { protocol, id, session, status, completed, total, updatedAt, results } = receipt;
        result.push({
          protocol,
          id,
          session,
          status,
          completed,
          total,
          updatedAt,
          results: results.map(({ outcome }) => ({ outcome })),
        });
      } else result.push(structuredClone(receipt));
    }
    return result;
  }
  /** Reserve space for pending work, even if many newer queued jobs were cancelled. */
  private visibleRecords() {
    const rows = [...this.records.values()].reverse();
    if (rows.length <= 100) return rows;
    const pending = rows.reduce((n, row) => n + Number(!terminal(row.receipt)), 0);
    let recent = 100 - pending;
    return rows.filter((row) => !terminal(row.receipt) || recent-- > 0).slice(0, 100);
  }
  /** Stable identity for a row, new summary object for each change. Never expose the private owner. */
  summaries(): ReceiptSummary[] {
    return this.visibleRecords().map((record) => {
      const cached = this.summariesByRecord.get(record);
      if (cached) return cached;
      const { owner, steps, receipt } = record;
      const key = recordKey(owner, receipt.id);
      const rowId = this.rows.get(key) ?? this.nextRow++;
      this.rows.set(key, rowId);
      const summary: ReceiptSummary = {
        ...receipt,
        results: receipt.results.map(({ outcome }) => ({ outcome })),
        rowId,
        detailsThrough:
          receipt.results.findLastIndex((result) => !!(result.answer || result.detail)) + 1,
        steps: steps?.slice(),
        source: owner === 'external' ? 'agent' : owner === 'preview' ? 'preview' : 'channel',
      };
      this.summariesByRecord.set(record, summary);
      return summary;
    });
  }
  /** Do not resolve an old row id against another owner, even when public ids coincide. */
  recentReceipt(rowId: number): Receipt | undefined {
    const record = this.visibleRecords().find(
      ({ owner, receipt }) => this.rows.get(recordKey(owner, receipt.id)) === rowId,
    );
    return record && structuredClone(record.receipt);
  }
  markUncertain(owner: string, receipt: Receipt): void {
    const key = recordKey(owner, receipt.id);
    const record = this.records.get(key);
    if (record) this.records.set(key, { ...record, receipt: structuredClone(receipt) });
  }
  put(record: RecordEntry): void {
    this.prune();
    const key = recordKey(record.owner, record.receipt.id);
    if (!this.records.has(key) && this.records.size >= this.limit)
      throw new ControlError(
        'capacity',
        'Receipt capacity reached; retry after records expire',
        429,
      );
    const previous = this.records.get(key);
    this.records.set(key, structuredClone(record));
    // Acceptance is flushed before dispatch. With no result yet, either state
    // recovers as unknown after interruption. Live queries still see running.
    if (
      previous?.receipt.status === 'accepted' &&
      previous.hash === record.hash &&
      record.receipt.status === 'running' &&
      !record.receipt.results.length
    )
      return;
    try {
      this.save();
    } catch (error) {
      if (previous) this.records.set(key, previous);
      else this.records.delete(key);
      throw error;
    }
  }
  fence(owner: string, sessions: string | readonly string[]): void {
    this.prune();
    const keys = new Set(
      (typeof sessions === 'string' ? [sessions] : sessions).map((session) =>
        recordKey(owner, session),
      ),
    );
    if (!keys.size) return;
    if (this.fences.size + [...keys].filter((key) => !this.fences.has(key)).length > 2000)
      throw new ControlError('capacity', 'Cancellation fence capacity reached', 429);
    const expiry = this.now() + 300_000;
    for (const key of keys) this.fences.set(key, expiry);
    this.save();
  }
  /** Persist queued cancellations together. In-flight jobs still await the renderer. */
  cancelQueued(jobs: readonly { owner: string; receipt: Receipt }[]): void {
    if (!jobs.length) return;
    const previous = new Map<string, RecordEntry>();
    try {
      for (const { owner, receipt } of jobs) {
        const key = recordKey(owner, receipt.id);
        const record = this.records.get(key);
        if (record?.receipt.status !== 'accepted' || receipt.status !== 'cancelled')
          throw new Error('Invalid queued cancellation');
        previous.set(key, record);
        this.records.set(key, { ...record, receipt: structuredClone(receipt) });
      }
      this.save();
    } catch (error) {
      for (const [key, record] of previous) this.records.set(key, record);
      throw error;
    }
  }
  fenced(owner: string, session: string): boolean {
    return (this.fences.get(recordKey(owner, session)) ?? 0) > this.now();
  }
  private prune(): boolean {
    const now = this.now();
    const before = this.records.size + this.fences.size;
    for (const [key, value] of this.records)
      if (value.expiresAt < now - 86_400_000 && terminal(value.receipt)) {
        this.records.delete(key);
        this.rows.delete(key);
      }
    for (const [key, expiry] of this.fences) if (expiry <= now) this.fences.delete(key);
    return before !== this.records.size + this.fences.size;
  }
  private save(): void {
    if (!this.file) return;
    // Records are replaced on change. Reuse the exact UTF-8 bytes of unchanged
    // rows while keeping a single, atomically replaced, backwards-readable file.
    const parts: Buffer[] = [header];
    let bytes = header.length;
    for (const record of this.records.values()) {
      let row = this.encoded.get(record);
      if (!row) {
        row = Buffer.from(',' + JSON.stringify(record));
        this.encoded.set(record, row);
      }
      const part = parts.length === 1 ? row.subarray(1) : row;
      parts.push(part);
      bytes += part.length;
    }
    const tail = Buffer.from('],"fences":' + JSON.stringify(Object.fromEntries(this.fences)) + '}');
    parts.push(tail);
    bytes += tail.length;
    if (bytes > byteLimit) throw new ControlError('capacity', 'Receipt storage is full', 429);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, Buffer.concat(parts, bytes), { mode: 0o600, flush: true });
    renameSync(`${this.file}.tmp`, this.file);
  }
}
