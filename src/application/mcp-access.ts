import { createHmac, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { directMcpPath } from '../shared/mcp-configuration';
import { z } from 'zod';
import {
  accessChangeSchema,
  lanSettingsSchema,
  privateAddress,
  type LanSettings,
  type AccessState,
} from '../contracts/mcp-access';

const grantsSchema = z
  .object({
    version: z.literal(1),
    local: z.uuid().optional(),
    lan: z
      .object({ settings: lanSettingsSchema, nonce: z.uuid(), secure: z.boolean() })
      .strict()
      .optional(),
  })
  .strict();
type Grants = z.infer<typeof grantsSchema>;
interface Endpoint {
  replace(path?: string): void;
}
export interface LanEndpoint extends Endpoint {
  close(): Promise<void>;
}
export interface AccessRuntime {
  read(): unknown;
  save(grants: Grants): void;
  local: Endpoint;
  transport: AccessState['transport'];
  interfaces(): string[];
  listen(settings: LanSettings): Promise<LanEndpoint>;
}

/** The persisted nonces are not usable credentials. Each grant is bound to this installation. */
export class McpAccess extends EventEmitter {
  private grants: Grants = { version: 1 };
  private remote?: LanEndpoint;
  private issue?: string;
  private notice?: string;
  private unsaved = false;
  private revision = randomUUID();
  private pending?: Promise<void>;
  private closed = false;
  private readonly sessions = { local: 0, lan: 0 };
  private scheduled = false;

  sessionsChanged(scope: 'local' | 'lan', count: number) {
    this.sessions[scope] = count;
    if (this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.closed) this.emit('state');
    });
  }

  constructor(
    private readonly key: string,
    private readonly runtime: AccessRuntime,
  ) {
    super();
    try {
      const saved = runtime.read();
      if (saved !== undefined) this.grants = grantsSchema.parse(saved);
    } catch {
      this.notice = '接入设置无法读取，专用地址均已停用。请重新生成地址。';
    }
  }
  private path(scope: 'local' | 'lan', nonce: string) {
    const credential = createHmac('sha256', this.key)
      .update('AnelfBodied/MCP/1/' + scope + '/' + nonce)
      .digest('base64url');
    return directMcpPath(credential);
  }
  private interfaces() {
    try {
      return [
        ...new Set(this.runtime.interfaces().filter((ip) => privateAddress.safeParse(ip).success)),
      ];
    } catch {
      return [];
    }
  }
  snapshot(): AccessState {
    const { local, lan } = this.grants;
    const interfaces = this.interfaces();
    const missing = this.remote && lan && !interfaces.includes(lan.settings.host);
    return {
      revision: this.revision,
      localIssued: !!local,
      localSessions: local ? this.sessions.local : 0,
      interfaces,
      transport: this.runtime.transport,
      lan: lan && {
        ...lan.settings,
        active: !!this.remote,
        secure: lan.secure,
        issue: missing ? '选定的网络不可用，请恢复此网络或关闭后重新选择。' : this.issue,
        sessions: this.remote ? this.sessions.lan : 0,
      },
      notice: this.notice,
      unsaved: this.unsaved,
    };
  }
  refresh() {
    this.check();
    this.emit('state');
  }
  /** Only the host clipboard handler calls this. Nothing secret enters application snapshots. */
  address(scope: 'local' | 'lan', localUrl: string) {
    this.check();
    const { local, lan } = this.grants;
    if (scope === 'local' && local) return localUrl + this.path(scope, local);
    if (scope === 'lan' && lan && this.remote) {
      if (!this.interfaces().includes(lan.settings.host))
        throw new Error('选定的网络不可用，请检查本机地址');
      return (
        `${lan.secure ? 'https' : 'http'}://${lan.settings.host}:${lan.settings.port}` +
        this.path(scope, lan.nonce)
      );
    }
    throw new Error('接入地址尚未启用');
  }
  private check(expectedRevision?: string) {
    if (this.closed) throw new Error('客户端正在退出');
    if (expectedRevision !== undefined && expectedRevision !== this.revision)
      throw new Error('MCP 接入设置已变化，请刷新后再试');
  }
  private run(task: () => Promise<void>) {
    this.check();
    if (this.pending) throw new Error('MCP 接入设置正在更新，请稍后重试');
    this.pending = Promise.resolve()
      .then(() => {
        this.check();
        return task();
      })
      .finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private publish() {
    this.revision = randomUUID();
    if (!this.closed) this.emit('state');
  }
  private async bind(settings: LanSettings, secure: boolean) {
    if (!this.interfaces().includes(settings.host))
      throw new Error('所选内网地址不可用，请刷新本机网络');
    if (this.runtime.transport === 'incomplete' || secure !== (this.runtime.transport === 'https'))
      throw new Error('请检查 MCP 的 HTTPS 证书和私钥配置，或重新确认接入方式');
    try {
      return await this.runtime.listen(settings);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === 'EADDRINUSE' || code === 'EACCES')
        throw new Error('端口无法使用，请更换局域网端口', { cause: error });
      throw new Error(
        secure
          ? '无法开启 HTTPS，请检查网络、证书和私钥'
          : '无法开启局域网接入，请检查所选网络和端口',
        { cause: error },
      );
    }
  }
  restore() {
    return this.run(async () => {
      const { local, lan } = this.grants;
      if (local) this.runtime.local.replace(this.path('local', local));
      if (!lan || this.remote) return;
      try {
        const remote = await this.bind(lan.settings, lan.secure);
        if (this.closed) {
          await remote.close();
          return;
        }
        this.remote = remote;
        remote.replace(this.path('lan', lan.nonce));
        this.issue = undefined;
      } catch (error) {
        this.issue = error instanceof Error ? error.message : '局域网接入未开启';
      }
      this.publish();
    });
  }
  /** Never reactivate a revoked link after a failed write. Retry only the current grants. */
  retrySave(expectedRevision?: string) {
    return this.run(async () => {
      this.check(expectedRevision);
      if (!this.unsaved) return;
      try {
        this.runtime.save(this.grants);
      } catch {
        throw new Error(this.notice);
      }
      this.unsaved = false;
      this.notice = undefined;
      this.publish();
    });
  }
  async change(input: unknown, signal?: AbortSignal) {
    const { action, lan, expectedRevision } = accessChangeSchema.parse(input);
    return this.run(async () => {
      this.check(expectedRevision);
      signal?.throwIfAborted();
      if ((action === 'enable_lan') !== !!lan) throw new Error('仅开启局域网时需要提供网络设置');
      const next = { ...this.grants };
      let candidate: LanEndpoint | undefined;
      if (action === 'issue_local') {
        if (next.local) return;
        next.local = randomUUID();
      } else if (action === 'revoke_local') delete next.local;
      else if (action === 'disable_lan') delete next.lan;
      else if (lan) {
        if (this.remote) throw new Error('请先关闭当前局域网接入再修改网络');
        const secure = this.runtime.transport === 'https';
        candidate = await this.bind(lan, secure);
        next.lan = { settings: lan, secure, nonce: randomUUID() };
      }
      // A new listener starts sealed. Open it only after the opt-in is durable.
      let unsaved = false;
      try {
        this.check(expectedRevision);
        signal?.throwIfAborted();
        try {
          this.runtime.save(next);
        } catch {
          if (action === 'issue_local' || action === 'enable_lan')
            throw new Error('无法保存接入设置，请检查数据目录的写入权限');
          unsaved = true;
        }
      } catch (error) {
        await candidate?.close();
        throw error;
      }
      this.grants = next;
      this.unsaved = unsaved;
      this.notice = unsaved
        ? '地址已停用，但撤销操作未保存。重启后旧地址可能恢复，请修复写入权限并重试。'
        : undefined;
      const previous = this.remote;
      if (action === 'revoke_local' || action === 'issue_local') {
        this.runtime.local.replace(next.local ? this.path('local', next.local) : undefined);
      } else {
        this.issue = undefined;
        this.remote = candidate;
        previous?.replace();
        if (next.lan) candidate?.replace(this.path('lan', next.lan.nonce));
      }
      this.publish();
      if (previous && previous !== this.remote) await previous.close();
      if (unsaved) throw new Error(this.notice);
    });
  }
  async close() {
    this.closed = true;
    this.runtime.local.replace();
    this.remote?.replace();
    await this.pending?.catch(() => {});
    if (this.unsaved) {
      try {
        this.runtime.save(this.grants);
      } catch {
        // The panel already warned that revocation was only effective in memory.
      }
    }
    await this.remote?.close();
    this.remote = undefined;
  }
}
