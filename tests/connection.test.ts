import { EventEmitter } from 'node:events';
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectionService } from '../src/integrations/anelf/connection';
import { Settings } from '../src/integrations/anelf/settings';
import type { ConnectionState } from '../src/contracts/channel';
import type { AccessReport } from '../src/integrations/anelf/contracts';

class Channel extends EventEmitter {
  status: ConnectionState['status'] = 'offline';
  next: ConnectionState['status'] = 'online';
  busy = false;
  connections = 0;
  resets = 0;
  retries = 0;
  async retryContext() {
    this.retries++;
  }
  clearConversation() {
    this.resets++;
  }
  async checkAccess(): Promise<AccessReport> {
    return { status: 'unbound', skillName: 'my-skill', message: '请绑定 MCP 服务。' };
  }
  overview(): ConnectionState {
    return {
      status: this.status,
      detail: this.status === 'error' ? '认证失败' : '',
      busy: this.busy,
      messages: [],
      draft: '',
      session: 'test',
    };
  }
  async connect() {
    this.connections++;
    this.status = this.next;
    this.emit('state');
  }
  async disconnect() {
    this.status = 'offline';
    this.busy = false;
    this.emit('state');
  }
  async stop() {
    this.busy = false;
    this.emit('state');
  }
}
const services: ConnectionService[] = [];
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.close()));
});
function fixture(initial?: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'anelf-connection-')), 'settings.json');
  if (initial !== undefined) writeFileSync(file, initial);
  const settings = new Settings(file, {
    available: () => true,
    encrypt: (text) => Buffer.from(text.split('').reverse().join('')),
    decrypt: (buffer) => buffer.toString().split('').reverse().join(''),
  });
  const channel = new Channel();
  const service = new ConnectionService(settings, channel);
  services.push(service);
  return { service, settings, channel, file };
}
describe('shared connection management', () => {
  it('keeps direct access credentials out of every channel field', async () => {
    const { service } = fixture();
    const value = 'abm_' + 'x'.repeat(43);
    for (const field of ['baseUrl', 'userId', 'sessionId', 'skillName', 'token']) {
      await expect(
        service.configure({
          [field]: field === 'baseUrl' ? 'http://127.0.0.1:46187/agent/' + value + '/mcp' : value,
          connect: false,
        }),
      ).rejects.toThrow();
    }
    expect(service.snapshot().settings.hasToken).toBe(false);
  });
  it('leaves the active conversation and credentials intact if an offline edit cannot be committed', async () => {
    const { service, settings, file, channel } = fixture();
    const live = await service.configure({ userId: 'original', token: 'previous-key' });
    const conversation = service.conversationKey;
    const rejected = [
      { token: 'contains\r\nnewlines' },
      { token: 'foo\u0000bar' },
      { token: 'a-new-key', clearToken: true },
      { expectedRevision: '' },
    ];
    for (const request of rejected) {
      await expect(service.configure({ ...request, connect: false })).rejects.toThrow();
      expect(service.snapshot()).toEqual(live);
    }
    renameSync(file, file + '.before');
    mkdirSync(file);
    await expect(service.configure({ userId: 'changed', connect: false })).rejects.toThrow(
      '无法保存频道配置',
    );
    expect(readdirSync(dirname(file)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    expect(settings.get().token).toBe('previous-key');
    expect(service.conversationKey).toBe(conversation);
    expect(channel.connections).toBe(1);
    expect(service.snapshot()).toEqual(live);
  });

  it('only retries context for the opted-in live conversation', async () => {
    const { service, channel } = fixture();
    await service.configure({ baseUrl: 'https://example.test' });
    await expect(service.control('retry_context')).rejects.toThrow('状态同步');
    await service.configure({ shareContext: true });
    await service.control('retry_context');
    await service.control('disconnect');
    await expect(service.control('retry_context')).rejects.toThrow('状态同步');
    expect(channel.retries).toBe(1);
  });
  it('persists an MCP-only startup choice separately from the live channel', async () => {
    const { service, channel, file } = fixture();
    await service.configure({
      baseUrl: 'https://agent.example/',
      skillName: 'remote-pet',
      shareContext: true,
      connect: false,
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).connection).toMatchObject({
      autoConnect: false,
      shareContext: true,
      skillName: 'remote-pet',
    });
    expect(channel.connections).toBe(0);
    await service.control('connect');
    expect(service.snapshot().settings.autoConnect).toBe(false);
    expect(channel.connections).toBe(1);
    const before = service.revision;
    await service.configure({ autoConnect: true, expectedRevision: before });
    expect(channel.connections).toBe(1);
    expect(service.revision).not.toBe(before);
    await service.configure({ connect: false, autoConnect: true });
    expect(service.snapshot()).toMatchObject({
      settings: { autoConnect: true },
      connection: { status: 'offline' },
    });
  });

  it('does not auto-connect or silently overwrite a damaged configuration', async () => {
    const { service, channel, file } = fixture('invalid');
    const { revision, settings } = service.snapshot();
    expect(settings.recovery).toBe('invalid');
    await expect(service.control('connect')).rejects.toThrow('自动连接已暂停');
    await expect(service.configure({ skillName: 'example' })).rejects.toThrow('频道地址');
    expect(channel.connections).toBe(0);
    expect(readFileSync(file, 'utf8')).toBe('invalid');
    await service.configure({ baseUrl: settings.baseUrl, expectedRevision: revision });
    expect(service.revision).not.toBe(revision);
    expect(service.snapshot().settings.recovery).toBeUndefined();
    expect(channel.connections).toBe(1);
  });
  it('limits state sharing to the locally selected target and never exposes the installation id', async () => {
    const { service, settings } = fixture();
    expect(service.snapshot().settings.shareContext).toBe(false);
    await service.configure({ shareContext: true });
    const next = await service.configure({ skillName: 'pet' });
    expect(next.settings.shareContext).toBe(true);
    expect(JSON.stringify(next)).not.toContain(settings.installation);
    for (const patch of [
      { sessionId: 'another' },
      { userId: 'other' },
      { baseUrl: 'https://elsewhere.example' },
    ]) {
      await service.configure({ shareContext: true });
      expect((await service.configure(patch)).settings.shareContext).toBe(false);
    }
  });
  it('keeps drafts for skill edits and drops old conversations on address, identity or credential changes', async () => {
    const { service, channel } = fixture();
    const initial = service.conversationKey;
    await service.configure({ skillName: 'pet-control', connect: false });
    await service.configure({ shareContext: true, connect: false });
    expect(service.conversationKey).toBe(initial);
    expect(channel.resets).toBe(0);
    for (const patch of [
      { baseUrl: 'https://new.example' },
      { userId: 'new-user' },
      { sessionId: 'new-session' },
      { token: 'new-key' },
      { clearToken: true },
    ]) {
      const old = service.conversationKey;
      await service.configure({ ...patch, connect: false });
      expect(service.conversationKey).not.toBe(old);
      const next = service.conversationKey;
      await service.configure({ ...patch, connect: false });
      expect(service.conversationKey).toBe(next);
    }
    expect(channel.resets).toBe(5);
  });

  it('reports the effective skill offline and checks only the saved channel when online', async () => {
    const { service } = fixture();
    expect(service.snapshot().effectiveSkill).toBe('anelfbodied-control');
    expect(await service.check()).toMatchObject({
      status: 'offline',
      skillName: 'anelfbodied-control',
    });
    await service.configure({ skillName: 'my-skill' });
    expect(service.snapshot().effectiveSkill).toBe('my-skill');
    expect(await service.check()).toMatchObject({ status: 'unbound', skillName: 'my-skill' });
    await expect(service.check(AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps configuration pending while history synchronizes and returns the final failure', async () => {
    const f = fixture();
    f.channel.next = 'syncing';
    let completed = false;
    const pending = f.service.configure({ userId: 'saved-user' }).then((result) => {
      completed = true;
      return result;
    });
    await expect.poll(() => f.service.snapshot().connection.status).toBe('syncing');
    expect(completed).toBe(false);
    expect(f.service.snapshot().updating).toBe(true);
    f.channel.status = 'error';
    f.channel.emit('state');
    expect(await pending).toMatchObject({
      updating: false,
      settings: { userId: 'saved-user' },
      connection: { status: 'error' },
    });
    expect(f.channel.listenerCount('state')).toBe(0);
  });
  it('patches only supplied fields and never exposes or transfers a secret to another endpoint', async () => {
    const f = fixture();
    await f.service.configure({
      baseUrl: 'https://first.example/',
      token: 'private-token',
      userId: 'custom-user',
      sessionId: 'custom-session',
      skillName: 'anelfbodied-control',
    });
    const view = await f.service.configure({ sessionId: 'next-session' });
    expect(view.settings).toEqual({
      baseUrl: 'https://first.example',
      hasToken: true,
      shareContext: false,
      autoConnect: true,
      userId: 'custom-user',
      sessionId: 'next-session',
      skillName: 'anelfbodied-control',
    });
    expect(f.settings.get().token).toBe('private-token');
    expect(JSON.stringify(view)).not.toContain('private-token');
    expect(readFileSync(f.file, 'utf8')).not.toContain('private-token');
    const changed = await f.service.configure({
      baseUrl: 'https://second.example',
      connect: false,
    });
    expect(changed.connection.status).toBe('offline');
    expect(changed.settings.hasToken).toBe(false);
    expect(f.settings.get().token).toBe('');
    await f.service.configure({ skillName: '', connect: false });
    expect(f.settings.get().skillName).toBe('');
  });
  it('rejects stale edits and busy conversations without changing saved settings', async () => {
    const f = fixture();
    const original = f.service.snapshot().revision;
    await f.service.configure({ userId: 'agent-edit', connect: false });
    await expect(
      f.service.configure({ userId: 'stale-ui-edit', expectedRevision: original }),
    ).rejects.toThrow('配置已变化');
    f.channel.busy = true;
    await expect(f.service.configure({ userId: 'busy-edit' })).rejects.toThrow('先停止');
    expect(f.settings.get().userId).toBe('agent-edit');
    await f.service.control('stop');
    expect(
      (await f.service.configure({ userId: 'after-stop', connect: false })).settings.userId,
    ).toBe('after-stop');
  });
  it('cancels pending handshakes, rejects concurrent mutations and retains already saved settings', async () => {
    const f = fixture();
    f.channel.next = 'connecting';
    const abort = new AbortController();
    const pending = f.service.configure({ userId: 'saved-before-cancel' }, abort.signal);
    const rejected = expect(pending).rejects.toThrow();
    await expect(f.service.configure({ connect: false })).rejects.toThrow('正在更新');
    abort.abort();
    await rejected;
    expect(f.service.snapshot()).toMatchObject({
      updating: false,
      settings: { userId: 'saved-before-cancel' },
      connection: { status: 'offline' },
    });
    expect(f.channel.listenerCount('state')).toBe(0);
    f.channel.next = 'online';
    expect((await f.service.control('connect')).connection.status).toBe('online');
  });
  it('reports actual authentication failures and does not reconnect an unchanged online target', async () => {
    const f = fixture();
    f.channel.next = 'error';
    expect((await f.service.configure({ token: 'invalid' })).connection).toMatchObject({
      status: 'error',
      detail: '认证失败',
    });
    f.channel.next = 'online';
    await f.service.control('connect');
    const count = f.channel.connections;
    const revision = f.service.snapshot().revision;
    await f.service.configure({});
    expect(f.channel.connections).toBe(count);
    expect(f.service.snapshot().revision).toBe(revision);
  });
  it('aborts pending work on shutdown and does not accept late configuration changes', async () => {
    const f = fixture();
    f.channel.next = 'connecting';
    const pending = f.service.control('connect');
    const rejected = expect(pending).rejects.toThrow();
    await f.service.close();
    await rejected;
    expect(f.service.snapshot().connection.status).toBe('offline');
    await expect(f.service.configure({ userId: 'late' })).rejects.toThrow('正在退出');
    expect(f.settings.get().userId).toBe('desktop_pet');
  });
  it('lets an explicit disconnect interrupt a pending connection operation', async () => {
    const f = fixture();
    f.channel.next = 'connecting';
    const pending = f.service.configure({ userId: 'saved' });
    const stopped = await f.service.control('disconnect');
    expect(stopped.connection.status).toBe('offline');
    expect((await pending).updating).toBe(false);
    expect(f.settings.get().userId).toBe('saved');
  });
});
