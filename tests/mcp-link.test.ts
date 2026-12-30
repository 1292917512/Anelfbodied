import { createServer } from 'node:http';
import { it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Controller } from '../src/runtime/controller';
import { Journal } from '../src/runtime/journal';
import { startServer, lanMcpApp } from '../src/transports/http';
import { McpLink } from '../src/transports/mcp-link';

const token = 'local-bearer-authentication-test-only';
const direct = '/agent/abm_' + 'x'.repeat(43) + '/mcp';
const other = '/agent/abm_' + 'y'.repeat(43) + '/mcp';
const bearer = { Authorization: 'Bearer ' + token };
function sdk(url: string, headers?: Record<string, string>) {
  const client = new Client({ name: 'address-only', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } });
  return { client, transport };
}

it('reclaims abandoned sessions at the limit and keeps live SDK work connected', async () => {
  const sizes: number[] = [];
  const link = new McpLink((count) => sizes.push(count));
  const controller = new Controller(
    { execute: async () => ({ outcome: 'completed' }) },
    new Journal(),
  );
  const local = await startServer(controller, token, 0, [], link);
  const url = local.url + direct;
  const { client, transport } = sdk(url);
  link.replace(direct);
  try {
    await client.connect(transport);
    await client.listTools();
    for (let i = 0; i < 20; i++) {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: i,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'abandoned', version: '1' },
          },
        }),
      });
      expect(response.ok).toBe(true);
      await response.text();
    }
    expect(Math.max(...sizes)).toBe(16);
    expect((await client.listTools()).tools).toHaveLength(4);
    await transport.terminateSession();
    link.replace();
    expect(sizes.at(-1)).toBe(0);
  } finally {
    await client.close();
    await local.close();
    await controller.close();
  }
});

it('authenticates an exact local link before parsing, isolates sessions and revokes in-flight work', async () => {
  const link = new McpLink();
  const controller = new Controller(
    {
      execute: (_, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), { once: true });
        }),
    },
    new Journal(),
  );
  const local = await startServer(controller, token, 0, [], link);
  const directUrl = local.url + direct;
  const { client, transport } = sdk(directUrl);
  const legacy = sdk(local.url + '/mcp', bearer);
  try {
    expect((await fetch(directUrl)).status).toBe(401);
    link.replace(direct);
    expect((await fetch(directUrl, { headers: { Origin: 'null' } })).status).toBe(403);
    expect((await fetch(directUrl, { headers: { Origin: '' } })).status).toBe(403);
    for (const url of [
      directUrl + '?query',
      directUrl + '/',
      directUrl + '/v1/commands',
      local.url + other,
      local.url + '/mcp',
      local.url + '/v1/capabilities',
    ]) {
      const response = await fetch(url);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('abm_');
    }
    expect(
      (
        await fetch(local.url + other, {
          method: 'POST',
          headers: { ...bearer, 'Content-Type': 'application/json' },
          body: '{',
        })
      ).status,
    ).toBe(401);
    await client.connect(transport);
    await legacy.client.connect(legacy.transport);
    expect(
      (await client.callTool({ name: 'pet_capabilities', arguments: { compact: true } }))
        .structuredContent,
    ).toMatchObject({ protocol: 'desktop-pet/1' });
    const session = transport.sessionId!;
    expect(session).toBeTruthy();
    const cross = await fetch(local.url + '/mcp', {
      headers: { ...bearer, 'mcp-session-id': session },
    });
    expect(cross.status).toBe(404);
    const pending = client
      .callTool(
        {
          name: 'pet_execute',
          arguments: {
            id: 'revoked',
            commands: [{ action: 'ask', question: 'What?', durationMs: 30000 }],
          },
        },
        undefined,
        { timeout: 3000 },
      )
      .catch(() => undefined);
    await expect.poll(() => controller.get('external', 'revoked')?.status).toBe('running');
    link.replace();
    await expect.poll(() => controller.get('external', 'revoked')?.status).toBe('cancelled');
    await pending;
    expect((await fetch(directUrl, { headers: { 'mcp-session-id': session } })).status).toBe(401);
    link.replace(other);
    expect(
      (await fetch(local.url + other, { headers: { 'mcp-session-id': session } })).status,
    ).toBe(404);
    expect((await legacy.client.listTools()).tools).toHaveLength(4);
    expect((await fetch(local.url + '/v1/capabilities', { headers: bearer })).ok).toBe(true);
  } finally {
    await Promise.all([client.close(), legacy.client.close()]);
    await controller.close();
    await local.close();
  }
});

it('finishes waiting HTTP calls when a client terminates only its own session', async () => {
  const link = new McpLink();
  const controller = new Controller(
    {
      execute: (_, signal) =>
        new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), { once: true });
        }),
    },
    new Journal(),
  );
  const local = await startServer(controller, token, 0, [], link);
  link.replace(direct);
  const url = local.url + direct;
  const a = sdk(url),
    b = sdk(url);
  try {
    await Promise.all([a.client.connect(a.transport), b.client.connect(b.transport)]);
    const pending = fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(2000),
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'mcp-session-id': a.transport.sessionId!,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: {
          name: 'pet_execute',
          arguments: {
            id: 'closing',
            commands: [{ action: 'ask', question: 'Wait?', durationMs: 30000 }],
          },
        },
      }),
    }).then(
      (r) => r.status,
      () => 'timed out or disconnected',
    );
    await expect.poll(() => controller.get('external', 'closing')?.status).toBe('running');
    await a.transport.terminateSession();
    await expect.poll(() => controller.get('external', 'closing')?.status).toBe('cancelled');
    expect(await pending).toBe(404);
    expect((await b.client.listTools()).tools).toHaveLength(4);
  } finally {
    await Promise.all([a.client.close(), b.client.close()]);
    await local.close();
    await controller.close();
  }
});

it('allows one private peer on the dedicated LAN route without exposing local HTTP endpoints', async () => {
  const link = new McpLink();
  const controller = new Controller(
    { execute: async () => ({ outcome: 'completed' }) },
    new Journal(),
  );
  const settings = { host: '192.168.2.3', port: 46188, peer: '192.168.2.4' };
  const { app, close } = lanMcpApp(controller, settings, link, []);
  // Exercise the real app on loopback only. Simulate the host and TCP peer at this boundary.
  const fixture = createServer((req, res) => {
    req.headers.host = String(req.headers['x-test-host'] ?? '192.168.2.3:46188');
    Object.defineProperty(req.socket, 'remoteAddress', {
      configurable: true,
      value: req.headers['x-test-peer'] ?? settings.peer,
    });
    app(req, res);
  });
  await new Promise<void>((resolve) => fixture.listen(0, '127.0.0.1', resolve));
  const address = fixture.address();
  if (!address || typeof address === 'string') throw new Error('fixture did not bind');
  const url = 'http://127.0.0.1:' + address.port;
  const { client, transport } = sdk(url + direct);
  try {
    link.replace(direct);
    for (const path of ['/mcp', '/v1/commands', '/v1/capabilities', '/v1/receipts', '/v1/cancel']) {
      expect((await fetch(url + path, { headers: bearer })).status).toBe(404);
    }
    const denied: Record<string, string>[] = [
      { 'x-test-host': 'localhost:46188' },
      { 'x-test-host': '192.168.2.3:46187' },
      { 'x-test-peer': '8.8.8.8' },
      { 'x-test-peer': '192.168.2.5' },
      { Origin: 'https://example.com' },
    ];
    for (const headers of denied) expect((await fetch(url + direct, { headers })).status).toBe(403);
    expect((await fetch(url + other, { headers: bearer })).status).toBe(401);
    await client.connect(transport);
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('pet_execute');
    expect(
      (
        await client.callTool({
          name: 'pet_execute',
          arguments: { id: 'second-pc', commands: [{ action: 'say', text: 'Hi' }] },
        })
      ).structuredContent,
    ).toMatchObject({ status: 'completed' });
    await transport.terminateSession();
  } finally {
    await client.close();
    await close();
    await controller.close();
    await new Promise<void>((resolve) => {
      fixture.close(() => resolve());
      fixture.closeAllConnections();
    });
  }
});
