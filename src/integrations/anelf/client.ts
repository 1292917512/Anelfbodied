import { EventEmitter } from 'node:events';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { PROTOCOL } from '../../protocol/schema';
import type { ControlService } from '../../runtime/ports';
import { connectionSchema, type ConnectionConfig } from './schema';
import type { ConnectionState } from '../../contracts/channel';
import { consumeSse } from './sse';
import { checkStreamResponse, connectionFailure, ConnectionFailure } from './connection-error';
import { channelGuide, displayDelta, guideForDisplay } from './guide';
import { containsMcpCredential, type LocalControlConnection } from '../../shared/mcp-configuration';
import { resolveSkillName } from './skill';
import { historyCursor, historyLimit, mergeHistory, type HistoryRow } from './history';
import { checkAnelfAccess } from './access';
import { SessionContext, type Interaction, type PetContextSource } from './context';
import type { AccessReport } from './contracts';

interface Turn {
  id: string;
  session: string;
  runId?: string;
  scope: 'opening' | 'message' | 'session';
  abort: AbortController;
  submission?: Promise<Record<string, unknown>>;
  gap?: boolean;
  lost?: boolean;
  held?: string;
}
type ReplyScope = { session: string; stopped: boolean };

function replyPreview(text: string): string {
  return text.length > 4000 ? '…' + text.slice(-3999) : text;
}

/** Exchanges speech over HTTP/SSE and displays live replies as local bubbles. */
export class AnelfClient extends EventEmitter {
  private config?: ConnectionConfig;
  private abort?: AbortController;
  private loop?: Promise<void>;
  private checking = false;
  private context?: SessionContext;
  private generation = 0;
  private turn?: Turn;
  // A terminal event can precede the same reply on the long-lived session stream.
  private readonly recentTurns = new Map<string, ReplyScope>();
  private readonly recentReplies = new Set<string>();
  private bubble?: { owner: string; id: string; target: string };
  private messageStreams?: boolean;
  private refreshing?: AbortController;
  private stopped = false;
  private state: ConnectionState = {
    status: 'offline',
    detail: '',
    messages: [],
    draft: '',
    session: randomUUID(),
    busy: false,
  };
  constructor(
    private readonly controller: ControlService,
    private readonly fetcher: typeof fetch = fetch,
    private readonly contextSource?: PetContextSource,
    private readonly controlToken?: string,
  ) {
    super();
  }
  snapshot(): ConnectionState {
    // Copy the mutable containers without serializing the immutable message strings.
    return { ...this.state, messages: this.state.messages.map((line) => ({ ...line })) };
  }
  clearConversation(): void {
    this.recentTurns.clear();
    this.recentReplies.clear();
    this.state.messages = [];
    this.state.draft = '';
    this.state.detail = '';
    delete this.state.turnError;
  }
  updateContext(interaction?: Interaction): void {
    this.context?.update(interaction);
  }
  async retryContext(): Promise<void> {
    if (!this.context || this.state.status !== 'online')
      throw new Error('请先连接已启用状态同步的频道');
    await this.context.retry();
  }
  /** The transcript is durable for the session. Its temporary reading time never blocks new work. */
  async dismissReply(id?: string): Promise<void> {
    const bubble = this.bubble;
    if (!bubble || (id && id !== bubble.id)) return;
    this.bubble = undefined;
    await this.controller.cancel(bubble.owner, { id: bubble.id });
  }
  replyTarget(id: string): string | undefined {
    const target = this.bubble?.id === id ? this.bubble.target : undefined;
    if (
      target &&
      this.state.messages.some((line) => line.id === target && line.role === 'assistant')
    )
      return target;
  }
  /** MCP status reads and connection checks never need to clone chat history. */
  overview() {
    const { status, detail, busy, context } = this.state;
    return { status, detail, busy, context };
  }
  live() {
    const { status, detail, draft, busy, turnError } = this.state;
    return {
      status,
      detail,
      draft,
      busy,
      turnError,
      turn: this.state.session,
    };
  }
  async checkAccess(signal?: AbortSignal): Promise<AccessReport> {
    if (this.checking) throw new Error('正在检查接入，请稍候');
    if (!this.config || !this.abort || this.state.status !== 'online')
      throw new Error('请先连接 Anelf 频道');
    this.checking = true;
    try {
      return await checkAnelfAccess(
        this.config,
        this.fetcher,
        () => this.controller.capabilities().model,
        signal ? AbortSignal.any([this.abort.signal, signal]) : this.abort.signal,
      );
    } finally {
      this.checking = false;
    }
  }
  private notify(): void {
    this.emit('state', this.snapshot());
  }
  private owner(): string {
    return `anelf:${createHash('sha256')
      .update(JSON.stringify([this.config?.baseUrl, this.config?.userId, this.config?.sessionId]))
      .digest('hex')}`;
  }
  async connect(input: unknown, signal?: AbortSignal): Promise<void> {
    const config = connectionSchema.parse(input);
    signal?.throwIfAborted();
    await this.disconnect();
    signal?.throwIfAborted();
    if (
      (['baseUrl', 'userId', 'sessionId', 'token'] as const).some(
        (key) => config[key] !== this.config?.[key],
      )
    )
      this.clearConversation();
    this.config = config;
    this.stopped = false;
    this.messageStreams = undefined;
    this.state = {
      ...this.state,
      draft: '',
      busy: false,
      session: randomUUID(),
      status: 'connecting',
      detail: '',
    };
    this.abort = new AbortController();
    if (config.shareContext && this.contextSource) {
      this.context = new SessionContext(config, this.fetcher, this.contextSource, (status) => {
        this.state.context = status;
        this.notify();
      });
    }
    this.loop = this.run(this.generation, this.abort.signal);
    this.notify();
  }
  async disconnect(): Promise<void> {
    this.generation++;
    this.bubble = undefined;
    this.finishTurn();
    this.refreshing?.abort();
    const cleanup = this.context?.close();
    this.context = undefined;
    delete this.state.context;
    this.abort?.abort();
    await Promise.all([this.loop, cleanup]);
    await this.controller.cancel(this.owner(), { session: this.state.session });
    this.state.status = 'offline';
    this.state.detail = '';
    delete this.state.turnError;
    this.state.busy = false;
    this.state.draft = '';
    this.notify();
  }
  async send(text: string): Promise<boolean> {
    if (containsMcpCredential(text))
      throw new Error(
        '消息中含有 MCP 专用地址。请将地址填入 Agent 的 MCP 设置，避免在对话中发送。',
      );
    return this.sendMessage(text, this.skillSelection());
  }
  async sendGuide(local: LocalControlConnection): Promise<void> {
    await this.sendMessage(channelGuide(this.config?.skillName, local), {});
  }
  private async sendMessage(text: string, selection: { skills?: string[] }): Promise<boolean> {
    if (this.state.status !== 'online' || this.state.busy || this.abort?.signal.aborted)
      throw new Error('请等待连接或当前回复结束');
    if (!text.trim() || text.length > 16000) throw new Error('消息不能为空，最多 16000 字');
    void this.dismissReply();
    this.state.session = randomUUID();
    const turn: Turn = {
      id: randomUUID(),
      session: this.state.session,
      scope: 'opening',
      abort: new AbortController(),
    };
    this.turn = turn;
    const generation = this.generation;
    if (this.state.turnError || this.stopped) this.state.detail = '';
    delete this.state.turnError;
    this.stopped = false;
    this.state.busy = true;
    this.state.draft = '';
    this.notify();
    try {
      // Try to publish a pending interaction before this turn without blocking chat on a slow portal.
      const context = this.context;
      await Promise.all([
        this.subscribeTurn(turn, generation),
        context && selection.skills
          ? Promise.race([
              context.flush(true),
              delay(450, undefined, { signal: turn.abort.signal }),
            ])
          : undefined,
      ]);
    } catch {
      if (this.turn !== turn) return false;
      this.finishTurn('无法订阅本轮回复，消息尚未发送，请检查频道连接。');
      this.notify();
      throw new Error(this.state.detail);
    }
    if (this.turn !== turn || generation !== this.generation) return false;
    if (this.state.status !== 'online') {
      this.finishTurn('连接已变化，消息尚未发送。');
      this.notify();
      throw new Error(this.state.detail);
    }
    this.addLine(turn.id, 'user', guideForDisplay(text, this.controlToken));
    try {
      turn.submission = this.post('/api/chat', {
        ...this.target(),
        ...selection,
        message: text,
        request_id: turn.id,
        message_id: turn.id,
        async_mode: true,
      });
      const response = await turn.submission;
      if (['accepted', 'ok', 'duplicate'].includes(String(response.status))) return true;
      if (this.turn !== turn) return false;
    } catch {
      if (this.turn !== turn) return false;
      this.state.detail = '发送结果未确认，请先核对历史。不会自动重发。';
      this.stopped = true;
      this.notify();
      throw new Error(this.state.detail);
    }
    this.finishTurn('Anelf 未受理本轮消息，请检查频道设置。');
    this.notify();
    throw new Error(this.state.detail);
  }
  private finishTurn(detail = ''): void {
    if (this.turn) {
      const { session, id, runId, abort } = this.turn;
      const identity = { session, stopped: this.stopped };
      this.recentTurns.set('message:' + id, identity);
      if (runId) this.recentTurns.set('run:' + runId, identity);
      while (this.recentTurns.size > historyLimit * 2)
        this.recentTurns.delete(this.recentTurns.keys().next().value!);
      abort.abort();
    }
    this.turn = undefined;
    this.state.busy = false;
    this.state.draft = '';
    this.state.detail = detail;
  }
  /** Keep the session stream for passive replies. Only a confirmed subscription owns this turn. */
  private async subscribeTurn(turn: Turn, generation: number): Promise<void> {
    if (this.messageStreams === false) {
      turn.scope = 'session';
      return;
    }
    const signal = turn.abort.signal;
    const response = await this.openStream(signal, turn.id);
    if (signal.aborted || this.turn !== turn) {
      await response.body?.cancel();
      return;
    }
    if (response.headers.get('X-Anelf-Stream-Scope') !== 'message') {
      await response.body?.cancel();
      if (this.messageStreams) throw new Error('Missing message stream confirmation');
      this.messageStreams = false;
      turn.scope = 'session';
      return;
    }
    this.messageStreams = true;
    turn.scope = 'message';
    const lost = () => {
      if (this.turn !== turn || signal.aborted) return;
      this.stopped = true;
      turn.lost = true;
      this.state.draft = '';
      const warning = '本轮订阅已中断，执行结果未确认，请核对对话记录。';
      if (turn.runId) this.state.detail = warning;
      else this.finishTurn(warning);
      this.state.turnError = warning;
      this.notify();
      this.reconcileHistory(generation);
    };
    void consumeSse(response, signal, (data) => this.frame(data, generation, turn)).then(
      lost,
      lost,
    );
  }
  async stop(signal?: AbortSignal): Promise<void> {
    // Stopping local work while idle must not mute the next proactive message.
    if (!this.turn) return this.dismissReply();
    const session = this.state.session;
    this.bubble = undefined;
    const turn = this.turn;
    this.stopped = true;
    this.state.session = randomUUID();
    if (!turn.submission) {
      this.finishTurn('已取消发送');
      this.notify();
    }
    await this.controller.cancel(this.owner(), { session });
    if (this.turn !== turn) return;
    this.state.detail = '本地动作已停止，等待 Anelf 收束';
    this.notify();
    // A queued message is not stoppable until the server has accepted its POST.
    await turn.submission?.catch(() => {});
    if (this.turn !== turn) return;
    const result = await this.post(
      '/api/sessions/control',
      {
        ...this.target(),
        action: 'stop',
        ...(turn.runId
          ? { run_id: turn.runId }
          : turn.scope === 'message'
            ? { message_id: turn.id }
            : {}),
      },
      signal,
    );
    if (this.turn !== turn) return;
    if (result.status === 'idle') {
      this.finishTurn('已停止');
      delete this.state.turnError;
      this.notify();
    } else if (result.status === 'pending') {
      this.state.detail = 'Anelf 已接收停止请求，等待本轮结束';
      this.notify();
    } else if (result.status !== 'ok') throw new Error('Anelf 未确认停止，请重试');
  }
  private target() {
    return { user_id: this.config?.userId ?? '', session_id: this.config?.sessionId ?? '' };
  }
  private skillSelection(): { skills: string[] } {
    return { skills: [resolveSkillName(this.config?.skillName)] };
  }
  private endpoint(path: string): URL {
    if (!this.config) throw new Error('Anelf is not configured');
    return new URL(`${this.config.baseUrl.replace(/\/$/, '')}${path}`);
  }
  private headers(): Record<string, string> {
    return this.config?.token ? { Authorization: `Bearer ${this.config.token}` } : {};
  }
  private async post(
    path: string,
    body: object,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    const response = await this.fetcher(this.endpoint(path), {
      method: 'POST',
      redirect: 'error',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.any([
        this.abort?.signal ?? new AbortController().signal,
        AbortSignal.timeout(15000),
        ...(signal ? [signal] : []),
      ]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    return (await response.json()) as Record<string, unknown>;
  }
  private async openStream(signal: AbortSignal, messageId?: string): Promise<Response> {
    const url = this.endpoint('/api/chat/stream');
    url.search = new URLSearchParams({
      ...this.target(),
      ...(messageId ? { message_id: messageId } : {}),
    }).toString();
    const handshake = new AbortController();
    const timer = setTimeout(
      () => handshake.abort(new ConnectionFailure('连接超时（15 秒），请检查服务状态和网络')),
      15000,
    );
    const response = await this.fetcher(url, {
      headers: { ...this.headers(), Accept: 'text/event-stream' },
      redirect: 'error',
      signal: AbortSignal.any([signal, handshake.signal]),
    }).finally(() => clearTimeout(timer));
    try {
      if (messageId && response.status === 422 && !this.messageStreams) return response;
      checkStreamResponse(response);
      return response;
    } catch (error) {
      await response.body?.cancel();
      throw error;
    }
  }
  private reconcileHistory(generation: number): void {
    this.refreshing?.abort();
    const refresh = new AbortController();
    this.refreshing = refresh;
    void this.history(refresh.signal, generation)
      .catch(() => {
        if (!refresh.signal.aborted && generation === this.generation)
          this.state.detail = '历史暂时不可用，请稍后重连核对。';
      })
      .finally(() => {
        if (this.refreshing === refresh) this.refreshing = undefined;
        if (!refresh.signal.aborted && generation === this.generation) this.notify();
      });
  }
  private async history(signal: AbortSignal, generation: number): Promise<void> {
    const cursor = this.messageStreams ? historyCursor(this.state.messages) : undefined;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    const read = async (limit: number, after?: number): Promise<HistoryRow[]> => {
      deadline.throwIfAborted();
      const url = this.endpoint('/api/sessions/history');
      url.search = new URLSearchParams({
        ...this.target(),
        limit: String(limit),
        ...(after ? { after_id: String(after) } : {}),
      }).toString();
      const response = await this.fetcher(url, {
        headers: this.headers(),
        redirect: 'error',
        signal: deadline,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('History HTTP ' + response.status);
      }
      const data = (await response.json()) as { messages?: HistoryRow[] };
      if (!Array.isArray(data.messages)) throw new Error('Invalid history');
      return data.messages;
    };
    let rows = await read(cursor ? historyLimit : 50, cursor);
    // An ascending page can end before the present. The UI retains only the newest 100 rows.
    if (cursor && rows.length >= historyLimit) rows = await read(historyLimit);
    if (signal.aborted || generation !== this.generation) return;
    this.state.messages = mergeHistory(
      this.state.messages,
      rows,
      this.controlToken,
      (localId, historyId) => {
        if (this.bubble?.id === localId) this.bubble.target = historyId;
      },
    );
  }
  private async run(generation: number, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    let connected = false;
    while (!signal.aborted) {
      const session = new AbortController();
      const sessionSignal = AbortSignal.any([signal, session.signal]);
      let stream: Promise<never> | undefined;
      let retryMs = 0;
      try {
        if (connected) {
          this.state.status = 'reconnecting';
          this.state.detail = '正在自动重试，等待服务响应（最多 15 秒）；已执行动作不会重播';
          this.notify();
        }
        const response = await this.openStream(sessionSignal);
        stream = consumeSse(response, sessionSignal, (data) => this.frame(data, generation)).then(
          () => {
            throw new ConnectionFailure('频道事件流已关闭');
          },
        );
        this.state.status = 'syncing';
        this.state.detail = '';
        this.notify();
        const historyDetail = await Promise.race([
          stream,
          this.history(sessionSignal, generation).then(
            () => '',
            () => '历史暂时不可用，实时连接正常',
          ),
        ]);
        if (signal.aborted || generation !== this.generation) return;
        connected = true;
        this.state.status = 'online';
        if (this.state.busy && this.stopped)
          this.state.detail = '连接已恢复，本轮状态未确认；点击停止同步状态后可继续';
        else this.state.detail = historyDetail;
        this.context?.resume();
        this.notify();
        const started = Date.now();
        try {
          await stream;
        } finally {
          if (Date.now() - started > 30000) attempt = 0;
        }
      } catch (error) {
        if (signal.aborted || generation !== this.generation) return;
        this.context?.pause();
        delete this.state.context;
        if (this.turn?.scope === 'session') this.stopped = true;
        const failure = connectionFailure(error);
        if (!connected || !failure.retryable) {
          this.state.status = 'error';
          this.state.detail = `连接失败：${failure.message}`;
          this.notify();
          return;
        }
        retryMs = Math.min(30000, 500 * 2 ** Math.min(attempt++, 6)) + Math.random() * 250;
        this.state.status = 'reconnecting';
        this.state.detail = `连接已中断：${failure.message}；${Math.ceil(retryMs / 1000)} 秒后自动重试，已执行动作不会重播`;
        this.notify();
      } finally {
        session.abort();
        await stream?.catch(() => {});
      }
      await delay(retryMs, undefined, { signal }).catch(() => {});
    }
  }
  private frame(raw: string, generation: number, source?: Turn): void {
    if (generation !== this.generation) return;
    const turn = this.turn;
    if (source && source !== turn) return;
    if (!source && turn && turn.scope !== 'session' && !turn.lost) return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!frame || typeof frame.type !== 'string') return;
    if (typeof frame.session_id === 'string' && frame.session_id !== this.config?.sessionId) return;
    if (turn?.lost && (!turn.runId || frame.turn_id !== turn.runId)) return;
    if (turn?.runId && frame.turn_id && frame.turn_id !== turn.runId) return;
    if (turn && frame.message_id && frame.message_id !== turn.id) return;
    const runId = typeof frame.turn_id === 'string' ? frame.turn_id : '';
    const messageId = typeof frame.message_id === 'string' ? frame.message_id : '';
    if (runId.length > 1024 || messageId.length > 1024) return;
    if (turn && !source && runId && this.recentTurns.has('run:' + runId)) return;
    if (frame.type === 'resync') {
      if (!turn) this.reconcileHistory(generation);
      else {
        turn.gap = true;
        this.state.draft = '';
        this.state.detail = '部分过程消息缺失，正在等待最终回复。';
        this.notify();
      }
      return;
    }
    if (turn && runId && ['turn_started', 'delta', 'reply', 'turn_end'].includes(frame.type))
      turn.runId = runId;
    if (frame.type === 'reply' && typeof frame.content === 'string') {
      if (turn) {
        this.state.draft = '';
        delete turn.held;
      }
      this.reply(
        guideForDisplay(frame.content, this.controlToken),
        this.replyScope(messageId, runId),
      );
      return;
    }
    if (!turn) return;
    if (frame.type === 'delta' && !frame.reasoning && typeof frame.delta === 'string') {
      if (this.stopped || turn.gap) return;
      const { text, held } = displayDelta((turn.held ?? '') + frame.delta, this.controlToken);
      turn.held = held;
      if (!text) return;
      this.state.draft = (this.state.draft + text).slice(-16000);
      this.emit('draft', this.state.draft);
    } else if (frame.type === 'turn_end') {
      const interrupted = frame.reason === 'interrupted';
      const failed = !interrupted && (frame.reason === 'failed' || frame.error === true);
      this.finishTurn(interrupted ? 'Anelf 本轮已停止' : failed ? 'Anelf 本轮执行失败' : '');
      if (failed && !this.stopped)
        this.state.turnError = '本轮回复失败，请核对记录后再决定是否重试。';
      else delete this.state.turnError;
      this.notify();
      if (turn.gap || turn.lost) this.reconcileHistory(generation);
    }
  }
  private replyScope(messageId: string, runId: string): ReplyScope {
    if (this.turn) return { session: this.turn.session, stopped: this.stopped };
    const prior =
      this.recentTurns.get('message:' + messageId) ?? this.recentTurns.get('run:' + runId);
    if (prior) return prior;
    // Independent notifications may have identical text. Anonymous legacy replies stay
    // scoped to the current local session because there is no way to disambiguate a replay.
    if (runId) return { session: 'run:' + runId, stopped: false };
    if (messageId) return { session: 'message:' + messageId, stopped: false };
    return { session: this.state.session, stopped: this.stopped };
  }
  private reply(text: string, { session, stopped }: ReplyScope): void {
    const digest = createHash('sha256')
      .update(JSON.stringify([session, text]))
      .digest('hex')
      .slice(0, 24);
    const id = `reply-${digest}`;
    if (this.recentReplies.has(id)) return;
    this.recentReplies.add(id);
    if (this.recentReplies.size > historyLimit)
      this.recentReplies.delete(this.recentReplies.values().next().value!);
    this.addLine(id, 'assistant', text);
    if (stopped) return;
    try {
      const owner = this.owner();
      if (!this.controller.get(owner, id)) {
        void this.dismissReply();
        this.controller.submit(
          owner,
          {
            protocol: PROTOCOL,
            id,
            session: this.state.session,
            expiresAt: Date.now() + 60000,
            commands: [{ action: 'say', text: replyPreview(text), durationMs: 8000 }],
          },
          { replyId: id },
        );
        this.bubble = { owner, id, target: id };
      }
    } catch {
      this.state.detail = '回复气泡未显示，请在对话记录中查看';
    }
  }
  private addLine(id: string, role: string, text: string): void {
    if (!this.state.messages.some((line) => line.id === id))
      this.state.messages.push({ id, role, text });
    this.state.messages = this.state.messages.slice(-historyLimit);
    this.notify();
  }
}
