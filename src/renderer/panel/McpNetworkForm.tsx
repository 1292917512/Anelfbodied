import { useEffect, useState, type ReactNode } from 'react';
import type { AccessState, LanSettings } from '../../contracts/mcp-access';
import { lanPort, privateIpv4 } from '../../shared/mcp-network';
import { Icon } from '../components/Icon';

interface Props {
  access: AccessState;
  open: boolean;
  pending: boolean;
  enabling: boolean;
  refresh(): void;
  enable(settings: LanSettings): void;
  children?: ReactNode;
}

export function McpNetworkForm({
  access,
  open,
  pending,
  enabling,
  refresh,
  enable,
  children,
}: Props) {
  const { lan, interfaces: networks, transport } = access;
  const [host, setHost] = useState(lan?.host ?? networks[0] ?? '');
  const [port, setPort] = useState(String(lan?.port ?? lanPort.default));
  const [peer, setPeer] = useState(lan?.peer ?? '');
  const [trusted, setTrusted] = useState(false);
  const selected = networks.includes(host) ? host : '';
  const target = { host: selected, port: Number(port), peer: peer.trim() || undefined };
  const peerInvalid = !!target.peer && !privateIpv4(target.peer);
  const portInvalid =
    !Number.isInteger(target.port) || target.port < lanPort.min || target.port > lanPort.max;
  const valid = privateIpv4(selected) && !peerInvalid && !portInvalid;

  useEffect(() => {
    if (!open || !selected) setTrusted(false);
  }, [open, selected]);
  return (
    <>
      <div className="mcp-network-line">
        <span>选择两台电脑可互通的内网或 VPN</span>
        <button
          disabled={pending}
          className="icon-button"
          aria-label="刷新本机网络"
          title="刷新本机网络"
          onClick={() => {
            setTrusted(false);
            refresh();
          }}
        >
          <Icon name="reset" />
        </button>
      </div>
      <fieldset disabled={pending} onChange={() => setTrusted(false)}>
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
          disabled={pending || !valid || transport === 'incomplete'}
          checked={trusted}
          onChange={(event) => setTrusted(event.target.checked)}
        />
        我信任此网络，允许 Agent 管理桌宠
      </label>
      <div className="mcp-actions">
        <button
          className="primary"
          disabled={pending || !valid || !trusted || transport === 'incomplete'}
          onClick={() => enable(target)}
        >
          <Icon name="copy" />
          {enabling ? '正在开启…' : '开启并复制局域网地址'}
        </button>

        {children}
      </div>
    </>
  );
}
