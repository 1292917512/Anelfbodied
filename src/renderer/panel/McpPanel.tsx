import { useEffect, useState } from 'react';
import { Icon } from '../components/Icon';

export function McpPanel({
  url,
  token,
  run,
}: {
  url: string;
  token: string;
  run(task: () => Promise<unknown>): void;
}) {
  const [reveal, setReveal] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const reset = () => {
      if (document.hidden) setReveal(false);
    };
    document.addEventListener('visibilitychange', reset);
    return () => document.removeEventListener('visibilitychange', reset);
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
        <input aria-label="本机 MCP 地址" readOnly value={`${url}/mcp`} />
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
          if (!e.currentTarget.open) setReveal(false);
        }}
      >
        <summary>连接详情</summary>
        <label>
          控制 Token
          <div className="secret">
            <input
              aria-label="控制 Token"
              type={reveal ? 'text' : 'password'}
              readOnly
              value={token}
            />
            <button aria-pressed={reveal} onClick={() => setReveal(!reveal)}>
              {reveal ? '隐藏' : '显示'}
            </button>
          </div>
        </label>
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
