import { useEffect, useState } from 'react';
import type { Snapshot } from '../../../contracts/client';
import type { ContextStatus } from '../../../contracts/channel';
import type { ConnectionOverview } from '../contracts';
import { ChannelGuide } from './ChannelGuide';
import { defaultSkillName } from '../skill';
import { canonicalAddress, fieldError } from '../fields';
import { Icon } from '../../../renderer/components/Icon';

const contextLabels: Record<ContextStatus, string> = {
  syncing: '正在同步',
  synced: '已同步',
  retrying: '状态同步暂时中断，正在重试',
  disabled: '频道未启用上下文注入',
  unsupported: '当前频道不支持状态同步',
  occupied: '会话已有其他上下文，请使用独立会话',
  unavailable: '状态未同步，聊天仍可使用',
};

export function ConnectionForm({
  snapshot,
  active,
  run,
}: {
  snapshot: Snapshot;
  active: boolean;
  run(task: () => Promise<unknown>): void;
}) {
  const [baseline, setBaseline] = useState({
    settings: snapshot.settings,
    revision: snapshot.settingsRevision,
  });
  const [form, setForm] = useState({ ...snapshot.settings, token: '' });
  const [sharingReset, setSharingReset] = useState(false);
  const [clearToken, setClearToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [issue, setIssue] = useState<ReturnType<typeof fieldError>>();
  const currentAddress = canonicalAddress(form.baseUrl);
  const differentHost = currentAddress !== baseline.settings.baseUrl;
  const hasToken = baseline.settings.hasToken && !differentHost;
  const recovery = baseline.settings.recovery;
  const needsToken = !differentHost && (recovery === 'locked' || recovery === 'temporary');
  const dirty = Boolean(
    form.token ||
    clearToken ||
    form.shareContext !== baseline.settings.shareContext ||
    form.autoConnect !== baseline.settings.autoConnect ||
    (['baseUrl', 'userId', 'sessionId', 'skillName'] as const).some(
      (key) => form[key] !== baseline.settings[key],
    ),
  );
  const conflict = baseline.revision !== snapshot.settingsRevision;
  const pending = submitting || snapshot.connectionUpdating;
  const status = snapshot.connection.status;
  const connected = status === 'online' && !dirty;
  const canCheck = connected && !pending && !conflict && !snapshot.connection.busy;
  const load = (state: Pick<ConnectionOverview, 'settings' | 'revision'>) => {
    setBaseline(state);
    setForm({ ...state.settings, token: '' });
    setClearToken(false);
    setSharingReset(false);
    setIssue(undefined);
    setSaved(true);
  };
  useEffect(() => {
    if (!dirty && conflict)
      load({ settings: snapshot.settings, revision: snapshot.settingsRevision });
  }, [dirty, conflict, snapshot.settingsRevision, snapshot.settings]);
  const update = (
    key: 'baseUrl' | 'token' | 'userId' | 'sessionId' | 'skillName',
    value: string,
  ) => {
    if (issue?.field === key) setIssue(undefined);
    if (key === 'token' || key === 'baseUrl') setClearToken(false);
    const changedAddress = key === 'baseUrl' && canonicalAddress(value) !== currentAddress;
    const changedTarget =
      changedAddress || ((key === 'userId' || key === 'sessionId') && form[key] !== value);
    if (changedTarget && form.shareContext) setSharingReset(true);
    setForm((previous) => ({
      ...previous,
      // A draft credential is scoped to the destination where it was entered.
      token: changedAddress ? '' : previous.token,
      [key]: value,
      shareContext: previous.shareContext && !changedTarget,
    }));
  };
  const fieldProps = (field: NonNullable<typeof issue>['field']) => ({
    name: field,
    'aria-invalid': issue?.field === field,
    'aria-describedby': issue?.field === field ? 'connection-input-error' : undefined,
  });
  const warning = issue && (
    <p id="connection-input-error" className="hint input-error" role="alert">
      {issue.message}
    </p>
  );
  const context = connected && !conflict && snapshot.connection.context;
  return (
    <section>
      {recovery && (
        <div className="connection-recovery" role="status">
          <strong>自动连接已暂停</strong>
          <p>
            {recovery === 'invalid'
              ? '原配置无法读取。请核对频道地址，保存时会在数据目录备份原文件。'
              : recovery === 'locked'
                ? '系统无法解密原 Token。请重新填写，或选择不使用 Token。'
                : '上次的 Token 仅在当次运行有效。请重新填写，或选择不使用 Token。'}
          </p>
        </div>
      )}
      {conflict && dirty && !submitting && (
        <div className="configuration-conflict" role="status">
          <p>连接配置已由其他入口更新，请载入最新配置后再编辑。</p>
          <button
            onClick={() =>
              load({ settings: snapshot.settings, revision: snapshot.settingsRevision })
            }
          >
            载入最新配置
          </button>
        </div>
      )}
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          const connect =
            (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') !== 'offline';
          if (pending || conflict || snapshot.connection.busy || connected) return;
          const problem =
            fieldError(form) ??
            (needsToken && !form.token && !clearToken
              ? { field: 'token' as const, message: '请重新填写 Token，或勾选「不使用 Token」。' }
              : undefined);
          setIssue(problem);
          if (problem) {
            const input = event.currentTarget.elements.namedItem(problem.field) as HTMLInputElement;
            const section = input.closest('details');
            if (section) section.open = true;
            input.focus({ preventScroll: true });
            requestAnimationFrame(() => input.scrollIntoView({ block: 'center' }));
            return;
          }
          setSubmitting(true);
          run(async () => {
            try {
              const { baseUrl, token, userId, sessionId, skillName } = form;
              const result = await window.embodied.configure({
                baseUrl: baseUrl.trim(),
                token,
                userId,
                sessionId,
                skillName,
                shareContext: form.shareContext,
                autoConnect: form.autoConnect,
                connect,
                clearToken,
                expectedRevision: baseline.revision,
              });
              load(result);
            } finally {
              setSubmitting(false);
            }
          });
        }}
      >
        <fieldset disabled={pending}>
          <label>
            频道地址
            <input
              aria-label="频道地址"
              {...fieldProps('baseUrl')}
              aria-describedby={
                issue?.field === 'baseUrl' ? 'connection-input-error' : 'address-hint'
              }
              spellCheck={false}
              autoComplete="off"
              value={form.baseUrl}
              onChange={(event) => update('baseUrl', event.target.value)}
              placeholder="https://agent.example.com"
              required
            />
          </label>
          {issue?.field === 'baseUrl' ? (
            warning
          ) : (
            <p id="address-hint" className="hint">
              {baseline.settings.hasToken && differentHost
                ? '地址已更改，原 Token 不会带到新频道。'
                : '用于收发对话，填写 Anelf 的 HTTP API 频道地址。'}
            </p>
          )}
          <label>
            API Token
            <input
              aria-label="API Token"
              {...fieldProps('token')}
              type="password"
              autoComplete="off"
              value={form.token}
              onChange={(event) => update('token', event.target.value)}
              placeholder={
                clearToken
                  ? '保存后清除，输入新值可替换'
                  : hasToken
                    ? '已保存，留空保留'
                    : '频道配置中的 api_token'
              }
            />
          </label>
          {issue?.field === 'token' && warning}
          {needsToken && (
            <label className="checkbox">
              <input
                type="checkbox"
                checked={clearToken}
                onChange={(event) => {
                  if (event.target.checked) update('token', '');
                  setClearToken(event.target.checked);
                }}
              />
              {recovery === 'locked' ? '不使用 Token 并移除原凭据' : '不使用 Token'}
            </label>
          )}
          <div className="context-choice">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.shareContext}
                aria-describedby="context-hint"
                onChange={(event) => {
                  const shareContext = event.currentTarget.checked;
                  setSharingReset(false);
                  setForm((previous) => ({ ...previous, shareContext }));
                }}
              />
              向 Agent 同步桌宠状态
            </label>
            {context && (
              <p className="context-state" data-status={context} role="status">
                {contextLabels[context]}
                {!['synced', 'syncing', 'retrying'].includes(context) && (
                  <button
                    type="button"
                    title="重新检查当前会话并同步桌宠状态"
                    onClick={() => run(() => window.embodied.retryContext(baseline.revision))}
                  >
                    重试同步
                  </button>
                )}
              </p>
            )}
          </div>
          <p className="hint" id="context-hint">
            {sharingReset && (
              <span className="context-reset" role="status">
                连接目标有变，请确认后重新勾选同步。
              </span>
            )}
            共享形象能力、可见性、动作及近 15 秒的交互。
          </p>
          <details className="disclosure connection-advanced">
            <summary>
              更多选项 <small>会话 · 技能 · 启动 · 凭据</small>
            </summary>
            <div className="form-row">
              <label>
                用户标识
                <input
                  aria-label="用户标识"
                  {...fieldProps('userId')}
                  spellCheck={false}
                  value={form.userId}
                  onChange={(event) => update('userId', event.target.value)}
                  required
                />
              </label>
              <label>
                会话标识
                <input
                  aria-label="会话标识"
                  {...fieldProps('sessionId')}
                  spellCheck={false}
                  value={form.sessionId}
                  onChange={(event) => update('sessionId', event.target.value)}
                  required
                />
              </label>
            </div>
            {(issue?.field === 'userId' || issue?.field === 'sessionId') && warning}
            <label>
              技能名称
              <input
                aria-label="技能名称"
                {...fieldProps('skillName')}
                value={form.skillName}
                onChange={(event) => update('skillName', event.target.value)}
                placeholder={defaultSkillName}
                maxLength={64}
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            {issue?.field === 'skillName' ? (
              warning
            ) : (
              <p className="hint">留空使用 {defaultSkillName}。</p>
            )}
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.autoConnect}
                onChange={(event) => setForm({ ...form, autoConnect: event.target.checked })}
              />
              启动时自动连接频道
            </label>
            <p className="hint">关闭后仍可从面板或 MCP 连接此频道。</p>
            {hasToken && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={clearToken}
                  onChange={(event) => {
                    if (event.target.checked) update('token', '');
                    setClearToken(event.target.checked);
                  }}
                />
                清除已保存的 Token
              </label>
            )}
            <p className="hint">
              Token {snapshot.secureStorage ? '由系统加密保存' : '仅保留在本次运行内'}。
            </p>
          </details>
        </fieldset>
        {!pending && !connected && (saved || dirty) && (
          <p className="hint connection-change" role="status">
            {dirty ? '有未保存的修改' : '配置已保存'}
            {dirty && !conflict && (
              <button type="button" onClick={() => load(baseline)}>
                还原修改
              </button>
            )}
          </p>
        )}
        {snapshot.connection.busy && (
          <p className="hint">回复进行中，请先停止当前会话再修改连接。</p>
        )}
        <div className="button-row">
          {connected && !pending && !conflict ? (
            <button
              type="button"
              className="primary open-conversation"
              onClick={() => window.embodied.showPanel('history')}
            >
              前往对话 <Icon name="right" />
            </button>
          ) : (
            <button
              className="primary connection-submit"
              type="submit"
              aria-busy={pending}
              disabled={pending || snapshot.connection.busy || conflict || connected}
            >
              {pending
                ? status === 'syncing'
                  ? '正在同步…'
                  : '正在连接…'
                : !dirty && (status === 'error' || status === 'reconnecting')
                  ? '重试连接'
                  : '保存并连接'}
            </button>
          )}
          {!pending && !form.autoConnect && dirty && ['offline', 'error'].includes(status) ? (
            <button type="submit" value="offline" disabled={snapshot.connection.busy || conflict}>
              只保存
            </button>
          ) : (
            <button
              type="button"
              disabled={!pending && ['offline', 'error'].includes(status)}
              onClick={() => run(() => window.embodied.disconnect())}
            >
              {pending
                ? '取消连接'
                : status === 'reconnecting' || status === 'syncing'
                  ? '停止重连'
                  : '断开'}
            </button>
          )}
        </div>
      </form>
      {/* Preserve the last explicit check across tab changes, never across targets or turns. */}
      <ChannelGuide
        key={[
          snapshot.settingsRevision,
          snapshot.model?.revision,
          snapshot.connection.session,
          canCheck,
        ].join('/')}
        active={active}
        ready={canCheck}
        snapshot={snapshot}
        run={run}
      />
    </section>
  );
}
