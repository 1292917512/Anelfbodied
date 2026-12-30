import { useEffect, useState } from 'react';
import type { AccessRequest, AccessState } from '../../contracts/mcp-access';
import { lanPort, privateIpv4 } from '../../shared/mcp-network';
import { Icon } from '../components/Icon';

interface Props {
  access: AccessState;
  run(task: () => Promise<unknown>): void;
}

export function McpLinks({ access, run }: Props) {
  const { lan, localIssued, transport } = access;
  const [networks, setNetworks] = useState(access.interfaces);
  const [host, setHost] = useState(lan?.host ?? access.interfaces[0] ?? '');
  const [port, setPort] = useState(String(lan?.port ?? lanPort.default));
  const [peer, setPeer] = useState(lan?.peer ?? '');
  const [trusted, setTrusted] = useState(false);
  const [pending, setPending] = useState<AccessRequest['action']>();
  const [copied, setCopied] = useState<'local' | 'lan'>();
  const [confirm, setConfirm] = useState<'local' | 'lan'>();
  const [message, setMessage] = useState('');
  const selected = networks.includes(host) ? host : '';
  const target = { host: selected, port: Number(port), peer: peer.trim() || undefined };
  const peerInvalid = !!target.peer && !privateIpv4(target.peer);
  const portInvalid =
    !Number.isInteger(target.port) || target.port < lanPort.min || target.port > lanPort.max;
  const valid = privateIpv4(selected) && !peerInvalid && !portInvalid;

  useEffect(() => {
    setConfirm(undefined);
    setTrusted(false);
    setNetworks(access.interfaces);
    if (lan) {
      setHost(lan.host);
      setPort(String(lan.port));
      setPeer(lan.peer ?? '');
    }
  }, [access.revision]);
  useEffect(() => {
    if (!message && !copied) return;
    const timer = setTimeout(() => {
      setMessage('');
      setCopied(undefined);
    }, 3000);
    return () => clearTimeout(timer);
  }, [message, copied]);

  function request(action: AccessRequest['action']) {
    if (pending) return;
    setPending(action);
    setConfirm(undefined);
    setCopied(undefined);
    setMessage('');
    run(async () => {
      try {
        const state = await window.embodied.mcpAccess({
          action,
          expectedRevision: access.revision,
          ...(action === 'enable_lan' && valid ? { lan: target } : {}),
        });
        if (action === 'refresh') {
          setNetworks(state.interfaces);
          if (!state.interfaces.includes(host)) setHost('');
          setTrusted(false);
          setMessage('已刷新本机网络');
        } else if (action === 'revoke_local' || action === 'disable_lan') {
          setMessage(action === 'revoke_local' ? '已撤销本机地址' : '已关闭局域网，原地址已失效');
        } else setCopied(action === 'copy_local' ? 'local' : 'lan');
      } finally {
        setPending(undefined);
      }
    });
  }

  const revoke = (scope: 'local' | 'lan') => {
    const local = scope === 'local';
    if (confirm !== scope)
      return (
        <button disabled={!!pending} className="link-revoke" onClick={() => setConfirm(scope)}>
          {local ? '撤销本机地址' : '关闭局域网'}
        </button>
      );
    return (
      <div className="mcp-confirm" role="group" aria-label={local ? '撤销本机地址' : '关闭局域网'}>
        <p>使用此地址的 Agent 将立即断开，原地址会失效。</p>
        <div className="button-row">
          <button onClick={() => setConfirm(undefined)}>取消</button>
          <button
            className="link-revoke"
            onClick={() => request(local ? 'revoke_local' : 'disable_lan')}
          >
            {local ? '确认撤销' : '确认关闭'}
          </button>
        </div>
      </div>
    );
  };
  return (
    <section className="mcp-links" aria-label="Agent 接入">
      <header>
        <h3>Agent 接入</h3>
        <small>Streamable HTTP</small>
      </header>
      <p className="hint">
        把专用地址填入 Agent 的 MCP 设置，即可管理桌宠。无需先连频道，Agent 也能配置对话连接。
      </p>
      <div className="mcp-actions">
        <button disabled={!!pending} className="primary" onClick={() => request('copy_local')}>
          <Icon name={copied === 'local' ? 'check' : 'copy'} />
          {copied === 'local' ? '已复制本机地址' : '复制本机接入地址'}
        </button>
        {localIssued && revoke('local')}
      </div>
      <p className="hint mcp-privacy">地址含控制权限，请勿粘贴到聊天或公开分享。</p>
      {access.localSessions > 0 && (
        <p className="mcp-feedback" role="status" title="会话在客户端结束或闲置超时后释放">
          本机地址已建立 {access.localSessions} 个 MCP 会话
        </p>
      )}
      {access.notice && (
        <p className="connection-recovery" role="alert">
          {access.notice}
        </p>
      )}
      <span className={message ? 'mcp-feedback' : 'sr-only'} role="status">
        {message ||
          (copied === 'local' ? '已复制本机地址' : copied === 'lan' ? '已复制局域网地址' : '')}
      </span>
      <details
        className="disclosure mcp-lan"
        onToggle={(event) => {
          if (!event.currentTarget.open) {
            setTrusted(false);
            setConfirm(undefined);
          }
        }}
      >
        <summary>
          另一台电脑
          <small data-active={!!lan?.active}>
            {lan?.active
              ? lan.sessions > 0
                ? `局域网 · ${lan.sessions} 个会话`
                : '局域网已开启'
              : lan
                ? '需要处理'
                : '局域网已关闭'}
          </small>
        </summary>
        {lan?.active ? (
          <div className="mcp-live">
            <strong>
              {lan.secure ? 'HTTPS' : 'HTTP'} · {lan.host}:{lan.port}
            </strong>
            <p className="hint">
              {lan.peer ? '仅允许 ' + lan.peer + ' 访问。' : '允许持有地址的内网设备访问。'}
              关闭后可更换网络和端口。
            </p>
            <div className="mcp-actions">
              <button className="primary" disabled={!!pending} onClick={() => request('copy_lan')}>
                <Icon name={copied === 'lan' ? 'check' : 'copy'} />
                {copied === 'lan' ? '已复制局域网地址' : '复制局域网地址'}
              </button>
              {revoke('lan')}
            </div>
          </div>
        ) : (
          <>
            {lan?.issue && (
              <p className="connection-recovery" role="alert">
                {lan.issue}
              </p>
            )}
            <div className="mcp-network-line">
              <span>选择两台电脑可互通的内网或 VPN</span>
              <button
                disabled={!!pending}
                className="icon-button"
                aria-label="刷新本机网络"
                title="刷新本机网络"
                onClick={() => request('refresh')}
              >
                <Icon name="reset" />
              </button>
            </div>
            <fieldset disabled={!!pending} onChange={() => setTrusted(false)}>
              <div className="mcp-network">
                <label>
                  本机地址
                  <select
                    aria-label="局域网本机地址"
                    value={selected}
                    onChange={(event) => setHost(event.target.value)}
                  >
                    <option disabled value="">
                      {networks.length ? '请选择地址' : '无可用内网'}
                    </option>
                    {networks.map((ip) => (
                      <option value={ip} key={ip}>
                        {ip}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  端口
                  <input
                    type="number"
                    min={lanPort.min}
                    max={lanPort.max}
                    aria-label="局域网端口"
                    value={port}
                    aria-invalid={portInvalid}
                    onChange={(event) => setPort(event.target.value)}
                  />
                </label>
              </div>
              {portInvalid && (
                <p className="mcp-issue">
                  端口范围为 {lanPort.min} 至 {lanPort.max}
                </p>
              )}
              <label>
                仅允许此电脑访问（选填）
                <input
                  placeholder="另一台电脑的内网 IPv4 地址"
                  autoComplete="off"
                  spellCheck={false}
                  value={peer}
                  aria-invalid={peerInvalid}
                  onChange={(event) => setPeer(event.target.value)}
                />
              </label>
              {peerInvalid && <p className="mcp-issue">请填写内网或 VPN 的 IPv4 地址</p>}
            </fieldset>
            <p className="hint">
              {transport === 'incomplete'
                ? 'HTTPS 配置不完整，请检查证书和私钥。'
                : transport === 'https'
                  ? '已配置 HTTPS。请确保另一台电脑信任此证书。'
                  : 'HTTP 未加密，仅用于可信内网或加密 VPN。'}
              开启后重启应用仍有效。
            </p>
            <label className="checkbox">
              <input
                type="checkbox"
                disabled={!!pending || !valid || transport === 'incomplete'}
                checked={trusted}
                onChange={(event) => setTrusted(event.target.checked)}
              />
              我信任此网络，允许 Agent 管理桌宠
            </label>
            <div className="mcp-actions">
              <button
                className="primary"
                disabled={!!pending || !valid || !trusted || transport === 'incomplete'}
                onClick={() => request('enable_lan')}
              >
                <Icon name="copy" />
                {pending === 'enable_lan' ? '正在开启…' : '开启并复制局域网地址'}
              </button>
              {lan && revoke('lan')}
            </div>
          </>
        )}
      </details>
    </section>
  );
}
