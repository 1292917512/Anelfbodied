import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ContextStatus } from '../../contracts/channel';
import type { ModelCapabilities } from '../../protocol/model';
import type { Action } from '../../protocol/schema';
import type { ConnectionConfig } from './schema';

export type Interaction = 'touch' | 'drag' | 'drop' | 'drag_cancelled' | 'stop';
export interface PetContextSource {
  installation: string;
  read(): {
    visible: boolean;
    activity?: Action['action'];
    model?: ModelCapabilities;
  };
}

const behaviorIds = [
  'idle',
  'talk',
  'touch',
  'drag',
  'drop',
  'move',
  'happy',
  'thinking',
  'sleepy',
  'surprised',
];
const kinds = ['pose', 'animation', 'motion', 'expression', 'sound'];

/** No user text, model-authored strings, paths, coordinates, answers or tool arguments. */
export function contextSummary(
  { visible, activity, model }: ReturnType<PetContextSource['read']>,
  recent?: Interaction,
): string {
  const ready = model?.status === 'ready';
  const counts: Record<string, number> = {};
  const mapped: Record<string, number | null> = {};
  if (ready) {
    for (const action of model.actions) {
      const kind = kinds.includes(action.kind) ? action.kind : 'other';
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (action.hasAudio || kind === 'sound') counts.audio = (counts.audio ?? 0) + 1;
    }
    // Only trusted behavior keys and numeric offsets into model.actions cross this boundary.
    for (const key of behaviorIds) {
      const binding = model.bindings[key];
      if (binding === '') mapped[key] = null;
      else if (binding) {
        const index = model.actions.findIndex((action) => action.name === binding);
        if (index >= 0) mapped[key] = index;
      }
    }
  }
  return JSON.stringify({
    visible,
    activity: activity ?? 'idle',
    recent,
    model: {
      type: model?.type === 'live2d' || model?.type === 'png' ? model.type : 'other',
      status: model?.status ?? 'unavailable',
      revision: model && z.uuid().safeParse(model.revision).success ? model.revision : undefined,
      ...(ready ? { counts, mapped } : {}),
    },
  });
}

const snapshot = z.object({
  status: z.literal('ok'),
  enabled: z.boolean(),
  scope: z.string(),
  dynamic_context: z.string().max(32000),
  skills: z.array(z.string()).max(8),
});
const unsupported = Symbol('unsupported');

/** The HTTP portal has one replace-only slot per conversation. Keep every operation scoped. */
export class SessionContext {
  private readonly prefix: string;
  private readonly target: { user_id: string; session_id: string };
  private last?: string;
  private attempted?: string;
  private verify = false;
  private pending?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private recent?: Interaction;
  private closed = false;
  private online = false;
  private dirty = false;
  private written = false;
  private status?: ContextStatus;
  private readAbort?: AbortController;

  constructor(
    private readonly config: ConnectionConfig,
    private readonly fetcher: typeof fetch,
    private readonly source: PetContextSource,
    private readonly changed: (status: ContextStatus) => void,
  ) {
    this.target = { user_id: config.userId, session_id: config.sessionId };
    const id = createHash('sha256')
      .update(JSON.stringify([source.installation, config.baseUrl, this.target]))
      .digest('hex')
      .slice(0, 16);
    this.prefix = `AnelfBodied/1 ${id}\n`;
  }

  resume(): void {
    if (this.closed) return;
    this.online = true;
    this.setStatus('syncing');
    void this.flush(true);
  }

  pause(): void {
    this.online = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.readAbort?.abort();
  }

  update(interaction?: Interaction): void {
    if (this.closed) return;
    if (interaction) {
      clearTimeout(this.expiry);
      this.recent = interaction;
      this.expiry = setTimeout(() => {
        this.recent = undefined;
        this.update();
      }, 15000);
    }
    if (
      !this.online ||
      this.status === 'unsupported' ||
      this.status === 'occupied' ||
      this.status === 'disabled' ||
      this.status === 'unavailable'
    )
      return;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      void this.flush();
    }, 120);
  }

  /** Collapse bursts to the latest state and never let an old response overtake a new write. */
  async flush(verify = false): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.online || this.closed || this.status === 'unsupported') return;
    this.verify ||= verify;
    this.dirty = true;
    if (!this.pending) {
      this.pending = this.drain().finally(() => {
        this.pending = undefined;
      });
    }
    await this.pending;
  }

  private async drain(): Promise<void> {
    while (this.online && !this.closed && this.dirty) {
      this.dirty = false;
      try {
        const content = this.prefix + contextSummary(this.source.read(), this.recent);
        const verify = this.verify;
        this.verify = false;
        if (!verify && content === this.last && this.status === 'synced') continue;
        const signal = AbortSignal.timeout(2000);
        const abort = (this.readAbort = new AbortController());
        const current = await this.request('GET', AbortSignal.any([signal, abort.signal]));
        if (!this.online || this.closed || abort.signal.aborted) continue;
        if (!current.enabled) {
          this.setStatus('disabled');
          continue;
        }
        if (
          current.skills.length ||
          (current.dynamic_context && !this.owns(current.dynamic_context))
        ) {
          this.setStatus('occupied');
          continue;
        }
        if (this.dirty) {
          this.verify ||= verify;
          continue;
        }
        if (current.dynamic_context !== content) {
          this.written = true;
          this.attempted = content;
          const saved = await this.request('PUT', signal, content);
          if (saved.dynamic_context !== content || saved.skills.length)
            throw new Error('Unconfirmed context');
          if (!saved.enabled) {
            this.setStatus('disabled');
            continue;
          }
        }
        this.written = true;
        this.last = content;
        this.setStatus('synced');
      } catch (error) {
        if (this.online && !this.closed)
          this.setStatus(error === unsupported ? 'unsupported' : 'unavailable');
      } finally {
        this.readAbort = undefined;
      }
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    this.pause();
    clearTimeout(this.expiry);
    await this.pending;
    if (!this.written) return;
    try {
      const signal = AbortSignal.timeout(1200);
      const current = await this.request('GET', signal);
      if (!current.skills.length && this.owns(current.dynamic_context))
        await this.request('DELETE', signal);
    } catch {
      // A disconnected server may retain the last slot. Only this installation can reclaim it.
    }
  }

  private owns(value: string) {
    if (this.last || this.attempted) return value === this.last || value === this.attempted;
    // Recover our own snapshot after a crash without taking over a shared session.
    if (!value.startsWith(this.prefix)) return false;
    try {
      const data = JSON.parse(value.slice(this.prefix.length));
      return (
        typeof data?.visible === 'boolean' &&
        typeof data?.model?.status === 'string' &&
        value === this.prefix + JSON.stringify(data)
      );
    } catch {
      return false;
    }
  }

  private setStatus(next: ContextStatus): void {
    if (this.closed || !this.online || this.status === next) return;
    this.status = next;
    this.changed(next);
  }

  private async request(method: 'GET' | 'PUT' | 'DELETE', signal: AbortSignal, content?: string) {
    const url = new URL(this.config.baseUrl + '/api/sessions/context');
    if (method !== 'PUT') url.search = new URLSearchParams(this.target).toString();
    const response = await this.fetcher(url, {
      method,
      signal,
      redirect: 'error',
      headers: {
        ...(this.config.token ? { Authorization: 'Bearer ' + this.config.token } : {}),
        ...(method === 'PUT' ? { 'Content-Type': 'application/json' } : {}),
      },
      body:
        method === 'PUT' ? JSON.stringify({ ...this.target, dynamic_context: content }) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 || response.status === 405) throw unsupported;
      throw new Error('Channel context not available');
    }
    const data = snapshot.parse(await response.json());
    const { userId, sessionId } = this.config;
    const scope = 'user_http_api:' + userId + (sessionId === userId ? '' : '#' + sessionId);
    if (data.scope !== scope) throw new Error('Unexpected context scope');
    return data;
  }
}
