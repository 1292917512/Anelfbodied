import { useEffect, useState } from 'react';
import type { Snapshot } from '../../../contracts/client';
import type { AccessReport } from '../contracts';
import { channelGuide, maskedToken } from '../guide';
import { resolveSkillName } from '../skill';

export function ChannelGuide({
  snapshot,
  active,
  ready,
  run,
}: {
  snapshot: Snapshot;
  active: boolean;
  ready: boolean;
  run(task: () => Promise<unknown>): void;
}) {
  const [includeToken, setIncludeToken] = useState(false);
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<{ report: AccessReport; time: Date }>();
  useEffect(() => {
    if (!active || !ready) setIncludeToken(false);
  }, [active, ready]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) setIncludeToken(false);
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  if (!active) return null;
  const report = ready ? check?.report : undefined;
  const skillName = resolveSkillName(snapshot.settings.skillName);
  const plain = channelGuide(skillName, { url: snapshot.apiUrl, token: '' });
  const masked = channelGuide(skillName, { url: snapshot.apiUrl, token: maskedToken });
  const start = snapshot.connection.messages.findLastIndex(
    (line) => line.role === 'user' && (line.text === plain || line.text === masked),
  );
  const following = start < 0 ? [] : snapshot.connection.messages.slice(start + 1);
  const nextUser = following.findIndex((line) => line.role === 'user');
  const replies = following
    .slice(0, nextUser < 0 ? undefined : nextUser)
    .filter((line) => line.role === 'assistant');
  const waiting = start >= 0 && nextUser < 0 && snapshot.connection.busy;
  return (
    <section className="channel-guide">
      <div className="access-heading">
        <strong>桌宠技能</strong> {skillName}
      </div>
      <div className="guide-actions">
        <button
          type="button"
          disabled={!ready || checking}
          aria-busy={checking}
          onClick={() => {
            setChecking(true);
            setCheck(undefined);
            run(async () => {
              try {
                setCheck({ report: await window.embodied.checkAccess(), time: new Date() });
              } finally {
                setChecking(false);
              }
            });
          }}
        >
          {checking ? '检查中…' : '检查接入'}
        </button>
        <button
          type="button"
          disabled={!ready || checking}
          onClick={() => {
            setIncludeToken(false);
            run(() =>
              window.embodied.sendGuide({
                includeToken,
                expectedRevision: snapshot.settingsRevision,
              }),
            );
          }}
        >
          让 AI 安装技能
        </button>
      </div>
      {check && report && (
        <p className="access-result" role="status" data-status={report.status}>
          <time dateTime={check.time.toISOString()}>
            上次检查 {check.time.toLocaleTimeString('zh-CN', { hour12: false })}
          </time>
          {report.server && <strong>{report.server} · </strong>}
          {report.message}
        </p>
      )}
      <p className="access-note">
        检查会读取一次技能并核对本机能力，Anelf 会计入技能使用次数。不会发送聊天或执行动作。
      </p>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={includeToken}
          disabled={!ready || checking}
          onChange={(event) => setIncludeToken(event.target.checked)}
        />
        仅本次安装附带桌宠控制 Token
      </label>
      {includeToken && (
        <p className="access-warning" role="alert">
          安装请求会将控制 Token 写入 {snapshot.settings.baseUrl} 的会话记录。请确认信任该服务。
        </p>
      )}
      <details>
        <summary>
          说明与安装进度{' '}
          {start >= 0 && (
            <span className="guide-status">
              · {waiting ? '等待结果' : replies.length ? '收到回复' : '暂无结果'}
            </span>
          )}
        </summary>
        <div className="guide-progress" role="status">
          {start >= 0 && (
            <p className="hint">
              {waiting
                ? '正在等待 Agent 回复安装结果。'
                : replies.length
                  ? 'Agent 回复'
                  : '请求已记录，尚未收到安装结果，请核对会话状态。'}
            </p>
          )}
          {replies.map((line) => (
            <p className="guide-reply" key={line.id}>
              {line.text}
            </p>
          ))}
        </div>
        <p className="hint">
          发往 {snapshot.settings.baseUrl}。
          {includeToken ? '控制 Token 仅在预览中隐藏。' : '不含控制 Token，可复用已有的 MCP 配置。'}
        </p>
        <pre className="guide-preview">{includeToken ? masked : plain}</pre>
      </details>
    </section>
  );
}
