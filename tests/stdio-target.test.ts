import { expect, it } from 'vitest';
import { stdioTarget } from '../src/transports/stdio-target';
import { directMcpPath } from '../src/shared/mcp-configuration';

const legacy = { EMBODIED_URL: 'http://127.0.0.1:46187', EMBODIED_TOKEN: 'local-test-bearer' };
it('uses local bearer headers only for the legacy local stdio target', () => {
  const local = stdioTarget(legacy);
  expect(local.url.href).toBe(legacy.EMBODIED_URL + '/mcp');
  expect(new Headers(local.requestInit.headers).get('Authorization')).toBe(
    'Bearer ' + legacy.EMBODIED_TOKEN,
  );
  const path = directMcpPath('x'.repeat(43));
  for (const base of [legacy.EMBODIED_URL, 'https://10.30.1.2:46188', 'http://100.90.0.11:46188']) {
    const direct = stdioTarget({ ...legacy, EMBODIED_MCP_URL: base + path });
    expect(direct.url.href).toBe(base + path);
    expect(direct.requestInit).toEqual({ redirect: 'error' });
  }
  for (const value of [
    '',
    'invalid',
    'https://example.test' + path,
    legacy.EMBODIED_URL + path + '?a',
    'file:' + path,
    'http://user@127.0.0.1' + path,
    legacy.EMBODIED_URL + '/mcp',
  ]) {
    expect(() => stdioTarget({ ...legacy, EMBODIED_MCP_URL: value })).toThrow();
  }
  expect(() => stdioTarget({ ...legacy, EMBODIED_URL: 'https://192.168.0.1' })).toThrow();
});
