import { it, expect, vi } from 'vitest';
import { McpAccess, type AccessRuntime, type LanEndpoint } from '../src/application/mcp-access';
import { McpLink } from '../src/transports/mcp-link';

const key = 'testing-only-installation-secret-key';
const base = 'http://127.0.0.1:46187';
const lan = { host: '192.168.8.5', port: 46188, peer: '192.168.8.6' };
const enable = { action: 'enable_lan', lan };
function runtime(initial?: unknown, overrides?: Partial<AccessRuntime>) {
  let value = initial;
  const local = new McpLink();
  const remote = new McpLink();
  const close = vi.fn(async () => {});
  const listen = vi.fn(async () => ({ replace: remote.replace.bind(remote), close }));
  const options: AccessRuntime = {
    local,
    transport: 'http',
    interfaces: () => [
      lan.host,
      lan.host,
      '127.0.0.1',
      '203.0.113.4',
      '0.0.0.0',
      '100.78.1.2',
      '172.20.1.2',
      '10.4.5.6',
      '::1',
    ],
    read: () => value,
    save: (next) => {
      value = structuredClone(next);
    },
    listen,
    ...overrides,
  };
  const access = new McpAccess(key, options);
  return { access, read: () => value, local, remote, close, listen, options };
}

it('issues independent addresses, persists only grant nonces and restores exactly the chosen interface', async () => {
  const a = runtime();
  await a.access.restore();
  expect(a.listen).not.toHaveBeenCalled();
  expect(a.access.snapshot()).toMatchObject({
    localIssued: false,
    interfaces: [lan.host, '100.78.1.2', '172.20.1.2', '10.4.5.6'],
  });
  expect(() => a.access.address('local', base)).toThrow('尚未启用');
  await a.access.change({ action: 'issue_local' });
  const local = a.access.address('local', base);
  expect(local).toMatch(/^http:\/\/127\.0\.0\.1:46187\/agent\/abm_[\w-]{43}\/mcp$/);
  await a.access.change(enable);
  const other = a.access.address('lan', base);
  expect(new URL(other).origin).toBe('http://192.168.8.5:46188');
  expect(a.local.authorize(new URL(local).pathname)).toBe(true);
  expect(a.remote.authorize(new URL(other).pathname)).toBe(true);
  expect(a.remote.authorize(new URL(local).pathname)).toBe(false);
  expect(a.local.authorize(new URL(other).pathname)).toBe(false);
  expect(JSON.stringify([a.access.snapshot(), a.read(), other, local])).not.toContain(key);
  expect(JSON.stringify([a.access.snapshot(), a.read()])).not.toContain('abm_');
  expect(a.listen).toHaveBeenCalledExactlyOnceWith(lan);
  await a.access.close();
  expect(a.close).toHaveBeenCalledOnce();
  const b = runtime(a.read());
  await b.access.restore();
  expect(b.access.address('lan', base)).toBe(other);
  expect(b.access.address('local', base)).toBe(local);
  await b.access.change({ action: 'disable_lan' });
  expect(b.remote.authorize(new URL(other).pathname)).toBe(false);
  expect(b.access.address('local', base)).toBe(local);
  await b.access.change(enable);
  expect(b.access.address('lan', base)).not.toBe(other);
  await b.access.change({ action: 'revoke_local' });
  expect(b.local.authorize(new URL(local).pathname)).toBe(false);
  expect(b.access.snapshot().lan?.active).toBe(true);
  await b.access.change({ action: 'issue_local' });
  expect(b.access.address('local', base)).not.toBe(local);
  const replaced = new McpAccess('replacement-installation-root-key', b.options);
  await replaced.restore();
  expect(replaced.address('local', base)).not.toBe(b.access.address('local', base));
  await b.access.close();
  await replaced.close();
});

it('fails closed for invalid, public, missing, occupied or downgraded network settings', async () => {
  const invalid = runtime({ version: 1, local: 'bad', lan: {} });
  await invalid.access.restore();
  expect(invalid.access.snapshot().notice).toContain('停用');
  expect(invalid.listen).not.toHaveBeenCalled();
  for (const patch of [
    { host: '0.0.0.0' },
    { host: '127.0.0.1' },
    { host: '8.8.8.8' },
    { host: '10.0.1.1' },
    { host: '172.32.1.1' },
    { peer: '192.0.2.1' },
    { port: 1023 },
    { port: 65536 },
  ]) {
    await expect(
      Promise.resolve().then(() =>
        invalid.access.change({ action: 'enable_lan', lan: { ...lan, ...patch } }),
      ),
    ).rejects.toThrow();
  }
  expect(invalid.listen).not.toHaveBeenCalled();
  const busy = runtime(undefined, {
    listen: async () => {
      throw Object.assign(new Error('sensitive path'), { code: 'EADDRINUSE' });
    },
  });
  await expect(busy.access.change(enable)).rejects.toThrow('端口');
  expect(busy.read()).toBeUndefined();
  const secure = runtime(undefined, { transport: 'https' });
  await secure.access.change({ action: 'issue_local' });
  await secure.access.change(enable);
  expect(secure.access.address('lan', base)).toMatch(/^https:/);
  for (const conditions of [
    { transport: 'http' as const },
    { transport: 'incomplete' as const },
    { transport: 'https' as const, interfaces: () => ['10.1.2.3'] },
  ]) {
    const b = runtime(secure.read(), conditions);
    await b.access.restore();
    expect(b.access.snapshot().lan).toMatchObject({ active: false, issue: expect.any(String) });
    expect(b.access.address('local', base)).toBe(secure.access.address('local', base));
    expect(b.listen).not.toHaveBeenCalled();
    expect(() => b.access.address('lan', base)).toThrow();
  }
  await secure.access.close();
});

it('can save a failed revocation without bringing the old address back', async () => {
  for (const retry of ['manual', 'shutdown']) {
    const a = runtime();
    await a.access.change({ action: 'issue_local' });
    await a.access.change(enable);
    const original = a.access.address('lan', base);
    const local = a.access.address('local', base);
    const before = a.access.snapshot().revision;
    const save = a.options.save;
    a.options.save = () => {
      throw new Error('sensitive path');
    };
    await expect(a.access.change({ action: 'disable_lan' })).rejects.toThrow('重启');
    expect(a.remote.authorize(new URL(original).pathname)).toBe(false);
    expect(a.access.snapshot()).toMatchObject({ unsaved: true, lan: undefined });
    await expect(a.access.retrySave(before)).rejects.toThrow('已变化');
    const current = a.access.snapshot().revision;
    await expect(a.access.retrySave(current)).rejects.toThrow('重试');
    a.options.save = save;
    if (retry === 'manual') {
      await a.access.retrySave(current);
      expect(a.access.snapshot()).toMatchObject({ unsaved: false, notice: undefined });
    }
    await a.access.close();
    const restored = runtime(a.read());
    await restored.access.restore();
    expect(restored.listen).not.toHaveBeenCalled();
    expect(restored.access.address('local', base)).toBe(local);
    await restored.access.close();
  }
});

it('reports lost networks and refreshes the same address without opening a new port', async () => {
  const a = runtime();
  await a.access.change(enable);
  const current = a.access.address('lan', base);
  const revision = a.access.snapshot().revision;
  const notify = vi.fn();
  a.access.on('state', notify);
  a.options.interfaces = () => [];
  a.access.refresh();
  expect(a.access.snapshot().lan?.issue).toContain('网络不可用');
  expect(() => a.access.address('lan', base)).toThrow('网络不可用');
  a.options.interfaces = () => [lan.host];
  a.access.refresh();
  expect(a.access.snapshot().lan?.issue).toBeUndefined();
  expect(notify).toHaveBeenCalledTimes(2);
  expect(a.access.snapshot().revision).toBe(revision);
  expect(a.access.address('lan', base)).toBe(current);
  expect(a.listen).toHaveBeenCalledOnce();
  await a.access.close();
});

it('does not publish uncommitted settings, even on disk failures, cancellation and stale writes', async () => {
  const a = runtime();
  const initial = a.access.snapshot().revision;
  await a.access.change({ action: 'issue_local', expectedRevision: initial });
  await expect(a.access.change({ ...enable, expectedRevision: initial })).rejects.toThrow('已变化');
  expect(a.listen).not.toHaveBeenCalled();
  const local = a.access.address('local', base);
  a.options.save = () => {
    throw new Error('sensitive path');
  };
  await expect(a.access.change(enable)).rejects.toThrow('无法保存');
  expect(a.access.snapshot().lan).toBeUndefined();
  expect(a.close).toHaveBeenCalledOnce();
  await expect(a.access.change({ action: 'revoke_local' })).rejects.toThrow('重启');
  expect(a.local.authorize(new URL(local).pathname)).toBe(false);
  let ready!: (value: LanEndpoint) => void;
  const pending = new Promise<LanEndpoint>((resolve) => {
    ready = resolve;
  });
  const close = vi.fn(async () => {});
  const b = runtime(undefined, { listen: () => pending });
  const abort = new AbortController();
  const change = b.access.change(enable, abort.signal);
  await expect(b.access.change(enable)).rejects.toThrow('正在更新');
  abort.abort();
  const replace = vi.fn();
  ready({ replace, close });
  await expect(change).rejects.toThrow();
  expect(close).toHaveBeenCalledOnce();
  expect(replace).not.toHaveBeenCalled();
  expect(b.read()).toBeUndefined();
});
