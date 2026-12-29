import { useEffect, useState } from 'react';
import type { Snapshot } from '../../../contracts/client';
import type { ContextStatus } from '../../../contracts/channel';
import type { ConnectionOverview } from '../contracts';
import { ChannelGuide } from './ChannelGuide';
import { defaultSkillName } from '../skill';
import { validChannelAddress } from '../address';

const contextLabels: Record<ContextStatus, string> = {
  syncing: '正在同步',
  synced: '已同步',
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
  const [clearToken, setClearToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [invalidUrl, setInvalidUrl] = useState(false);
  const dirty = Boolean(
    form.token ||
    clearToken ||
    form.shareContext !== baseline.settings.shareContext ||
    (['baseUrl', 'userId', 'sessionId', 'skillName'] as const).some(
      (key) => form[key] !== baseline.settings[key],
    ),
  );
  const conflict = baseline.revision !== snapshot.settingsRevision;
  const pending = submitting || snapshot.connectionUpdating;
  const status = snapshot.connection.status;
  const connected = status === 'online' && !dirty;
  const load = (state: Pick<ConnectionOverview, 'settings' | 'revision'>) => {
    setBaseline(state);
    setForm({ ...state.settings, token: '' });
    setClearToken(false);
    setInvalidUrl(false);
    setSaved(true);
  };
  useEffect(() => {
    if (!dirty && conflict)
      load({ settings: snapshot.settings, revision: snapshot.settingsRevision });
  }, [dirty, conflict, snapshot.settingsRevision, snapshot.settings]);
  const update = (key: 'baseUrl' | 'token' | 'userId' | 'sessionId' | 'skillName', value: string) =>
    setForm((previous) => ({
      ...previous,
      [key]: value,
      shareContext: key === 'token' || key === 'skillName' ? previous.shareContext : false,
    }));
  const context = connected && !conflict && snapshot.connection.context;
  return (
    <section>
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
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (!validChannelAddress(form.baseUrl.trim())) {
            setInvalidUrl(true);
            event.currentTarget.querySelector<HTMLInputElement>('[name="baseUrl"]')?.focus();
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
              name="baseUrl"
              aria-invalid={invalidUrl}
              aria-describedby="address-hint"
              value={form.baseUrl}
              onChange={(event) => {
                setInvalidUrl(false);
                update('baseUrl', event.target.value);
              }}
              placeholder="https://agent.example.com"
              required
            />
          </label>
          {invalidUrl ? (
            <p id="address-hint" role="alert" className="hint" style={{ color: 'var(--red)' }}>
              请输入完整的频道地址，例如 http://127.0.0.1:8091。请去掉用户名、密码和查询参数。
            </p>
          ) : (
            <p id="address-hint" className="hint">
              请填写 Anelf 的 HTTP API 频道地址。
            </p>
          )}
          <label>
            API Token
            <input
              aria-label="API Token"
              type="password"
              autoComplete="off"
              value={form.token}
              onChange={(event) => update('token', event.target.value)}
              placeholder={
                snapshot.settings.hasToken ? '已保存，留空保留' : '频道配置中的 api_token'
              }
            />
          </label>
          <div className="context-choice">
            <label className="checkbox">
              <input
                type="checkbox"
                checked={form.shareContext}
                aria-describedby="context-hint"
                onChange={(event) => {
                  const shareContext = event.currentTarget.checked;
                  setForm((previous) => ({ ...previous, shareContext }));
                }}
              />
              向 Agent 同步桌宠状态
            </label>
            {context && (
              <p className="context-state" data-status={context} role="status">
                {contextLabels[context]}
              </p>
            )}
          </div>
          <p className="hint" id="context-hint">
            共享形象能力、可见性、动作及近 15 秒的交互。
          </p>
          <details className="disclosure connection-advanced">
            <summary>
              更多选项 <small>会话 · 技能 · 凭据</small>
            </summary>
            {snapshot.settings.hasToken && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={clearToken}
                  onChange={(event) => setClearToken(event.target.checked)}
                />
                清除已保存的 Token
              </label>
            )}
            <div className="form-row">
              <label>
                用户标识
                <input
                  aria-label="用户标识"
                  value={form.userId}
                  onChange={(event) => update('userId', event.target.value)}
                  required
                />
              </label>
              <label>
                会话标识
                <input
                  aria-label="会话标识"
                  value={form.sessionId}
                  onChange={(event) => update('sessionId', event.target.value)}
                  required
                />
              </label>
            </div>
            <label>
              技能名称
              <input
                aria-label="技能名称"
                value={form.skillName}
                onChange={(event) => update('skillName', event.target.value)}
                placeholder={defaultSkillName}
                maxLength={64}
                pattern="\s*(?:[a-z0-9_](?:[a-z0-9_\-]*[a-z0-9_])?)?\s*"
                autoCapitalize="none"
                spellCheck={false}
              />
            </label>
            <p className="hint">留空使用 {defaultSkillName}。</p>
            <p className="hint">
              Token {snapshot.secureStorage ? '由系统加密保存' : '仅保留在本次运行内'}。
            </p>
          </details>
        </fieldset>
        {!pending && !connected && (saved || dirty) && (
          <p className="hint" role="status">
            {dirty ? '有未保存的修改' : '配置已保存'}
          </p>
        )}
        {snapshot.connection.busy && (
          <p className="hint">回复进行中，请先停止当前会话再修改连接。</p>
        )}
        <div className="button-row">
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
              : connected
                ? '已连接'
                : !dirty && (status === 'error' || status === 'reconnecting')
                  ? '重试连接'
                  : '保存并连接'}
          </button>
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
        </div>
      </form>
      {active && (
        <ChannelGuide
          key={snapshot.settingsRevision}
          snapshot={snapshot}
          blocked={pending || dirty || conflict}
          run={run}
        />
      )}
    </section>
  );
}
