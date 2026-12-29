import { describe, it, expect } from 'vitest';
import { checkAnelfAccess } from '../src/integrations/anelf/access';
import { connectionSchema } from '../src/integrations/anelf/schema';
import { PROTOCOL } from '../src/protocol/schema';

const config = connectionSchema.parse({
  baseUrl: 'https://test.invalid/proxy',
  userId: 'pet',
  sessionId: 'chat',
  skillName: 'custom',
  token: 'fixture-api-secret',
});
const server = {
  name: 'My.Pet',
  configured: true,
  enabled: true,
  connected: true,
  activation: 'active',
};
const skill = {
  ok: true,
  name: config.skillName,
  content: 'private skill body',
  state: 'active',
  mcp_servers: [server.name],
  mcp_status: [server],
};
const names = ['My_Pet__pet_capabilities', 'pet_execute', 'pet_state', 'My_Pet__pet_cancel'];
const model = { revision: 'local', status: 'ready' as const };

function fixture(
  options: {
    skill?: object;
    tools?: readonly string[];
    remote?: object;
    status?: string;
    http?: number;
    mismatch?: boolean;
  } = {},
) {
  const calls: string[] = [];
  const payloads: Record<string, unknown>[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe('https://test.invalid');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + config.token);
    calls.push(url.pathname + url.search);
    if (options.http) return new Response('secret error', { status: options.http });
    if (init?.method === 'GET') {
      const group = url.searchParams.get('group');
      const tools = group === 'skills' ? ['get_skill'] : (options.tools ?? names);
      return Response.json({ status: 'ok', tools: tools.map((name) => ({ function: { name } })) });
    }
    const payload = JSON.parse(String(init?.body));
    payloads.push(payload);
    const reading = url.pathname.endsWith('/get_skill');
    return Response.json({
      request_id: options.mismatch ? 'other' : payload.request_id,
      status: reading ? (options.status ?? 'ok') : 'ok',
      result: reading
        ? (options.skill ?? skill)
        : (options.remote ?? { protocol: PROTOCOL, model }),
      notice: 'private approval notice',
    });
  };
  return {
    calls,
    payloads,
    run: (signal = new AbortController().signal) =>
      checkAnelfAccess(config, fetcher, () => model, signal),
  };
}

describe('explicit Anelf access diagnostics', () => {
  it('checks the selected skill, linked group and current instance using only the discovered read tools', async () => {
    const f = fixture();
    const report = await f.run();
    expect(report).toMatchObject({
      status: 'ready',
      skillName: 'custom',
      activation: 'active',
      server: 'My.Pet',
      tools: {
        pet_capabilities: 'My_Pet__pet_capabilities',
        pet_execute: 'pet_execute',
        pet_cancel: 'My_Pet__pet_cancel',
      },
    });
    expect(f.calls).toEqual([
      '/proxy/api/sdk/tools?group=skills',
      '/proxy/api/sdk/tools/get_skill',
      '/proxy/api/sdk/tools?group=mcp%3AMy.Pet',
      '/proxy/api/sdk/tools/My_Pet__pet_capabilities',
    ]);
    const target = { user_id: 'pet', session_id: 'chat', request_id: expect.any(String) };
    expect(f.payloads).toEqual([
      { ...target, arguments: { name: 'custom' } },
      { ...target, arguments: {} },
    ]);
    expect(f.payloads[0]?.request_id).not.toBe(f.payloads[1]?.request_id);
    expect(JSON.stringify([report, f.payloads])).not.toMatch(/secret|private/i);
  });

  it.each([
    [{ http: 401 }, 'denied'],
    [{ http: 403 }, 'denied'],
    [{ http: 404 }, 'unsupported'],
    [{ http: 503 }, 'unconfirmed'],
    [{ status: 'duplicate' }, 'unconfirmed'],
    [{ mismatch: true }, 'unconfirmed'],
    [{ status: 'error', skill: { error: 'private', cause: 'not_found' } }, 'missing'],
    [{ status: 'error', skill: { error: 'private', cause: 'internal' } }, 'unconfirmed'],
    [{ skill: { ...skill, name: 'other' } }, 'unconfirmed'],
    [{ skill: { ...skill, state: 'archived' } }, 'archived'],
    [{ skill: { ...skill, mcp_servers: [] } }, 'unbound'],
    [{ skill: { ...skill, mcp_status: [{ name: server.name, configured: null }] } }, 'unconfirmed'],
    [{ skill: { ...skill, mcp_status: [{ ...server, configured: false }] } }, 'unconfigured'],
    [{ skill: { ...skill, mcp_status: [{ ...server, enabled: false }] } }, 'disabled'],
    [{ skill: { ...skill, mcp_status: [{ ...server, connected: false }] } }, 'disconnected'],
    [{ tools: ['pet_capabilities'] }, 'tools_missing'],
    [{ tools: [...names.slice(1), 'other__pet_capabilities'] }, 'tools_missing'],
    [{ tools: [...names, 'pet_capabilities'] }, 'tools_missing'],
    [
      {
        skill: {
          ...skill,
          mcp_servers: [server.name, 'Other'],
          mcp_status: [server, { ...server, name: 'Other' }],
        },
        tools: ['pet_execute', 'pet_state', 'pet_cancel', 'pet_capabilities'],
      },
      'ambiguous',
    ],
  ] as const)('stops without trying a pet tool when the result is %s', async (options, status) => {
    const f = fixture(options);
    const report = await f.run();
    expect(report.status).toBe(status);
    expect(JSON.stringify(report)).not.toMatch(/secret|private/i);
    expect(f.payloads).toHaveLength('http' in options ? 0 : 1);
  });

  it('distinguishes model changes, sleeping groups and unknown capability results', async () => {
    const remote = { protocol: PROTOCOL, model: { ...model, revision: 'different' } };
    expect((await fixture({ remote }).run()).status).toBe('wrong_instance');
    expect((await fixture({ remote: { error: 'private' } }).run()).status).toBe('unconfirmed');
    for (const activation of ['sleeping', 'on_demand', 'deactivated']) {
      const state = { ...skill, mcp_status: [{ ...server, activation }] };
      expect(await fixture({ skill: state }).run()).toMatchObject({
        activation,
        status: 'inactive',
      });
    }
    const f = fixture();
    await expect(f.run(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
    expect(f.calls).toHaveLength(0);
  });
});
