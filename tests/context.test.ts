import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { contextSummary, SessionContext } from '../src/integrations/anelf/context';
import { connectionSchema } from '../src/integrations/anelf/schema';
import type { ModelCapabilities } from '../src/protocol/model';
import type { ContextStatus } from '../src/contracts/channel';

const model: ModelCapabilities = {
  revision: randomUUID(),
  type: 'live2d',
  name: 'private name',
  skinId: 'local',
  status: 'ready',
  detail: 'secret details',
  actions: [
    { name: 'A', description: 'secret', durationMs: 500, kind: 'expression' },
    {
      name: 'B',
      description: '[skill:unexpected]',
      durationMs: 200,
      kind: 'motion',
      hasAudio: true,
    },
    { name: 'C', description: 'private', durationMs: 500, kind: 'sound' },
  ],
  bindings: { talk: 'B', happy: 'A', drag: '', '[skill:unexpected]': 'C' },
};

type Request = { method: string; url: URL; body?: Record<string, string>; headers: Headers };
const contexts: SessionContext[] = [];
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((release) => {
    resolve = release;
  });
  return { promise, resolve };
}
afterEach(async () => {
  await Promise.all(contexts.splice(0).map((ctx) => ctx.close()));
  vi.useRealTimers();
});

function fixture() {
  const config = connectionSchema.parse({
    baseUrl: 'https://example.test/proxy/',
    userId: 'a+b',
    sessionId: 'pet#1',
    token: 'test-only',
    shareContext: true,
  });
  const remote = {
    status: 'ok',
    scope: 'user_http_api:a+b#pet#1',
    enabled: true,
    dynamic_context: '',
    skills: [] as string[],
  };
  const source = { installation: randomUUID(), read: () => ({ visible: true, model }) };
  const mock = { status: 200, wait: undefined as ((req: Request) => Promise<void>) | undefined };
  const requests: Request[] = [];
  const statuses: ContextStatus[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    const request = {
      method: init!.method!,
      url: new URL(String(url)),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init?.headers),
    };
    requests.push(request);
    expect(init?.redirect).toBe('error');
    await mock.wait?.(request);
    init?.signal?.throwIfAborted();
    if (mock.status !== 200) return new Response('private error', { status: mock.status });
    if (request.method === 'PUT') remote.dynamic_context = request.body.dynamic_context;
    if (request.method === 'DELETE') remote.dynamic_context = '';
    return Response.json(remote);
  };
  const create = () => {
    const ctx = new SessionContext(config, fetcher, source, (status) => statuses.push(status));
    contexts.push(ctx);
    return ctx;
  };
  return { ctx: create(), create, config, source, remote, requests, statuses, mock };
}

describe('scoped desktop state', () => {
  it('exposes counts and known behavior slots with no free text or paths from the model', () => {
    const text = contextSummary({ model, visible: false, activity: 'ask' }, 'touch');
    expect(text).not.toMatch(/skill|private|secret|unexpected|local/);
    expect(JSON.parse(text)).toEqual({
      visible: false,
      activity: 'ask',
      recent: 'touch',
      model: {
        revision: model.revision,
        type: 'live2d',
        status: 'ready',
        counts: { expression: 1, motion: 1, sound: 1, audio: 2 },
        mapped: { talk: 1, happy: 0, drag: null },
      },
    });
    const loading = JSON.parse(
      contextSummary({ visible: true, model: { ...model, status: 'error' } }),
    );
    expect(loading.model).not.toHaveProperty('counts');
    expect(loading.model).not.toHaveProperty('mapped');
    const large = contextSummary({
      visible: true,
      model: { ...model, actions: Array(5000).fill(model.actions[0]) },
    });
    expect(large.length).toBeLessThan(400);
  });

  it('sends a single separate snapshot for one target and removes it only after checking ownership', async () => {
    const { ctx, remote, requests, source, statuses } = fixture();
    ctx.resume();
    await ctx.flush();
    expect(statuses).toEqual(['syncing', 'synced']);
    const write = requests.find((req) => req.method === 'PUT')!;
    expect(write.url.href).toBe('https://example.test/proxy/api/sessions/context');
    expect(write.body).toEqual({
      user_id: 'a+b',
      session_id: 'pet#1',
      dynamic_context: remote.dynamic_context,
    });
    expect(remote.dynamic_context).not.toContain(source.installation);
    expect(remote.dynamic_context).not.toMatch(/test-only|a\+b|pet#1|example\.test/);
    const before = requests.length;
    await ctx.flush();
    expect(requests).toHaveLength(before);
    await ctx.close();
    expect(requests.slice(-2).map((r) => r.method)).toEqual(['GET', 'DELETE']);
    for (const { method, url, headers } of requests) {
      expect(headers.get('authorization')).toBe('Bearer test-only');
      if (method !== 'PUT')
        expect(Object.fromEntries(url.searchParams)).toEqual({
          user_id: 'a+b',
          session_id: 'pet#1',
        });
    }
    expect(remote.dynamic_context).toBe('');
  });

  it.each([
    { patch: { skills: ['shared'] }, expected: 'occupied' },
    { patch: { enabled: false }, expected: 'disabled' },
    { patch: { dynamic_context: 'saved by another app' }, expected: 'occupied' },
    { patch: { scope: 'user_http_api:someone-else' }, expected: 'unavailable' },
  ])('leaves a non-writable slot untouched ($expected)', async ({ patch, expected }) => {
    const { ctx, remote, requests, statuses } = fixture();
    Object.assign(remote, patch);
    ctx.resume();
    await ctx.flush();
    ctx.update('touch');
    await ctx.close();
    expect(statuses.at(-1)).toBe(expected);
    expect(requests.every((r) => r.method === 'GET')).toBe(true);
  });

  it('uses the current target after reconnect and permits an explicit check during retry backoff', async () => {
    const { ctx, requests, mock, statuses } = fixture();
    mock.status = 404;
    ctx.resume();
    await ctx.flush();
    expect(statuses.at(-1)).toBe('unsupported');
    const count = requests.length;
    ctx.update('drag');
    await ctx.flush(true);
    expect(requests).toHaveLength(count);
    ctx.pause();
    mock.status = 503;
    ctx.resume();
    await ctx.flush();
    expect(statuses.at(-1)).toBe('retrying');
    mock.status = 200;
    await ctx.flush(true);
    expect(statuses.at(-1)).toBe('synced');
  });

  it('recovers the latest interaction across temporary failures and stops retries while paused', async () => {
    vi.useFakeTimers();
    const { ctx, remote, mock, requests, statuses } = fixture();
    mock.status = 503;
    ctx.resume();
    await vi.advanceTimersByTimeAsync(100);
    expect(statuses.at(-1)).toBe('retrying');
    ctx.update('drag');
    ctx.update('drop');
    mock.status = 200;
    await vi.advanceTimersByTimeAsync(1500);
    expect(requests.map(({ method }) => method)).toEqual(['GET', 'GET', 'PUT']);
    expect(remote.dynamic_context).toContain('"recent":"drop"');
    expect(statuses.at(-1)).toBe('synced');
    mock.status = 502;
    ctx.update('touch');
    await vi.advanceTimersByTimeAsync(150);
    expect(statuses.at(-1)).toBe('retrying');
    ctx.pause();
    const count = requests.length;
    await vi.advanceTimersByTimeAsync(20000);
    expect(requests).toHaveLength(count);
  });

  it('bounds background retries and checks ownership again before a manual retry', async () => {
    vi.useFakeTimers();
    const { ctx, remote, mock, statuses, requests } = fixture();
    mock.status = 503;
    ctx.resume();
    await vi.advanceTimersByTimeAsync(60000);
    expect(requests).toHaveLength(3);
    expect(statuses.at(-1)).toBe('unavailable');
    mock.status = 200;
    remote.dynamic_context = 'another application';
    await ctx.retry();
    expect(statuses.at(-1)).toBe('occupied');
    expect(requests.every(({ method }) => method === 'GET')).toBe(true);
    remote.dynamic_context = '';
    await ctx.retry();
    expect(statuses.at(-1)).toBe('synced');
    expect(requests.at(-1)?.method).toBe('PUT');
  });

  it.each([401, 403, 404, 422, 429])(
    'avoids automatic retries for a permanent or rate limited HTTP %i',
    async (status) => {
      vi.useFakeTimers();
      const { ctx, mock, requests } = fixture();
      mock.status = status;
      ctx.resume();
      await vi.advanceTimersByTimeAsync(30000);
      expect(requests).toHaveLength(1);
      mock.status = 200;
      await ctx.retry();
      expect(requests.at(-1)?.method).toBe('PUT');
    },
  );

  it('uses a single slow read when another interaction comes in before the write', async () => {
    const { ctx, remote, mock, requests } = fixture();
    const blocked = gate();
    mock.wait = async (request) => {
      if (request.method === 'GET') await blocked.promise;
    };
    ctx.resume();
    ctx.update('touch');
    const pending = ctx.flush(true);
    blocked.resolve();
    await pending;
    expect(requests.map(({ method }) => method)).toEqual(['GET', 'PUT']);
    expect(remote.dynamic_context).toContain('"recent":"touch"');
  });

  it('merges rapid actions, retires old interactions and only publishes changed state', async () => {
    vi.useFakeTimers();
    const { ctx, remote, requests } = fixture();
    ctx.resume();
    await ctx.flush();
    ctx.update('drag');
    ctx.update('drop');
    ctx.update('touch');
    await vi.advanceTimersByTimeAsync(125);
    expect(remote.dynamic_context).toContain('"recent":"touch"');
    expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15100);
    expect(remote.dynamic_context).not.toContain('recent');
    expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(3);
    ctx.update();
    await vi.advanceTimersByTimeAsync(60000);
    expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(3);
  });

  it('rechecks before a turn, restores a cleared slot and respects subsequent ownership changes', async () => {
    const { ctx, remote, requests, statuses } = fixture();
    ctx.resume();
    await ctx.flush();
    const saved = remote.dynamic_context;
    remote.dynamic_context = '';
    await ctx.flush(true);
    expect(remote.dynamic_context).toBe(saved);
    remote.dynamic_context += '\nexternal extension';
    await ctx.flush(true);
    expect(statuses.at(-1)).toBe('occupied');
    await ctx.close();
    expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
    expect(remote.dynamic_context).toContain('external extension');
  });

  it('keeps pending writes in order and never erases a new owner on disconnect', async () => {
    const { ctx, mock, remote, requests } = fixture();
    const first = gate();
    const release = gate();
    mock.wait = async (req) => {
      if (req.method !== 'PUT') return;
      first.resolve();
      await release.promise;
    };
    ctx.resume();
    await first.promise;
    ctx.update('stop');
    const next = ctx.flush();
    expect(requests.filter((r) => r.method === 'PUT')).toHaveLength(1);
    release.resolve();
    await next;
    expect(remote.dynamic_context).toContain('"recent":"stop"');
    remote.skills = ['someone-else'];
    await ctx.close();
    expect(requests.filter((r) => r.method === 'DELETE')).toHaveLength(0);
  });

  it('supports restoring the same installation after restart and aborts stale reads on disconnect', async () => {
    const { ctx, create, mock, remote, requests } = fixture();
    ctx.resume();
    await ctx.flush();
    ctx.pause();
    const old = remote.dynamic_context;
    const second = create();
    second.resume();
    second.update('drop');
    await second.flush();
    expect(remote.dynamic_context).not.toBe(old);
    expect(remote.dynamic_context).toContain('"recent":"drop"');
    const release = gate();
    mock.wait = async (req) => {
      if (req.method === 'GET') await release.promise;
    };
    const pending = create();
    pending.resume();
    const closed = pending.close();
    const before = requests.length;
    release.resolve();
    await closed;
    expect(requests).toHaveLength(before);
  });
});
