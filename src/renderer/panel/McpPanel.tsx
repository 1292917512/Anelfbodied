import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon';

export function McpPanel({ url, run }: { url: string; run(task: () => Promise<unknown>): void }) {
  const [token, setToken] = useState('');
  const request = useRef(0);
  const conceal = () => {
    request.current++;
    setToken('');
  };
  const [copied, setCopied] = useState(false);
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
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <section className="mcp-view">
      <label>
        本机 MCP 地址
        <input
          aria-label="本机 MCP 地址"
          readOnly
          onClick={(event) => event.currentTarget.select()}
          value={`${url}/mcp`}
        />
      </label>
      <p className="hint">复制的配置包含控制凭据，请只粘贴到可信的 Agent 客户端。</p>
      <button
        className="primary"
        onClick={() =>
          run(async () => {
            await window.embodied.copyMcpConfiguration();
            setCopied(true);
          })
        }
      >
        <Icon name={copied ? 'check' : 'copy'} />
        {copied ? '已复制 MCP 配置' : '复制 MCP 配置'}
      </button>
      <details
        className="disclosure mcp-details"
        onToggle={(e) => {
          if (!e.currentTarget.open) conceal();
        }}
      >
        <summary>连接详情</summary>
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
        <p className="hint">Streamable HTTP，仅允许本机访问。配置含控制凭据。</p>
        <dl className="mcp-tools">
          <dt>pet_capabilities</dt>
          <dd>发现当前模型动作及行为映射。</dd>
          <dt>pet_execute / pet_cancel</dt>
          <dd>执行或取消动作，返回实际完成的结果。</dd>
          <dt>pet_state</dt>
          <dd>查询执行回执，查询不会重新播放动作。</dd>
        </dl>
        <p className="hint">HTTP 消息协议与 MCP 共用执行入口。附加业务工具由接入模块注册。</p>
      </details>
    </section>
  );
}
