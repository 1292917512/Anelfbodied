import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  configureConnectionSchema,
  type AccessReport,
  type ConnectionAction,
  type ConnectionControl,
  type ConnectionOverview,
  type SettingsView,
} from './contracts';
import type { ConnectionConfig } from './schema';
import type { ConnectionState } from '../../contracts/channel';
import { resolveSkillName } from './skill';

interface SettingsStore {
  get(): ConnectionConfig;
  view(): SettingsView;
  save(input: unknown): void;
}
interface Channel {
  snapshot(): ConnectionState;
  clearConversation(): void;
  checkAccess(signal?: AbortSignal): Promise<AccessReport>;
  connect(config: ConnectionConfig, signal?: AbortSignal): Promise<void>;
  disconnect(): Promise<void>;
  stop(signal?: AbortSignal): Promise<void>;
  retryContext(): Promise<void>;
  on(event: 'state', listener: () => void): unknown;
  off(event: 'state', listener: () => void): unknown;
}

/** Serializes channel changes from the UI and authenticated control clients. */
export class ConnectionService extends EventEmitter implements ConnectionControl {
  private currentRevision = randomUUID();
  private conversation = this.currentRevision;
  private active?: AbortController;
  private finished = Promise.resolve();
  private closed = false;
  private readonly disconnectReason = new Error('连接已取消');
  constructor(
    private readonly settings: SettingsStore,
    private readonly channel: Channel,
  ) {
    super();
  }
  get revision(): string {
    return this.currentRevision;
  }
  /** Local draft lifetime. Unrelated skill and sharing edits keep the same conversation. */
  get conversationKey(): string {
    return this.conversation;
  }
  get updating(): boolean {
    return Boolean(this.active);
  }
  snapshot(): ConnectionOverview {
    const { status, detail, busy, context } = this.channel.snapshot();
    const settings = this.settings.view();
    return {
      settings,
      effectiveSkill: resolveSkillName(settings.skillName),
      revision: this.revision,
      updating: this.updating,
      connection: { status, detail, busy, context },
    };
  }
  async check(signal?: AbortSignal): Promise<AccessReport> {
    if (this.closed || this.updating) throw new Error('请等待连接配置完成');
    signal?.throwIfAborted();
    if (this.channel.snapshot().status !== 'online')
      return {
        skillName: resolveSkillName(this.settings.view().skillName),
        status: 'offline',
        message: '请先连接 Anelf HTTP API 频道。',
      };
    const revision = this.revision;
    const report = await this.channel.checkAccess(signal);
    if (this.updating || revision !== this.revision || this.channel.snapshot().status !== 'online')
      throw new Error('连接已变化，请重新检查');
    return report;
  }
  async configure(input: unknown, signal?: AbortSignal): Promise<ConnectionOverview> {
    const { connect, expectedRevision, ...patch } = configureConnectionSchema.parse(input);
    return this.run(async (signal) => {
      if (expectedRevision && expectedRevision !== this.revision)
        throw new Error('连接配置已变化，请读取最新配置后重试');
      if (this.channel.snapshot().busy) throw new Error('频道正在回复，请先停止当前会话再修改连接');
      const previous = this.settings.get();
      const recovery = this.settings.view().recovery;
      if (recovery === 'invalid' && !patch.baseUrl)
        throw new Error('原连接配置无法读取，请重新指定频道地址。');
      const next = {
        ...previous,
        ...patch,
        token: patch.token ?? '',
        autoConnect: patch.autoConnect ?? (connect && previous.autoConnect),
      };
      // Sharing is scoped to a destination. Never transfer an earlier choice to a new one.
      const sameTarget = (['baseUrl', 'userId', 'sessionId'] as const).every(
        (key) => previous[key] === next[key],
      );
      next.shareContext = patch.shareContext ?? (sameTarget && previous.shareContext);
      if (!connect) await this.channel.disconnect();
      signal.throwIfAborted();
      this.settings.save(next);
      const saved = this.settings.get();
      const reconnect =
        !!recovery ||
        !sameTarget ||
        previous.token !== saved.token ||
        previous.shareContext !== saved.shareContext ||
        previous.skillName !== saved.skillName;
      const changed = reconnect || previous.autoConnect !== saved.autoConnect;
      if (changed) this.currentRevision = randomUUID();
      if (!sameTarget || previous.token !== saved.token) {
        this.conversation = this.currentRevision;
        // Drop stale rows before publishing the new address, including offline MCP edits.
        this.channel.clearConversation();
      }
      this.emit('state');
      if (connect && (reconnect || this.channel.snapshot().status !== 'online'))
        await this.connect(signal);
    }, signal);
  }
  async control(action: ConnectionAction, signal?: AbortSignal): Promise<ConnectionOverview> {
    if (this.closed) throw new Error('客户端正在退出');
    signal?.throwIfAborted();
    if (action === 'retry_context') {
      if (
        this.updating ||
        !this.settings.view().shareContext ||
        this.channel.snapshot().status !== 'online'
      )
        throw new Error('请先连接已启用状态同步的频道');
      const target = this.revision;
      await this.channel.retryContext();
      signal?.throwIfAborted();
      if (this.updating || this.revision !== target || this.channel.snapshot().status !== 'online')
        throw new Error('连接已变化，请重新检查');
      return this.snapshot();
    }
    if (action === 'disconnect' && this.active) {
      this.active.abort(this.disconnectReason);
      await this.finished;
      return this.snapshot();
    }
    return this.run(async (signal) => {
      if (action === 'disconnect') await this.channel.disconnect();
      else if (action === 'stop') await this.channel.stop(signal);
      else {
        if (this.channel.snapshot().status === 'online') return;
        if (this.channel.snapshot().busy)
          throw new Error('频道正在回复，请先停止当前会话再重新连接');
        await this.connect(signal);
      }
    }, signal);
  }
  private async connect(signal: AbortSignal): Promise<void> {
    if (this.settings.view().recovery)
      throw new Error('自动连接已暂停，请在连接设置中确认频道配置。');
    await this.channel.connect(this.settings.get(), signal);
    await new Promise<void>((resolve, reject) => {
      const done = (error?: unknown) => {
        this.channel.off('state', changed);
        signal.removeEventListener('abort', aborted);
        if (error) reject(error);
        else resolve();
      };
      const changed = () => {
        if (['online', 'error'].includes(this.channel.snapshot().status)) done();
      };
      const aborted = () => done(signal.reason);
      this.channel.on('state', changed);
      signal.addEventListener('abort', aborted, { once: true });
      if (signal.aborted) aborted();
      else changed();
    });
  }
  private async run(
    operation: (signal: AbortSignal) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<ConnectionOverview> {
    if (this.closed) throw new Error('客户端正在退出');
    if (this.active) throw new Error('连接配置正在更新，请稍后重试');
    signal?.throwIfAborted();
    this.active = new AbortController();
    const abort = this.active;
    const combined = AbortSignal.any([
      this.active.signal,
      AbortSignal.timeout(30000),
      ...(signal ? [signal] : []),
    ]);
    let finish!: () => void;
    this.finished = new Promise((resolve) => {
      finish = resolve;
    });
    this.emit('state');
    try {
      await operation(combined);
      combined.throwIfAborted();
    } catch (error) {
      if (combined.aborted) await this.channel.disconnect();
      if (abort.signal.reason !== this.disconnectReason) throw error;
    } finally {
      this.active = undefined;
      finish();
      this.emit('state');
    }
    return this.snapshot();
  }
  async close(): Promise<void> {
    this.closed = true;
    this.active?.abort();
    await this.finished;
    await this.channel.disconnect();
  }
}
