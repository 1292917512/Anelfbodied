import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Controller } from '../src/runtime/controller';
import { Journal } from '../src/runtime/journal';
import { startServer, type LocalServer } from '../src/transports/http';
import { PROTOCOL } from '../src/protocol/schema';

const token = 'test-token-with-at-least-24-characters';
let local: LocalServer | undefined;
let controller: Controller;
afterEach(async () => {
  await controller?.close();
  await local?.close();
  local = undefined;
});
describe('HTTP and real MCP transport', () => {
  it('keeps the first control listener available when another instance cannot bind its port', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'pet-port-')), 'journal.json');
    controller = new Controller(
      { execute: async () => ({ outcome: 'completed' }) },
      new Journal(file),
    );
    local = await startServer(controller, token);
    await expect(
      startServer(controller, token, Number(new URL(local.url).port)),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const response = await fetch(local.url + '/v1/capabilities', {
      headers: { Authorization: 'Bearer ' + token },
    });
    expect(response.ok).toBe(true);
    await response.json();
  });

  it('accepts a single-call MCP batch, reuses its deadline across restarts and leaves HTTP strict', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'pet-deadline-')), 'journal.json');
    const input = {
      id: 'client-103',
      commands: [{ action: 'say', text: '已整理好', emotion: 'happy' }],
    };
    let count = 0;
    let now = Date.now();
    for (const run of [0, 1]) {
      controller = new Controller(
        {
          execute: async () => {
            count++;
            return { outcome: 'completed' };
          },
        },
        new Journal(file, () => now),
        () => now,
      );
      local = await startServer(controller, token);
      const client = new Client({ name: 'short-batch', version: '1' });
      const headers = { Authorization: 'Bearer ' + token };
      await client.connect(
        new StreamableHTTPClientTransport(new URL('/mcp', local.url), { requestInit: { headers } }),
      );
      try {
        const schema = (await client.listTools()).tools.find(
          (tool) => tool.name === 'pet_execute',
        )!.inputSchema;
        expect(schema.required).toEqual(['id', 'commands']);
        const call = (args: Record<string, unknown>) =>
          client.callTool({ name: 'pet_execute', arguments: args });
        expect((await call(input)).structuredContent).toMatchObject({
          id: input.id,
          session: input.id,
          status: 'completed',
        });
        expect(count).toBe(1);
        expect((await call({ ...input, session: 'different' })).isError).toBe(true);
        expect((await call({ commands: input.commands })).isError).toBe(true);
        expect(
          (
            await fetch(local.url + '/v1/commands', {
              method: 'POST',
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(input),
            })
          ).status,
        ).toBe(422);
        expect(controller.commandDeadline('external', input.id)).toBe(now + 300000 - run * 360000);
      } finally {
        await client.close();
        await controller.close();
        await local.close();
        local = undefined;
      }
      now += 360000;
    }
  });

  it('pages large libraries without losing the full index or exposing unrelated actions', async () => {
    controller = new Controller({ execute: async () => ({ outcome: 'completed' }) }, new Journal());
    const actions = Array.from({ length: 101 }, (_, i) => ({
      name: 'm-' + i,
      durationMs: 2000,
      kind: i === 100 ? 'sound' : 'motion',
      hasAudio: i % 2 === 0,
      description: i < 10 ? 'Wave' : 'Idle',
    }));
    controller.models.activate({
      name: 'demo',
      skinId: 'library',
      type: 'live2d',
      actions,
      bindings: { touch: 'm-4', extra: 'm-47' },
      behaviors: [{ id: 'touch', name: 'touch', description: '' }],
    });
    const revision = controller.models.snapshot()!.revision;
    controller.models.status({ revision, status: 'ready' });
    local = await startServer(controller, token);
    const client = new Client({ name: 'library', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', local.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    try {
      const read = (args?: Record<string, unknown>) =>
        client.callTool({ name: 'pet_capabilities', arguments: args }) as Promise<{
          isError?: boolean;
          structuredContent?: Record<string, unknown>;
        }>;
      const compact = (await read({ compact: true })).structuredContent!;
      const full = (await read()).structuredContent!;
      expect((full.model as { actions: unknown[] }).actions).toEqual(actions);
      expect(full.actions).toHaveLength(5);
      expect(compact.actions).toBeUndefined();
      expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(full).length / 4);
      expect(compact.model).toMatchObject({
        revision,
        total: 101,
        nextOffset: 12,
        counts: { audio: 51, motion: 100, sound: 1 },
      });
      expect((compact.model as { bindings: unknown }).bindings).toEqual({ touch: 'm-4' });
      const filter = { kind: 'audio', query: ' wave ', limit: 3 };
      expect((await read(filter)).structuredContent?.model).toMatchObject({
        total: 5,
        actions: [{ index: 0 }, { index: 2 }, { index: 4 }],
        nextOffset: 3,
      });
      const last = (await read({ ...filter, offset: 3 })).structuredContent!.model;
      expect(last).toMatchObject({ total: 5, actions: [{ index: 6 }, { index: 8 }] });
      expect(last).not.toHaveProperty('nextOffset');
      expect((await read({ kind: 'audio', offset: 50 })).structuredContent?.model).toMatchObject({
        actions: [{ name: 'm-100', kind: 'sound' }],
      });
      expect(
        (await read({ kind: 'motion', query: 'absent' })).structuredContent?.model,
      ).toMatchObject({ total: 0, actions: [] });
      expect((await read({ limit: 41 })).isError).toBe(true);
    } finally {
      await client.close();
    }
  });
  it('issues usable MCP batch fields and returns real answers with idempotent retries', async () => {
    let count = 0;
    controller = new Controller(
      {
        execute: async () => {
          count++;
          return { outcome: 'completed', answer: '继续' };
        },
      },
      new Journal(),
    );
    local = await startServer(controller, token);
    const client = new Client({ name: 'template-test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', local.url), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    try {
      const read = async () =>
        (await client.callTool({ name: 'pet_capabilities', arguments: {} })).structuredContent as {
          serverTimeMs: number;
          batchTemplate: { id: string; expiresAt: number };
        };
      const { batchTemplate, serverTimeMs } = await read();
      expect(batchTemplate.expiresAt - serverTimeMs).toBe(300000);
      expect((await read()).batchTemplate.id).not.toBe(batchTemplate.id);
      const command = { ...batchTemplate, commands: [{ action: 'ask', question: '继续吗？' }] };
      for (let i = 0; i < 2; i++) {
        const receipt = await client.callTool({ name: 'pet_execute', arguments: command });
        expect(receipt.structuredContent).toMatchObject({
          id: batchTemplate.id,
          status: 'completed',
          results: [{ outcome: 'completed', answer: '继续' }],
        });
      }
      expect(count).toBe(1);
      expect(controller.active).toBe(false);
    } finally {
      await client.close();
    }
  });

  it('shares command identity and receipts across both transports', async () => {
    let calls = 0;
    controller = new Controller(
      {
        execute: async () => {
          calls++;
          return { outcome: 'completed' };
        },
      },
      new Journal(),
    );
    local = await startServer(controller, token);
    const input = {
      protocol: PROTOCOL,
      id: 'shared',
      session: 'client',
      expiresAt: Date.now() + 30000,
      commands: [{ action: 'say', text: '你好', durationMs: 300 }],
    };
    const response = await fetch(`${local.url}/v1/commands`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    expect(response.status).toBe(202);
    const client = new Client({ name: 'integration-test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${local.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((tool) => tool.name)).toContain('pet_cancel');
      const result = await client.callTool({ name: 'pet_execute', arguments: input });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({ status: 'completed' });
      expect(calls).toBe(1);
    } finally {
      await client.close();
    }
  });
  it('enforces authentication, rejects browser origins and malformed commands', async () => {
    controller = new Controller({ execute: async () => ({ outcome: 'completed' }) }, new Journal());
    local = await startServer(controller, token);
    expect((await fetch(`${local.url}/v1/capabilities`)).status).toBe(401);
    expect(
      (
        await fetch(`${local.url}/v1/capabilities`, {
          headers: { Authorization: `Bearer ${token}`, Origin: 'https://other.example' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${local.url}/v1/commands`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: '{}',
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await fetch(`${local.url}/v1/commands`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: '{',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${local.url}/v1/commands`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: 'a'.repeat(70000) }),
        })
      ).status,
    ).toBe(413);
  });
  it('cancels a running MCP action through HTTP and returns the terminal receipt', async () => {
    controller = new Controller(
      {
        execute: (_action, signal) =>
          new Promise((resolve) =>
            signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), {
              once: true,
            }),
          ),
      },
      new Journal(),
    );
    local = await startServer(controller, token);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${local.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const pending = client.callTool({
        name: 'pet_execute',
        arguments: {
          protocol: PROTOCOL,
          id: 'cancel',
          session: 'client',
          expiresAt: Date.now() + 30000,
          commands: [{ action: 'ask', question: 'Hello?', durationMs: 30000 }],
        },
      });
      for (let count = 0; count < 100 && !controller.get('external', 'cancel'); count++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      const response = await fetch(`${local.url}/v1/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'cancel' }),
      });
      expect(response.status).toBe(200);
      expect((await pending).structuredContent).toMatchObject({ status: 'cancelled' });
    } finally {
      await client.close();
    }
  });
  it('separates the MCP wait budget from command identity, lifetime and state-read cancellation', async () => {
    let executions = 0;
    let answer!: () => void;
    controller = new Controller(
      {
        execute: (_action, signal) =>
          new Promise((resolve) => {
            executions++;
            answer = () => resolve({ outcome: 'completed', answer: '继续' });
            signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), {
              once: true,
            });
          }),
      },
      new Journal(),
    );
    local = await startServer(controller, token);
    const client = new Client({ name: 'short-client-timeout', version: '1' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(local.url + '/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }),
    );
    const id = 'question-bounded-wait';
    const ask = (waitMs: number) =>
      client.callTool({
        name: 'pet_execute',
        arguments: {
          id,
          waitMs,
          commands: [{ action: 'ask', question: '继续吗？' }],
        },
      });
    try {
      expect((await ask(0)).structuredContent).toMatchObject({ id, status: 'running' });
      expect((await ask(25)).structuredContent).toMatchObject({ id, status: 'running' });
      const read = (waitMs: number, signal?: AbortSignal) =>
        client.callTool(
          {
            name: 'pet_state',
            arguments: { id, waitMs },
          },
          undefined,
          { signal },
        );
      expect((await read(10)).structuredContent).toMatchObject({
        receipts: [{ id, status: 'running' }],
      });
      const abort = new AbortController();
      const watch = read(10000, abort.signal).catch(() => 'stopped');
      await new Promise((resolve) => setTimeout(resolve, 35));
      abort.abort();
      expect(await watch).toBe('stopped');
      expect(controller.get('external', id)?.status).toBe('running');
      const final = read(5000);
      setTimeout(answer, 40);
      expect((await final).structuredContent).toMatchObject({
        receipts: [
          {
            id,
            status: 'completed',
            results: [{ outcome: 'completed', answer: '继续' }],
          },
        ],
      });
      expect((await ask(0)).structuredContent).toMatchObject({ status: 'completed' });
      expect(executions).toBe(1);
      expect(
        (await client.callTool({ name: 'pet_state', arguments: { id: 'absent', waitMs: 30000 } }))
          .structuredContent,
      ).toEqual({ receipts: [] });
      for (const args of [{ waitMs: 100 }, { id: '' }, { id, waitMs: -1 }, { id, waitMs: 30001 }]) {
        expect((await client.callTool({ name: 'pet_state', arguments: args })).isError).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it('filters recent receipts before limiting and omits answers from compact HTTP and MCP lists', async () => {
    const journal = new Journal();
    const now = Date.now();
    const save = (id: string, session = 'work', owner = 'external') =>
      journal.put({
        owner,
        hash: id,
        expiresAt: now + 30000,
        receipt: {
          protocol: PROTOCOL,
          id,
          session,
          updatedAt: now,
          status: 'completed',
          completed: 1,
          total: 1,
          results: [
            { outcome: 'completed', answer: 'private reply ' + id, detail: 'private details' },
          ],
          detail: 'private note',
        },
      });
    save('first');
    save('second');
    for (let i = 0; i < 103; i++) save('other-' + i, 'other');
    save('third');
    save('secret', 'work', 'channel');
    controller = new Controller({ execute: async () => ({ outcome: 'completed' }) }, journal);
    local = await startServer(controller, token);
    const headers = { Authorization: 'Bearer ' + token };
    const http = (query: string) => fetch(local!.url + '/v1/receipts' + query, { headers });
    const client = new Client({ name: 'receipt-list', version: '1.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', local.url), { requestInit: { headers } }),
    );
    const state = (args: Record<string, unknown>) =>
      client.callTool({ name: 'pet_state', arguments: args });
    try {
      const report = await state({ session: 'work', limit: 2, compact: true });
      expect(report.isError).not.toBe(true);
      expect(JSON.stringify(report)).not.toMatch(/private|secret|answer|detail/);
      expect(report.structuredContent).toMatchObject({
        receipts: [
          { id: 'third', results: [{ outcome: 'completed' }] },
          { id: 'second', results: [{ outcome: 'completed' }] },
        ],
      });
      expect(await (await http('?session=work&limit=2&compact=true')).json()).toEqual(
        report.structuredContent,
      );
      expect(await (await http('?limit=1&compact=false')).json()).toMatchObject({
        receipts: [{ id: 'third', results: [{ answer: 'private reply third' }] }],
      });
      expect((await state({ id: 'second' })).structuredContent).toMatchObject({
        receipts: [
          { id: 'second', detail: 'private note', results: [{ answer: 'private reply second' }] },
        ],
      });
      expect((await state({ session: 'missing' })).structuredContent).toEqual({ receipts: [] });
      expect((await (await http('')).json()).receipts).toHaveLength(100);
      for (const query of ['?limit=0', '?limit=101', '?limit=1&limit=2', '?compact=1', '?session='])
        expect((await http(query)).status).toBe(422);
      for (const args of [
        { id: 'third', limit: 1 },
        { compact: 'yes' },
        { session: 'other', waitMs: 50 },
        { limit: 101 },
        { limit: 1.5 },
        { id: 'third', session: 'work' },
      ])
        expect((await state(args)).isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it('injects MCP SDK abort into the shared controller and clears the running action', async () => {
    let cancelled = false;
    controller = new Controller(
      {
        execute: (_action, signal) =>
          new Promise((resolve) =>
            signal.addEventListener(
              'abort',
              () => {
                cancelled = true;
                resolve({ outcome: 'cancelled' });
              },
              { once: true },
            ),
          ),
      },
      new Journal(),
    );
    local = await startServer(controller, token);
    const client = new Client({ name: 'sdk-cancel', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(`${local.url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    try {
      const abort = new AbortController();
      const pending = client
        .callTool(
          {
            name: 'pet_execute',
            arguments: {
              protocol: PROTOCOL,
              id: 'sdk-abort',
              session: 'client',
              expiresAt: Date.now() + 30000,
              commands: [{ action: 'ask', question: 'Hello?', durationMs: 30000 }],
            },
          },
          undefined,
          { signal: abort.signal },
        )
        .catch((error) => error);
      await expect.poll(() => controller.get('external', 'sdk-abort')?.status).toBe('running');
      abort.abort();
      await pending;
      await expect.poll(() => cancelled).toBe(true);
      expect((await controller.wait('external', 'sdk-abort')).status).toBe('cancelled');
      await transport.terminateSession();
    } finally {
      await client.close();
    }
  });
});
