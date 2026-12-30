import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type ServerResponse } from 'node:http';
import { AnelfClient } from '../src/integrations/anelf/client';
import { Controller } from '../src/runtime/controller';
import type { ActionDriver } from '../src/runtime/ports';
import { Journal } from '../src/runtime/journal';
import { PROTOCOL } from '../src/protocol/schema';
import { channelGuide } from '../src/integrations/anelf/guide';
import { mcpConfiguration } from '../src/shared/mcp-configuration';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.reverse()) await close();
  cleanup.length = 0;
});

async function fixture(driver: ActionDriver) {
  const streams = new Set<ServerResponse>();
  const scoped = new Map<string, ServerResponse>();
  const histories = new Set<ServerResponse>();
  const requests: { path: string; data: Record<string, unknown> }[] = [];
  const state = {
    rejectAuth: false,
    dropPost: false,
    stopStatus: 'idle',
    subscriptions: 0,
    supportsMessageStreams: false,
    messageSubscriptions: [] as string[],
    pauseSubscription: false,
    historyReads: 0,
    afterIds: [] as (string | null)[],
    postStatus: 'accepted',
    streamStatus: 200,
    streamType: 'text/event-stream',
    holdHistory: false,
    historyStatus: 200,
    history: [] as { id: number; role: string; content: string }[],
  };
  const server = createServer(async (req, res) => {
    if (state.rejectAuth || req.headers.authorization !== 'Bearer fixture-token') {
      res.writeHead(401).end();
      return;
    }
    const url = new URL(req.url!, 'http://localhost');
    const path = url.pathname;
    if (path === '/api/chat/stream') {
      const messageId = url.searchParams.get('message_id');
      if (messageId) {
        state.messageSubscriptions.push(messageId);
        if (state.pauseSubscription) return;
        if (state.supportsMessageStreams) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'X-Anelf-Stream-Scope': 'message',
          });
          res.write(': subscribed\n\n');
          scoped.set(messageId, res);
          req.on('close', () => scoped.delete(messageId));
          return;
        }
        // Old services ignore the query and return an ordinary stream without confirmation.
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': connected\n\n');
        return;
      }
      state.subscriptions++;
      if (state.streamStatus !== 200 || state.streamType !== 'text/event-stream') {
        res.writeHead(state.streamStatus, { 'Content-Type': state.streamType }).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      return;
    }
    if (path === '/api/sessions/history') {
      state.historyReads++;
      const after = url.searchParams.get('after_id');
      state.afterIds.push(after);
      if (state.holdHistory) {
        histories.add(res);
        req.on('close', () => histories.delete(res));
        return;
      }
      res.statusCode = state.historyStatus;
      res.setHeader('Content-Type', 'application/json');
      const rows = state.history.filter((row) => !after || row.id > Number(after));
      const limit = Number(url.searchParams.get('limit'));
      res.end(JSON.stringify({ messages: after ? rows.slice(0, limit) : rows.slice(-limit) }));
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    requests.push({ path, data: JSON.parse(raw) as Record<string, unknown> });
    if (state.dropPost && path === '/api/chat') {
      res.destroy();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({ status: path.includes('control') ? state.stopStatus : state.postStatus }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No port');
  const controller = new Controller(driver, new Journal());
  const client = new AnelfClient(controller);
  cleanup.push(async () => {
    await client.disconnect();
    await controller.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const config = {
    baseUrl: `http://127.0.0.1:${address.port}`,
    token: 'fixture-token',
    userId: 'pet',
    sessionId: 'desk',
  };
  const frame = (data: object) => {
    const bytes = Buffer.from(`data: ${JSON.stringify(data)}\n\n`);
    for (const stream of streams) {
      stream.write(bytes.subarray(0, bytes.length - 5));
      stream.write(bytes.subarray(bytes.length - 5));
    }
  };
  return {
    client,
    controller,
    config,
    requests,
    state,
    frame,
    scoped,
    messageFrame: (data: object) => {
      const stream = scoped.get(state.messageSubscriptions.at(-1)!);
      if (!stream) throw new Error('No active message subscription');
      stream.write('data: ' + JSON.stringify(data) + '\n\n');
    },
    reconnect: () => {
      for (const stream of streams) stream.end();
    },
    pendingHistory: () => histories.size,
  };
}

describe('Anelf HTTP channel adapter', () => {
  it('rejects a direct MCP link pasted into the conversation before starting a turn', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    const count = f.requests.length;
    await expect(
      f.client.send('http://127.0.0.1:46187/agent/abm_' + 'd'.repeat(43) + '/mcp'),
    ).rejects.toThrow('MCP 专用地址');
    expect(f.requests).toHaveLength(count);
    expect(f.client.snapshot()).toMatchObject({ busy: false, messages: [] });
  });
  it('uses the last confirmed row to reconcile a gap, caps large gaps and never speaks history', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    f.state.supportsMessageStreams = true;
    const row = (id: number) => ({ id, role: 'assistant', content: '相同文本' });
    f.state.history.push(row(1), row(2));
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('对齐');
    f.state.history.push({ id: 3, role: 'user', content: '对齐' }, row(4));
    f.messageFrame({ type: 'resync', reconnect: false });
    f.messageFrame({ type: 'turn_end' });
    await expect
      .poll(() => f.client.snapshot().messages.map((line) => line.id))
      .toEqual(['history-1', 'history-2', 'history-3', 'history-4']);
    expect(f.state.afterIds).toEqual([null, '2']);
    f.state.history.push(...Array.from({ length: 130 }, (_, i) => row(i + 5)));
    f.frame({ type: 'resync', reconnect: true });
    await expect.poll(() => f.client.snapshot().messages.at(-1)?.id).toBe('history-134');
    expect(f.client.snapshot().messages).toHaveLength(100);
    expect(f.client.snapshot().messages[0]?.id).toBe('history-35');
    expect(f.state.afterIds).toEqual([null, '2', '4', null]);
    expect(f.controller.list()).toHaveLength(0);
  });

  it('scopes a reply to the subscribed message and stops the observed run without waiting for a delta', async () => {
    const spoken: string[] = [];
    const f = await fixture({
      execute: async (action) => {
        if (action.action === 'say') spoken.push(action.text);
        return { outcome: 'completed' };
      },
    });
    f.state.supportsMessageStreams = true;
    f.state.stopStatus = 'ok';
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    expect(f.state.messageSubscriptions).toHaveLength(0);
    await f.client.send('开始');
    const id = f.state.messageSubscriptions[0];
    expect(id).toBeTruthy();
    expect(f.requests[0]?.data).toMatchObject({ request_id: id, message_id: id });
    f.frame({ type: 'delta', turn_id: 'other', delta: '另一个会话请求' });
    f.frame({ type: 'reply', content: '另一个回复' });
    f.frame({ type: 'turn_end', turn_id: 'other' });
    f.messageFrame({ type: 'turn_started', turn_id: 'ours' });
    f.messageFrame({ type: 'turn_end', turn_id: 'wrong' });
    f.messageFrame({ type: 'reply', content: '自己的回复' });
    await expect.poll(() => spoken).toEqual(['自己的回复']);
    expect(f.client.snapshot()).toMatchObject({ busy: true, draft: '' });
    await f.client.stop();
    expect(f.requests.at(-1)?.data).toMatchObject({ action: 'stop', run_id: 'ours' });
    expect(f.requests.at(-1)?.data).not.toHaveProperty('message_id');
    f.messageFrame({ type: 'turn_end', reason: 'interrupted', turn_id: 'ours' });
    await expect.poll(() => f.client.snapshot().busy).toBe(false);
    await expect.poll(() => f.scoped.size).toBe(0);
    expect(spoken).toEqual(['自己的回复']);
  });

  it('targets a queued stop by message and treats pending as non-terminal', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    f.state.supportsMessageStreams = true;
    f.state.stopStatus = 'pending';
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('排队');
    await f.client.stop();
    expect(f.requests.at(-1)?.data).toMatchObject({
      action: 'stop',
      message_id: f.state.messageSubscriptions[0],
    });
    expect(f.requests.at(-1)?.data).not.toHaveProperty('run_id');
    expect(f.client.snapshot().busy).toBe(true);
    f.messageFrame({ type: 'turn_started', turn_id: 'late' });
    f.messageFrame({ type: 'reply', content: '迟到的回复' });
    f.messageFrame({ type: 'turn_end', turn_id: 'late', reason: 'interrupted', error: true });
    await expect.poll(() => f.client.snapshot().busy).toBe(false);
    expect(f.client.snapshot().turnError).toBeUndefined();
    expect(f.controller.list()).toHaveLength(0);
    f.state.supportsMessageStreams = false;
    await expect(f.client.send('意外降级')).rejects.toThrow('尚未发送');
    expect(f.requests).toHaveLength(2);
    expect(f.client.snapshot().busy).toBe(false);
  });

  it('does not post or stop another run if cancelled before the message stream is open', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    f.state.pauseSubscription = true;
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    const pending = f.client.send('尚未发出');
    await expect.poll(() => f.state.messageSubscriptions.length).toBe(1);
    await f.client.stop();
    expect(await pending).toBe(false);
    expect(f.requests).toHaveLength(0);
    expect(f.client.snapshot()).toMatchObject({ busy: false, messages: [] });
  });

  it('drops incomplete drafts on resync, reconciles history without playback and exposes failures', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    f.state.supportsMessageStreams = true;
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('检查');
    f.messageFrame({ type: 'delta', delta: '开头', turn_id: 'r1' });
    await expect.poll(() => f.client.snapshot().draft).toBe('开头');
    f.messageFrame({ type: 'resync', missing: ['delta'], reconnect: false });
    f.messageFrame({ type: 'delta', delta: '结尾', turn_id: 'r1' });
    await expect.poll(() => f.client.snapshot().draft).toBe('');
    f.state.history.push({ id: 2, role: 'assistant', content: '仅历史' });
    f.messageFrame({ type: 'turn_end', turn_id: 'r1', reason: 'failed', error: false });
    await expect.poll(() => f.state.historyReads).toBe(2);
    await expect
      .poll(() => f.client.snapshot().messages.some((m) => m.text === '仅历史'))
      .toBe(true);
    expect(f.client.snapshot().turnError).toContain('失败');
    expect(f.controller.list()).toHaveLength(0);
    await f.client.send('下一轮');
    expect(f.client.snapshot()).toMatchObject({ busy: true, detail: '' });
    expect(f.client.snapshot().turnError).toBeUndefined();
    f.scoped.get(f.state.messageSubscriptions.at(-1)!)!.end();
    await expect.poll(() => f.client.snapshot().busy).toBe(false);
    expect(f.client.snapshot().turnError).toContain('未确认');
    await f.client.stop();
    expect(f.requests.filter((item) => item.path.endsWith('/control'))).toHaveLength(0);
  });

  it('uses legacy streams without repeated probes and releases busy on an explicit rejection', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    f.state.postStatus = 'error';
    await expect(f.client.send('未受理')).rejects.toThrow('未受理');
    expect(f.client.snapshot().busy).toBe(false);
    f.state.postStatus = 'accepted';
    await f.client.send('继续');
    expect(f.state.messageSubscriptions).toHaveLength(1);
    f.frame({ type: 'turn_started', turn_id: 'current' });
    f.frame({ type: 'delta', delta: '错误的进度', turn_id: 'old' });
    f.frame({ type: 'turn_end', turn_id: 'old' });
    f.frame({ type: 'delta', delta: '正确的进度', turn_id: 'current' });
    await expect.poll(() => f.client.snapshot().draft).toBe('正确的进度');
    expect(f.client.snapshot().busy).toBe(true);
  });

  it.each([undefined, '', '   '])(
    'uses the default skill for %j without automatically sending setup',
    async (skillName) => {
      const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
      const local = { url: 'http://127.0.0.1:57321', token: 'desktop-control-secret' };
      await f.client.connect({ ...f.config, skillName });
      await expect.poll(() => f.client.snapshot().status).toBe('online');
      expect(f.requests).toHaveLength(0);
      await f.client.sendGuide(local);
      expect(f.requests[0]?.data).not.toHaveProperty('skills');
      expect(f.requests[0]?.data.message).toBe(channelGuide('anelfbodied-control', local));
      expect(String(f.requests[0]?.data.message)).toContain(
        JSON.stringify(mcpConfiguration(local), null, 2),
      );
      expect(String(f.requests[0]?.data.message)).toContain('set_skill_mcp_servers');
      expect(String(f.requests[0]?.data.message)).not.toContain('fixture-token');
      expect(JSON.stringify(f.client.snapshot())).not.toContain(local.token);
      expect(String(f.requests[0]?.data.message)).toContain('JSON 字符串');
      f.state.history.push({ id: 1, role: 'user', content: String(f.requests[0]?.data.message) });
      await expect(f.client.sendGuide(local)).rejects.toThrow('请等待');
      f.frame({ type: 'turn_end' });
      await expect.poll(() => f.client.snapshot().busy).toBe(false);
      f.reconnect();
      await expect.poll(() => f.state.subscriptions).toBe(2);
      await expect.poll(() => f.client.snapshot().status).toBe('online');
      expect(f.requests).toHaveLength(1);
      expect(f.client.snapshot().messages).toHaveLength(1);
      expect(JSON.stringify(f.client.snapshot())).not.toContain(local.token);
      await f.client.send('你好');
      expect(f.requests.at(-1)?.data).toMatchObject({
        message: '你好',
        skills: ['anelfbodied-control'],
      });
      expect(channelGuide('custom-skill', local)).toContain('自定义技能名称');
      expect(channelGuide('custom-skill', local)).not.toContain('raw.githubusercontent.com');
      expect(channelGuide(skillName, local)).toBe(channelGuide('anelfbodied-control', local));
    },
  );

  it.each([
    [404, 'application/json', '未找到频道接口'],
    [200, 'text/html', '未返回频道事件流'],
    [503, 'application/json', 'HTTP 503'],
  ])(
    'fails an initial invalid channel response (%s, %s) until an explicit retry',
    async (status, type, detail) => {
      const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
      f.state.streamStatus = status;
      f.state.streamType = type;
      await f.client.connect(f.config);
      await expect.poll(() => f.client.snapshot().status).toBe('error');
      expect(f.client.snapshot().detail).toContain(detail);
      await new Promise((resolve) => setTimeout(resolve, 850));
      expect(f.state.subscriptions).toBe(1);
      f.state.streamStatus = 200;
      f.state.streamType = 'text/event-stream';
      await f.client.connect(f.config);
      await expect.poll(() => f.client.snapshot().status).toBe('online');
    },
  );

  it('never reports online when the stream ends during history synchronization', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    f.state.holdHistory = true;
    const states: string[] = [];
    f.client.on('state', () => states.push(f.client.snapshot().status));
    await f.client.connect(f.config);
    await expect.poll(() => f.pendingHistory()).toBe(1);
    expect(f.client.snapshot().status).toBe('syncing');
    f.reconnect();
    await expect.poll(() => f.client.snapshot().status).toBe('error');
    await expect.poll(() => f.pendingHistory()).toBe(0);
    expect(states).not.toContain('online');
    expect(states).not.toContain('reconnecting');
    f.state.holdHistory = false;
    f.state.historyStatus = 503;
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    expect(f.client.snapshot().detail).toContain('历史暂时不可用');
  });

  it('times out an initial silent service without starting a reconnect loop', async () => {
    vi.useFakeTimers();
    const controller = new Controller(
      { execute: async () => ({ outcome: 'completed' }) },
      new Journal(),
    );
    let calls = 0;
    const client = new AnelfClient(controller, async (_url, init) => {
      calls++;
      return new Promise<Response>((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true });
      });
    });
    try {
      await client.connect({ baseUrl: 'http://127.0.0.1:8091' });
      expect(client.snapshot().status).toBe('connecting');
      await vi.advanceTimersByTimeAsync(15000);
      expect(client.snapshot().status).toBe('error');
      expect(client.snapshot().detail).toContain('连接超时');
      await vi.advanceTimersByTimeAsync(60000);
      expect(calls).toBe(1);
    } finally {
      await client.disconnect();
      await controller.close();
      vi.useRealTimers();
    }
  });

  it('keeps skills separate from speech and never executes reply JSON or posts receipt events', async () => {
    const spoken: string[] = [];
    const f = await fixture({
      execute: async (action) => {
        if (action.action === 'say') spoken.push(action.text);
        else throw new Error(`Unexpected channel action: ${action.action}`);
        return { outcome: 'completed' };
      },
    });
    f.state.history = [{ id: 1, role: 'assistant', content: '历史不会执行' }];
    await f.client.connect({ ...f.config, skillName: 'anelfbodied-control' });
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    expect(spoken).toEqual([]);
    const message = '请解释 {"action":"ask"}，保留原文。';
    await f.client.send(message);
    expect(f.requests[0]?.data.message).toBe(message);
    expect(f.requests[0]?.data.skills).toEqual(['anelfbodied-control']);
    const command = {
      protocol: PROTOCOL,
      id: 'question',
      session: f.client.snapshot().session,
      expiresAt: Date.now() + 30000,
      commands: [{ action: 'ask', question: '继续吗？', options: ['继续'], durationMs: 1000 }],
    };
    f.frame({ type: 'tool_call', name: 'pet_execute', arguments: command });
    f.frame({ type: 'reply', content: JSON.stringify(command), session_id: 'desk' });
    await expect.poll(() => spoken).toEqual([JSON.stringify(command)]);
    expect(f.controller.list()[0]?.total).toBe(1);
    f.frame({ type: 'reply', content: JSON.stringify(command) });
    f.frame({ type: 'turn_end' });
    f.state.history.push({ id: 2, role: 'assistant', content: JSON.stringify(command) });
    f.reconnect();
    await expect.poll(() => f.state.subscriptions).toBe(2);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    expect(spoken).toEqual([JSON.stringify(command)]);
    f.controller.submit('external', {
      ...command,
      id: 'mcp-action',
      commands: [{ action: 'say', text: 'MCP' }],
    });
    await f.controller.wait('external', 'mcp-action');
    expect(f.requests.filter((request) => request.path === '/api/chat')).toHaveLength(1);
    expect(
      f.client.snapshot().messages.filter((line) => line.text === JSON.stringify(command)),
    ).toHaveLength(1);
    await f.client.send('重连后继续');
    expect(f.requests.at(-1)?.data.skills).toEqual(['anelfbodied-control']);
    await f.client.stop();
    expect(f.requests.at(-1)?.data).not.toHaveProperty('skills');
    await f.client.connect({ ...f.config, skillName: 'another-skill' });
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('切换技能');
    expect(f.requests.at(-1)?.data.skills).toEqual(['another-skill']);
    await f.client.connect({ ...f.config, skillName: '' });
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('清除技能');
    expect(f.requests.at(-1)?.data.skills).toEqual(['anelfbodied-control']);
  });

  it('continues to present unsolicited replies after stopping only local work', async () => {
    const spoken: string[] = [];
    const f = await fixture({
      execute: async (action) => {
        if (action.action === 'say') spoken.push(action.text);
        return { outcome: 'completed' };
      },
    });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.stop();
    f.frame({ type: 'reply', content: '稍后提醒' });
    await expect.poll(() => f.client.snapshot().messages.length).toBe(1);
    expect(spoken).toEqual(['稍后提醒']);
    expect(f.requests).toEqual([]);
  });

  it('distinguishes matching reminders, hides delayed duplicates and mutes only the stopped run', async () => {
    const spoken: string[] = [];
    const f = await fixture({
      execute: async (action) => {
        if (action.action === 'say') spoken.push(action.text);
        return { outcome: 'completed' };
      },
    });
    f.state.supportsMessageStreams = true;
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    f.frame({ type: 'reply', turn_id: 'first', content: '休息一下' });
    await expect.poll(() => spoken.length).toBe(1);
    f.frame({ type: 'reply', turn_id: 'first', content: '休息一下' });
    f.frame({ type: 'reply', turn_id: 'second', content: '休息一下' });
    f.frame({ type: 'reply', message_id: 'third', content: '同一条通知' });
    await expect.poll(() => spoken.at(-1)).toBe('同一条通知');
    expect(spoken).toEqual(['休息一下', '休息一下', '同一条通知']);
    await f.client.send('查看');
    const id = f.state.messageSubscriptions[0];
    f.messageFrame({ type: 'turn_started', turn_id: 'current' });
    f.messageFrame({ type: 'reply', content: '新消息' });
    f.messageFrame({ type: 'turn_end', turn_id: 'current' });
    await expect.poll(() => f.client.snapshot().busy).toBe(false);
    f.frame({ type: 'reply', message_id: id, content: '新消息' });
    f.frame({ type: 'reply', turn_id: 'current', content: '新消息' });
    f.frame({ type: 'reply', message_id: 'fourth', content: '同一条通知' });
    await expect.poll(() => spoken.at(-1)).toBe('同一条通知');
    expect(f.client.snapshot().messages.map((row) => row.text)).toEqual([
      '休息一下',
      '休息一下',
      '同一条通知',
      '查看',
      '新消息',
      '同一条通知',
    ]);
    await f.client.send('停止');
    f.messageFrame({ type: 'delta', turn_id: 'cancelled', delta: '准备' });
    await expect.poll(() => f.client.snapshot().draft).toBe('准备');
    await f.client.stop();
    f.frame({ type: 'reply', turn_id: 'cancelled', content: '已取消的迟到消息' });
    f.frame({ type: 'reply', turn_id: 'fresh', content: '新通知' });
    await expect.poll(() => f.client.snapshot().messages.at(-1)?.text).toBe('新通知');
    expect(spoken).not.toContain('已取消的迟到消息');
    expect(spoken.at(-1)).toBe('新通知');
  });

  it('targets the observed Anelf run, cancels local work and rejects late replies after stopping', async () => {
    let calls = 0;
    const f = await fixture({
      execute: async (_action, signal) => {
        calls++;
        return new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ outcome: 'cancelled' }), { once: true }),
        );
      },
    });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('开始');
    expect(f.requests.at(-1)?.data.skills).toEqual(['anelfbodied-control']);
    f.frame({ type: 'delta', delta: '正在准备', turn_id: 'run-one' });
    f.frame({ type: 'reply', content: '你好' });
    await expect.poll(() => calls).toBe(1);
    await f.client.stop();
    expect(f.requests.find((request) => request.path.endsWith('/control'))?.data.run_id).toBe(
      'run-one',
    );
    expect(f.controller.list()[0]?.status).toBe('cancelled');
    f.frame({ type: 'reply', content: '迟到的回复' });
    f.frame({ type: 'turn_end', turn_id: 'run-one' });
    await expect
      .poll(() => f.client.snapshot().messages.some((line) => line.text === '迟到的回复'))
      .toBe(true);
    expect(calls).toBe(1);
    await f.client.send('新任务');
    f.frame({ type: 'reply', content: '新回复' });
    await expect.poll(() => calls).toBe(2);
  });

  it('keeps uncertain sends blocked until explicit stop and stops retrying invalid credentials', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    f.state.dropPost = true;
    await expect(f.client.send('发送')).rejects.toThrow('未确认');
    expect(f.client.snapshot().busy).toBe(true);
    await expect(f.client.send('不要重发')).rejects.toThrow();
    await f.client.stop();
    expect(f.client.snapshot().busy).toBe(false);
    f.state.rejectAuth = true;
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('error');
    expect(f.client.snapshot().detail).toContain('认证失败');
  });

  it('recovers SSE while a turn is uncertain and accepts explicit synchronization', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    await f.client.send('执行');
    f.reconnect();
    await expect.poll(() => f.state.subscriptions).toBe(2);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    expect(f.client.snapshot().detail).toContain('状态未确认');
    expect(f.client.snapshot().busy).toBe(true);
    await f.client.stop();
    await f.client.send('继续');
    expect(f.client.snapshot().busy).toBe(true);
  });

  it('stops automatic recovery when the service rejects credentials', async () => {
    const f = await fixture({ execute: async () => ({ outcome: 'completed' }) });
    await f.client.connect(f.config);
    await expect.poll(() => f.client.snapshot().status).toBe('online');
    f.state.rejectAuth = true;
    f.reconnect();
    await expect.poll(() => f.client.snapshot().status).toBe('error');
    expect(f.client.snapshot().detail).toContain('认证失败');
    f.state.rejectAuth = false;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(f.state.subscriptions).toBe(1);
    expect(f.client.snapshot().status).toBe('error');
  });
});
