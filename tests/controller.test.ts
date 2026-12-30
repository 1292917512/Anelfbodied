import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Controller } from '../src/runtime/controller';
import type { ActionDriver } from '../src/runtime/ports';
import { Journal } from '../src/runtime/journal';
import { PROTOCOL, type Command, type ActionResult } from '../src/protocol/schema';

const command = (id: string, session = 'session'): Command => ({
  protocol: PROTOCOL,
  id,
  session,
  expiresAt: Date.now() + 30000,
  commands: [{ action: 'emote', name: 'happy', durationMs: 100 }],
});
class Driver implements ActionDriver {
  calls = 0;
  resolve?: (result: ActionResult) => void;
  async execute(_action: unknown, signal: AbortSignal): Promise<ActionResult> {
    this.calls++;
    return new Promise((resolve) => {
      const cancel = () => resolve({ outcome: 'cancelled' });
      signal.addEventListener('abort', cancel, { once: true });
      this.resolve = (result) => {
        signal.removeEventListener('abort', cancel);
        resolve(result);
      };
      if (signal.aborted) cancel();
    });
  }
}
it('keeps action labels in local summaries without persisting command text or changing wire receipts', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'label-journal-')), 'receipts.json');
  const journal = new Journal(file);
  const controller = new Controller({ execute: async () => ({ outcome: 'completed' }) }, journal);
  controller.submit('external', {
    ...command('labels'),
    commands: [
      { action: 'say', text: 'not-for-storage' },
      { action: 'emote', name: 'happy' },
    ],
  });
  const receipt = await controller.wait('external', 'labels');
  expect(receipt).not.toHaveProperty('steps');
  expect(receipt).not.toHaveProperty('source');
  await controller.close();
  const raw = readFileSync(file, 'utf8');
  expect(raw).not.toContain('not-for-storage');
  const restored = new Journal(file);
  expect(restored.summaries()).toMatchObject([
    { id: 'labels', steps: ['say', 'emote'], source: 'agent' },
  ]);
  expect(restored.list('external')).toEqual([receipt]);
  const legacy = JSON.parse(raw);
  delete legacy.records[0].steps;
  writeFileSync(file, JSON.stringify(legacy));
  expect(new Journal(file).summaries()[0]).toMatchObject(receipt);
});

describe('shared controller', () => {
  it('deduplicates identical commands and rejects changed payloads', async () => {
    const driver = new Driver(),
      controller = new Controller(driver, new Journal());
    const input = command('one');
    controller.submit('client', input);
    controller.submit('client', input);
    expect(driver.calls).toBe(1);
    expect(() => controller.submit('client', { ...input, session: 'different' })).toThrow(
      'different content',
    );
    driver.resolve?.({ outcome: 'completed' });
    expect((await controller.wait('client', 'one')).status).toBe('completed');
    expect(controller.submit('client', input).status).toBe('completed');
    expect(driver.calls).toBe(1);
  });
  it('cancels running and queued work, fences late commands, and permits a new session', async () => {
    const driver = new Driver(),
      controller = new Controller(driver, new Journal());
    controller.submit('one', command('a'));
    controller.submit('one', command('b'));
    const receipts = await controller.cancel('one', { session: 'session' });
    expect(receipts.map((item) => item.status)).toEqual(['cancelled', 'cancelled']);
    expect(driver.calls).toBe(1);
    expect(() => controller.submit('one', command('late'))).toThrow('session was cancelled');
    controller.submit('one', command('new', 'fresh'));
    await controller.close();
    expect(driver.calls).toBe(2);
  });
  it('keeps partial results and isolates cancellation by owner', async () => {
    let count = 0;
    const driver: ActionDriver = {
      execute: async (_action, signal) => {
        if (++count === 1) return { outcome: 'completed' };
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), { once: true }),
        );
      },
    };
    const controller = new Controller(driver, new Journal());
    const input = command('partial');
    input.commands.push(input.commands[0]!);
    controller.submit('one', input);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await controller.cancel('two', { id: 'partial' })).toEqual([]);
    const [receipt] = await controller.cancel('one', { id: 'partial' });
    expect(receipt?.completed).toBe(1);
    expect(receipt?.results).toHaveLength(2);
    expect(receipt?.status).toBe('cancelled');
  });
  it('releases a queued batch at its own deadline without interrupting a long question', async () => {
    vi.useFakeTimers();
    const driver = new Driver(),
      controller = new Controller(driver, new Journal());
    try {
      controller.submit('one', {
        ...command('question'),
        commands: [{ action: 'ask', question: '继续吗？' }],
      });
      controller.submit('one', { ...command('short'), expiresAt: Date.now() + 200 });
      controller.submit('one', command('next'));
      await vi.advanceTimersByTimeAsync(201);
      expect(controller.get('one', 'short')).toMatchObject({
        status: 'cancelled',
        detail: 'Command expired in queue',
        completed: 0,
        results: [],
      });
      expect(controller.get('one', 'question')?.status).toBe('running');
      expect(controller.get('one', 'next')?.status).toBe('accepted');
      driver.resolve?.({ outcome: 'completed', answer: '好' });
      await controller.wait('one', 'question');
      expect(driver.calls).toBe(2);
      expect(controller.get('one', 'next')?.status).toBe('running');
      await controller.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await controller.close();
      vi.useRealTimers();
    }
  });

  it('does not fence the whole session when a cancellation also specifies an id', async () => {
    const controller = new Controller(new Driver(), new Journal());
    try {
      controller.submit('one', command('active'));
      expect(await controller.cancel('one', { id: 'missing', session: 'session' })).toEqual([]);
      controller.submit('one', command('queued'));
      const result = await controller.cancel('one', { id: 'queued', session: 'session' });
      expect(result.map(({ id }) => id)).toEqual(['queued']);
      expect(controller.submit('one', command('next')).status).toBe('accepted');
      expect(controller.get('one', 'active')?.status).toBe('running');
    } finally {
      await controller.close();
    }
  });

  it('releases receipt observers after timeouts, cancelled reads and terminal results', async () => {
    vi.useFakeTimers();
    const driver = new Driver(),
      controller = new Controller(driver, new Journal());
    try {
      controller.submit('one', command('read'));
      const reader = new AbortController();
      const read = () => controller.wait('one', 'read', { waitMs: 500, signal: reader.signal });
      const initial = vi.getTimerCount();
      const timed = read();
      await vi.advanceTimersByTimeAsync(501);
      expect((await timed).status).toBe('running');
      expect(vi.getTimerCount()).toBe(initial);
      const abort = new AbortController();
      const cancelled = controller.wait('one', 'read', { waitMs: 1000, signal: abort.signal });
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
      expect(vi.getTimerCount()).toBe(initial);
      const final = read();
      driver.resolve?.({ outcome: 'completed' });
      expect((await final).status).toBe('completed');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await controller.close();
      vi.useRealTimers();
    }
  });

  it('rejects stale messages and bounds queue capacity', async () => {
    const controller = new Controller(new Driver(), new Journal());
    expect(() =>
      controller.submit('one', { ...command('expired'), expiresAt: Date.now() - 1 }),
    ).toThrow('expire');
    for (let index = 0; index < 32; index++) controller.submit('one', command(`q${index}`));
    expect(() => controller.submit('one', command('overflow'))).toThrow('queue is full');
    await controller.close();
  });
  it('preserves deduplication across restart and marks interrupted work unknown', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'embodied-journal-')), 'receipts.json');
    const old = new Controller(new Driver(), new Journal(file));
    const input = command('restart');
    old.submit('one', input);
    const newDriver = new Driver();
    const restored = new Controller(newDriver, new Journal(file));
    expect(restored.submit('one', input).status).toBe('unknown');
    expect(newDriver.calls).toBe(0);
    await old.close();
  });
  it('fails closed on corrupt journal and refuses to evict valid dedup records', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'embodied-journal-')), 'receipts.json');
    const journal = new Journal(file, Date.now, 1);
    const controller = new Controller({ execute: async () => ({ outcome: 'completed' }) }, journal);
    controller.submit('one', command('first'));
    await controller.wait('one', 'first');
    expect(() => controller.submit('one', command('second'))).toThrow('capacity');
    expect(JSON.parse(readFileSync(file, 'utf8')).records).toHaveLength(1);
    writeFileSync(file, '{');
    expect(() => new Journal(file)).toThrow();
  });
  it('cancels an expired action at its deadline', async () => {
    const controller = new Controller(new Driver(), new Journal());
    controller.submit('one', { ...command('deadline'), expiresAt: Date.now() + 40 });
    expect(await controller.wait('one', 'deadline')).toMatchObject({
      status: 'cancelled',
      detail: 'Command deadline exceeded',
    });
  });
  it('stops queued actions after a storage failure and exposes uncertainty consistently', async () => {
    const driver = new Driver();
    const journal = new Journal();
    const controller = new Controller(driver, journal);
    controller.submit('one', command('storage'));
    controller.submit('one', command('queued'));
    journal.put = () => {
      throw new Error('Disk unavailable');
    };
    driver.resolve?.({ outcome: 'completed' });
    expect((await controller.wait('one', 'storage')).status).toBe('unknown');
    expect(controller.get('one', 'storage')?.status).toBe('unknown');
    expect((await controller.wait('one', 'queued')).status).toBe('unknown');
    expect(driver.calls).toBe(1);
    expect(() => controller.submit('one', command('next'))).toThrow('shutting down');
  });

  it('stops old active work that fell outside the newest 100 receipts without touching other owners', async () => {
    const driver = new Driver(),
      journal = new Journal();
    const controller = new Controller(driver, journal);
    controller.submit('external', command('running', 'old'));
    controller.submit('channel', command('independent', 'old'));
    for (let i = 0; i < 105; i++) {
      const id = 'cancelled-' + i;
      controller.submit('external', command(id, 'done'));
      await controller.cancel('external', { id });
    }
    expect(controller.list('external')).toHaveLength(100);
    expect(controller.list('external').some((row) => row.id === 'running')).toBe(false);
    const visible = journal.summaries();
    expect(visible).toHaveLength(100);
    expect(visible.some((row) => row.id === 'running')).toBe(true);
    expect(visible.some((row) => row.id === 'independent')).toBe(true);
    expect(await controller.stopOwner('external')).toMatchObject([
      { id: 'running', status: 'cancelled' },
    ]);
    expect(journal.fenced('external', 'old')).toBe(true);
    expect(journal.fenced('channel', 'old')).toBe(false);
    expect(controller.get('channel', 'independent')?.status).toBe('running');
    await controller.close();
  });

  it('cancels running work even when persisting the cancellation fence fails', async () => {
    const driver = new Driver();
    const journal = new Journal();
    const controller = new Controller(driver, journal);
    controller.submit('one', command('stop'));
    journal.fence = () => {
      throw new Error('Disk unavailable');
    };
    await expect(controller.cancel('one', { session: 'session' })).rejects.toThrow(
      'Disk unavailable',
    );
    expect(controller.get('one', 'stop')?.status).toBe('cancelled');
    expect(() => controller.submit('one', command('next'))).toThrow('shutting down');
  });
});
