import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import {
  bindControl,
  controlNotice,
  localCredential,
  publishConnection,
} from '../src/host/local-control';

const roots: string[] = [];
function directory() {
  const folder = mkdtempSync(join(tmpdir(), 'local-control-'));
  roots.push(folder);
  return folder;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('retains a working custom credential byte for byte and updates the connection file as a unit', () => {
  const data = directory();
  const file = join(data, 'control-token');
  const token = 'custom-test-credential-long-enough';
  writeFileSync(file, token + '\r\n');
  expect(localCredential(data)).toEqual({ token, replaced: false });
  expect(readFileSync(file, 'utf8')).toBe(token + '\r\n');
  publishConnection(data, 'http://127.0.0.1:44123', token);
  const url = 'http://127.0.0.1:51234';
  publishConnection(data, url, token);
  expect(JSON.parse(readFileSync(join(data, 'connection.json'), 'utf8'))).toEqual({ url, token });
  expect(readdirSync(data).sort()).toEqual(['connection.json', 'control-token']);
});

it('creates an independent credential when a prior one was explicitly removed', () => {
  const data = directory();
  const initial = localCredential(data);
  expect(initial.replaced).toBe(false);
  publishConnection(data, 'http://127.0.0.1:46187', initial.token);
  unlinkSync(join(data, 'control-token'));
  const next = localCredential(data);
  expect(next.replaced).toBe(true);
  expect(next.token).not.toBe(initial.token);
  expect(localCredential(data)).toEqual({ token: next.token, replaced: false });
});

it.each(['', 'broken', 'embedded\nlinebreaks-invalid-in-headers'])(
  'preserves the damaged file and rotates once',
  (broken) => {
    const data = directory();
    writeFileSync(join(data, 'control-token'), broken);
    const credential = localCredential(data);
    expect(credential.replaced).toBe(true);
    expect(credential.token).toMatch(/^[a-f0-9]{64}$/);
    const backup = readdirSync(data).find((name) => name.startsWith('control-token.invalid-'))!;
    expect(readFileSync(join(data, backup), 'utf8')).toBe(broken);
    expect(localCredential(data)).toEqual({ token: credential.token, replaced: false });
    expect(readdirSync(data)).toHaveLength(2);
  },
);

it('falls back only for an unavailable implicit port and reports configuration changes', async () => {
  const error = Object.assign(new Error('in use'), { code: 'EADDRINUSE' });
  const bind = vi.fn(async (port: number) => {
    if (port !== 0) throw error;
    return 'bound';
  });
  await expect(bindControl(undefined, bind)).resolves.toEqual({ local: 'bound', fallback: true });
  expect(bind.mock.calls).toEqual([[46187], [0]]);
  bind.mockClear();
  await expect(bindControl('10123', bind)).rejects.toThrow('10123');
  expect(bind.mock.calls).toEqual([[10123]]);
  await expect(bindControl('0', bind)).resolves.toEqual({ local: 'bound', fallback: false });
  const other = vi.fn(async () => {
    throw new Error('unrelated failure');
  });
  await expect(bindControl(undefined, other)).rejects.toThrow('unrelated failure');
  expect(other).toHaveBeenCalledOnce();
  expect(controlNotice(false, false)).toBeUndefined();
  expect(controlNotice(true, true)).toContain('新凭据');
  expect(controlNotice(true, true)).toContain('空闲端口');
});
