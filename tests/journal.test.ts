import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL, type Receipt } from '../src/protocol/schema';
import { Controller } from '../src/runtime/controller';
import { Journal } from '../src/runtime/journal';
import { applyReceiptUpdate, receiptUpdate } from '../src/shared/receipt-update';

const dirs: string[] = [];
function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'pet-journal-'));
  dirs.push(root);
  return join(root, 'receipts.json');
}
afterEach(() => {
  for (const root of dirs.splice(0)) rmSync(root, { recursive: true, force: true });
});
const entry = (id: string, now: number, answer = '你好 "伙伴"\n☕️') => ({
  owner: 'external',
  hash: id,
  expiresAt: now + 1000,
  receipt: {
    protocol: PROTOCOL,
    id,
    session: 'session',
    status: 'completed',
    completed: 1,
    total: 1,
    results: [{ outcome: 'completed', answer }],
    updatedAt: now,
  } satisfies Receipt,
});
const read = (path: string) =>
  JSON.parse(readFileSync(path, 'utf8')) as {
    version: number;
    records: { receipt: Receipt }[];
    fences: Record<string, number>;
  };

describe('local receipt summaries', () => {
  it('uses distinct local ids, omits answers and prevents cross-owner lookups', () => {
    const now = Date.now();
    const journal = new Journal();
    journal.put({ ...entry('same', now, 'first-private-answer'), owner: 'channel-one' });
    journal.put({ ...entry('same', now, 'second-private-answer'), owner: 'channel-two' });
    const before = journal.summaries();
    expect(JSON.stringify(before)).not.toMatch(/private-answer|channel-one|channel-two/);
    expect(before[0]?.rowId).not.toBe(before[1]?.rowId);
    expect(journal.recentReceipt(before[1]!.rowId)?.results[0]?.answer).toBe(
      'first-private-answer',
    );
    expect(journal.recentReceipt(before[0]!.rowId)?.results[0]?.answer).toBe(
      'second-private-answer',
    );
    journal.put({ ...entry('same', now, 'changed-private-answer'), owner: 'channel-one' });
    const after = journal.summaries();
    const delta = receiptUpdate(before, after).receiptUpdates!;
    expect(delta.rows).toHaveLength(1);
    expect(delta.order).toBeUndefined();
    expect(delta.rows[0]?.rowId).toBe(before[1]?.rowId);
    const result = applyReceiptUpdate(before, delta);
    expect(result).toEqual(after);
    expect(result[0]).toBe(before[0]);
    expect(applyReceiptUpdate(result, delta)).toEqual(after);
    expect(journal.list('channel-one')[0]?.results[0]?.answer).toBe('changed-private-answer');
    expect(journal.recentReceipt(9999)).toBeUndefined();
  });
  it('retains only current rows across list rollover and never reuses a pruned key', () => {
    let now = Date.now();
    const journal = new Journal(undefined, () => now);
    for (let i = 0; i < 100; i++) journal.put(entry('row-' + i, now));
    const first = journal.summaries();
    const oldest = first.at(-1)!.rowId;
    journal.put(entry('latest', now));
    const next = journal.summaries();
    const changes = receiptUpdate(first, next).receiptUpdates!;
    expect(changes.rows).toHaveLength(1);
    expect(changes.order).toEqual(next.map((row) => row.rowId));
    expect(applyReceiptUpdate(first, changes)).toEqual(next);
    expect(journal.recentReceipt(oldest)).toBeUndefined();
    now += 86_410_000;
    journal.put(entry('row-0', now));
    expect(journal.summaries()[0]?.rowId).not.toBe(oldest);
    expect(journal.recentReceipt(oldest)).toBeUndefined();
  });
});

describe('bulk cancellation', () => {
  const task = (i: number) => ({
    protocol: PROTOCOL,
    id: 'stop-' + i,
    session: 'session-' + (i % 4),
    expiresAt: Date.now() + 30000,
    commands: [{ action: 'emote', name: 'happy', durationMs: 1000 }],
  });
  it('publishes only committed queued cancellations and waits for confirmation of the running action', async () => {
    const file = temporary();
    const journal = new Journal(file);
    let acknowledge!: () => void;
    const driver = vi.fn(
      () =>
        new Promise<{ outcome: 'cancelled' }>((resolve) => {
          acknowledge = () => resolve({ outcome: 'cancelled' });
        }),
    );
    const controller = new Controller({ execute: driver }, journal);
    const saved = vi.spyOn(journal, 'cancelQueued');
    const fences = vi.spyOn(journal, 'fence');
    for (let i = 0; i < 32; i++) controller.submit('external', task(i));
    const queued = controller.wait('external', 'stop-31', {
      signal: new AbortController().signal,
      waitMs: 1000,
    });
    let finished = false;
    const stopping = controller.stopOwner('external').then((r) => {
      finished = true;
      return r;
    });
    await expect(queued).resolves.toMatchObject({ status: 'cancelled' });
    expect(finished).toBe(false);
    expect(controller.get('external', 'stop-0')?.status).toBe('running');
    expect(saved).toHaveBeenCalledOnce();
    expect(fences).toHaveBeenCalledOnce();
    expect(read(file).records.filter((row) => row.receipt.status === 'cancelled')).toHaveLength(31);
    acknowledge();
    expect((await stopping).every((r) => r.status === 'cancelled')).toBe(true);
    expect(driver).toHaveBeenCalledOnce();
    const restored = new Journal(file);
    for (let i = 0; i < 4; i++) expect(restored.fenced('external', 'session-' + i)).toBe(true);
    expect(restored.list().filter((r) => r.status === 'cancelled')).toHaveLength(32);
    await controller.close();
  });

  it('fails closed when a queued cancellation group cannot be saved', async () => {
    const file = temporary();
    const journal = new Journal(file);
    const controller = new Controller(
      {
        execute: (_, signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' })),
          ),
      },
      journal,
    );
    for (let i = 0; i < 4; i++) controller.submit('external', task(i));
    const before = readFileSync(file, 'utf8');
    expect(read(file).records.map((row) => row.receipt.status)).toEqual([
      'running',
      'accepted',
      'accepted',
      'accepted',
    ]);
    mkdirSync(file + '.tmp');
    const closing = controller.close();
    for (let i = 1; i < 4; i++)
      expect(controller.get('external', 'stop-' + i)?.status).toBe('unknown');
    await closing;
    expect(readFileSync(file, 'utf8')).toEqual(before);
    rmSync(file + '.tmp', { recursive: true });
    expect(new Journal(file).list().every((row) => row.status === 'unknown')).toBe(true);
    expect(() => controller.submit('external', task(5))).toThrow('shutting down');
  });
});

describe('receipt persistence', () => {
  it('persists acceptance before the first effect, partial progress before the next, and a single final result', async () => {
    const file = temporary();
    const phases: string[] = [];
    const input = {
      protocol: PROTOCOL,
      id: 'two',
      session: 'demo',
      expiresAt: Date.now() + 20000,
      commands: [
        { action: 'ask', question: '第一题' },
        { action: 'say', text: '已收到' },
      ],
    };
    const driver = vi.fn(async () => {
      const saved = read(file).records[0]!.receipt;
      if (saved.completed === 0) {
        expect(saved.status).toBe('accepted');
        return { outcome: 'completed' as const, answer: '第一份回答' };
      }
      expect(saved).toMatchObject({
        status: 'running',
        completed: 1,
        results: [{ answer: '第一份回答' }],
      });
      copyFileSync(file, file + '.interrupted');
      return { outcome: 'completed' as const };
    });
    const controller = new Controller({ execute: driver }, new Journal(file));
    controller.on('receipt', (receipt: Receipt) => {
      phases.push(receipt.status + '/' + receipt.completed);
      expect(controller.get('external', receipt.id)).toEqual(receipt);
    });
    controller.submit('external', input);
    const receipt = await controller.wait('external', 'two');
    expect(phases).toEqual(['accepted/0', 'running/0', 'running/1', 'completed/2']);
    expect(read(file).records[0]!.receipt).toEqual(receipt);
    await controller.close();
    const restarted = new Controller({ execute: driver }, new Journal(file + '.interrupted'));
    expect(restarted.submit('external', input)).toMatchObject({
      status: 'unknown',
      completed: 1,
      results: [{ answer: '第一份回答' }],
    });
    expect(driver).toHaveBeenCalledTimes(2);
    await restarted.close();
  });

  it('leaves a clean file alone and preserves Unicode when pruning the first cached rows and fences', () => {
    const file = temporary();
    let now = Date.now();
    const seed = JSON.stringify(
      { version: 1, records: [entry('first', now)], fences: {} },
      null,
      2,
    );
    writeFileSync(file, seed);
    const journal = new Journal(file, () => now);
    expect(readFileSync(file, 'utf8')).toBe(seed);
    journal.fence('external', 'run');
    expect(read(file).fences).toEqual({ 'external/run': now + 300000 });
    now += 10000;
    const second = entry('second', now);
    journal.put(second);
    const copy = journal.get('external', 'second')!;
    copy.receipt.results[0]!.answer = 'must not mutate a cached record';
    now += 86400000;
    const last = entry('last', now);
    journal.put(last);
    expect(read(file)).toEqual({ version: 1, records: [second, last], fences: {} });
    expect(new Journal(file, () => now).list()).toEqual([last.receipt, second.receipt]);
    now += 86402000;
    expect(new Journal(file, () => now).list()).toEqual([]);
    expect(read(file)).toEqual({ version: 1, records: [], fences: {} });
  });

  it('refuses a failed initial write and never replays a batch after a failed terminal write', async () => {
    const file = temporary();
    const input = {
      protocol: PROTOCOL,
      id: 'blocked',
      session: 'demo',
      expiresAt: Date.now() + 20000,
      commands: [{ action: 'say', text: 'hello' }],
    };
    const driver = vi.fn(async () => {
      mkdirSync(file + '.tmp');
      return { outcome: 'completed' as const };
    });
    const controller = new Controller({ execute: driver }, new Journal(file));
    mkdirSync(file + '.tmp');
    expect(() => controller.submit('external', input)).toThrow();
    expect(controller.get('external', input.id)).toBeUndefined();
    expect(driver).not.toHaveBeenCalled();
    rmSync(file + '.tmp', { recursive: true });
    controller.submit('external', input);
    expect(await controller.wait('external', input.id)).toMatchObject({ status: 'unknown' });
    expect(controller.list('external')[0]?.status).toBe('unknown');
    expect(read(file).records[0]!.receipt.status).toBe('accepted');
    rmSync(file + '.tmp', { recursive: true });
    const next = new Controller({ execute: driver }, new Journal(file));
    expect(next.submit('external', input)).toMatchObject({ status: 'unknown' });
    expect(driver).toHaveBeenCalledOnce();
    await controller.close();
    await next.close();
  });

  it('recovers interrupted work even when the journal has no space for a restart message', () => {
    const file = temporary();
    const now = Date.now();
    const rows = Array.from({ length: 1950 }, (_, i) => entry(String(i), now, 'x'.repeat(4000)));
    const first = entry('first', now, '已确认的回答');
    const next = entry('next', now);
    const records = [
      ...rows,
      { ...first, receipt: { ...first.receipt, status: 'running', total: 2 } },
      { ...next, receipt: { ...next.receipt, status: 'accepted', completed: 0, results: [] } },
    ];
    const encode = () => JSON.stringify({ version: 1, records, fences: {} });
    let excess = Buffer.byteLength(encode()) - 8_000_000;
    for (const row of rows) {
      if (excess <= 0) break;
      const remove = Math.min(3999, excess);
      row.receipt.results[0]!.answer = 'x'.repeat(4000 - remove);
      excess -= remove;
    }
    const full = encode();
    expect(Buffer.byteLength(full)).toBe(8_000_000);
    writeFileSync(file, full);
    const journal = new Journal(file, () => now + 1);
    expect(journal.get('external', 'first')?.receipt).toEqual({
      ...first.receipt,
      status: 'unknown',
      total: 2,
    });
    expect(journal.get('external', 'next')?.receipt.status).toBe('unknown');
    expect(() => journal.put(entry('overflow', now))).toThrow('storage is full');
    const restored = new Journal(file, () => now + 2);
    expect(restored.list('external', { limit: 2 })).toEqual(journal.list('external', { limit: 2 }));
    expect(read(file).records).toHaveLength(records.length);
  });

  it('counts bytes, rolls back an oversized update and keeps the previous record usable', () => {
    const file = temporary();
    const now = Date.now();
    const large = (id: string) => {
      const record = entry(id, now, '字'.repeat(4000));
      record.receipt.completed = record.receipt.total = 16;
      record.receipt.results = Array(16).fill(record.receipt.results[0]);
      return record;
    };
    const records = Array.from({ length: 41 }, (_, i) => large(String(i)));
    records.push(entry('last', now));
    writeFileSync(file, JSON.stringify({ version: 1, records, fences: {} }));
    const journal = new Journal(file, () => now);
    expect(() => journal.put(large('last'))).toThrow('storage is full');
    expect(journal.get('external', 'last')).toEqual(records.at(-1));
    journal.fence('external', 'after');
    const loaded = new Journal(file, () => now);
    expect(loaded.get('external', 'last')).toEqual(records.at(-1));
    expect(loaded.fenced('external', 'after')).toBe(true);
  });
});
