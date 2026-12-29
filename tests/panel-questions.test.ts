import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import { PanelQuestions, createRendererDriver } from '../src/host/renderer-driver';

const ask = { action: 'ask', question: '继续吗？', options: ['是'], durationMs: 60000 } as const;
function setup() {
  const contents = Object.assign(new EventEmitter(), { send: vi.fn() });
  const questions = new PanelQuestions();
  const driver = createRendererDriver(contents as unknown as WebContents, questions);
  driver.ready();
  return { contents, questions, driver };
}
describe('panel questions', () => {
  it('keeps a question through unrelated replies but withdraws it immediately on cancel', async () => {
    const { driver, questions } = setup();
    const abort = new AbortController();
    const done = driver.execute({ ...ask, options: [...ask.options] }, abort.signal);
    const pending = questions.current!;
    expect(pending).toMatchObject({ question: ask.question, options: ask.options });
    expect(pending.expiresAt).toBeGreaterThan(Date.now());
    driver.acknowledge('other', { outcome: 'completed' });
    expect(questions.current).toBe(pending);
    abort.abort();
    expect(questions.current).toBeNull();
    driver.acknowledge(pending.id, { outcome: 'cancelled' });
    await expect(done).resolves.toEqual({ outcome: 'cancelled' });
  });
  it('clears only the completed prompt and never keeps a question through a reload', async () => {
    const { driver, questions, contents } = setup();
    const signal = new AbortController().signal;
    const action = { ...ask, options: [...ask.options] };
    const first = driver.execute(action, signal);
    const old = questions.current!;
    driver.acknowledge(old.id, { outcome: 'completed', answer: '是' });
    expect(questions.current).toBeNull();
    await first;
    const second = driver.execute(action, signal);
    questions.clear(old.id);
    expect(questions.current?.id).not.toBe(old.id);
    contents.emit('did-start-loading');
    expect(questions.current).toBeNull();
    await expect(second).resolves.toMatchObject({ outcome: 'unknown' });
  });
});
