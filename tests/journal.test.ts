import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL, type Receipt } from '../src/protocol/schema';
import { Controller } from '../src/runtime/controller';
import { Journal } from '../src/runtime/journal';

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
    records: ReturnType<typeof entry>[];
    fences: Record<string, number>;
  };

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
