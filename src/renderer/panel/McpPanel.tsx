import { useEffect, useRef, useState } from 'react';
import type { AccessState } from '../../contracts/mcp-access';
import { McpLinks, type CopyTarget } from './McpLinks';
import { Icon } from '../components/Icon';

export function McpPanel({
  url,
  access,
  showManual,
  run,
}: {
  url: string;
  access: AccessState;
  showManual: boolean;
  run(task: () => Promise<unknown>): void;
}) {
  const [token, setToken] = useState('');
  const request = useRef(0);
  const conceal = () => {
    request.current++;
    setToken('');
  };
  const [target, setCopied] = useState<CopyTarget>();
  const copied = target === 'manual';
  useEffect(() => {
    const reset = () => {
      if (document.hidden) conceal();
    };
    document.addEventListener('visibilitychange', reset);
    window.addEventListener('blur', conceal);
    return () => {
      request.current++;
      document.removeEventListener('visibilitychange', reset);
      window.removeEventListener('blur', conceal);
    };
  }, []);
  useEffect(() => {
    if (!target) return;
    const timer = setTimeout(() => setCopied(undefined), 2500);
    return () => clearTimeout(timer);
  }, [target]);
  return (
    <section className="mcp-view">
      <McpLinks access={access} run={run} copied={target} onCopy={setCopied} />
      <details
        className="disclosure mcp-details"
        open={showManual}
        onToggle={(e) => {
          if (!e.currentTarget.open) conceal();
        }}
      >
        <summary>
          本机手动配置 <small>使用请求头</small>
        </summary>
        <label>
          本机 MCP 地址
          <input
            aria-label="本机 MCP 地址"
            readOnly
            onClick={(event) => event.currentTarget.select()}
            value={`${url}/mcp`}
          />
        </label>
        <p className="hint">此地址需要 Authorization 请求头。配置含控制凭据，请妥善保管。</p>
        <button
          className="primary"
          onClick={() =>
            run(async () => {
              setCopied(undefined);
              await window.embodied.copyMcpConfiguration();
              setCopied('manual');
            })
          }
        >
          <Icon name={copied ? 'check' : 'copy'} />
          {copied ? '已复制 MCP 配置' : '复制 MCP 配置'}
        </button>

        <div className="token-control">
          <label htmlFor="local-mcp-token">控制 Token</label>
          <div className="secret">
            <input
              id="local-mcp-token"
              type={token ? 'text' : 'password'}
              placeholder="仅在点击显示后读取"
              autoComplete="off"
              readOnly
              onClick={(event) => event.currentTarget.select()}
              value={token}
            />
            <button
              aria-pressed={!!token}
              onClick={() => {
                if (token) return conceal();
                const version = ++request.current;
                run(async () => {
                  const value = await window.embodied.revealMcpToken();
                  if (version === request.current && !document.hidden) setToken(value);
                });
              }}
            >
              {token ? '隐藏' : '显示'}
            </button>
          </div>
        </div>
        <p className="hint">本机地址与控制 Token 配套使用。撤销专用地址不会停用此配置。</p>
        <dl className="mcp-tools">
          <dt>pet_desktop_state / pet_configure_desktop</dt>
          <dd>查看和修改形象、大小、声音及行为。</dd>
          <dt>pet_configure_connection</dt>
          <dd>配置对话频道、用户、会话及启动偏好。</dd>
          <dt>pet_capabilities</dt>
          <dd>发现当前模型动作及行为映射。</dd>
          <dt>pet_execute / pet_cancel</dt>
          <dd>执行或取消动作，返回实际完成的结果。</dd>
          <dt>pet_state</dt>
          <dd>查询执行回执，查询不会重新播放动作。</dd>
        </dl>
        <p className="hint">本机 HTTP 消息协议使用相同的控制 Token。</p>
      </details>
    </section>
  );
}
