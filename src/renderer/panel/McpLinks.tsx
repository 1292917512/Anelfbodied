import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AccessRequest, AccessState, LanSettings } from '../../contracts/mcp-access';
import { Icon } from '../components/Icon';
import { McpNetworkForm } from './McpNetworkForm';

export type CopyTarget = 'local' | 'lan' | 'manual';
interface Props {
  access: AccessState;
  run(task: () => Promise<unknown>): void;
  copied?: CopyTarget;
  onCopy(target?: CopyTarget): void;
}

export function McpLinks({ access, run, copied, onCopy }: Props) {
  const { lan, localIssued } = access;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<AccessRequest['action']>();
  const [confirm, setConfirm] = useState<'local' | 'lan'>();
  const [message, setMessage] = useState('');
  const localRevoke = useRef<HTMLButtonElement>(null);
  const lanRevoke = useRef<HTMLButtonElement>(null);
  const copyLocal = useRef<HTMLButtonElement>(null);
  const copyLan = useRef<HTMLButtonElement>(null);
  const network = useRef<HTMLElement>(null);
  const focusAfter = useRef<RefObject<HTMLElement | null> | null>(null);
  useLayoutEffect(() => {
    if (pending || confirm || !focusAfter.current) return;
    // A focus request before React re-enables the button is silently ignored.
    if (document.activeElement === document.body) focusAfter.current.current?.focus();
    focusAfter.current = null;
  }, [pending, confirm, localIssued, lan?.active]);
  useEffect(() => {
    setConfirm(undefined);
  }, [access.revision]);
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(''), 3000);
    return () => clearTimeout(timer);
  }, [message]);

  function request(action: AccessRequest['action'], settings?: LanSettings) {
    if (pending) return;
    setPending(action);
    setConfirm(undefined);
    onCopy();
    setMessage('');
    run(async () => {
      try {
        await window.embodied.mcpAccess({
          action,
          expectedRevision: access.revision,
          ...(settings ? { lan: settings } : {}),
        });
        if (action === 'refresh') setMessage('已刷新本机网络');
        else if (action === 'retry_save') setMessage('撤销操作已保存');
        else if (action === 'revoke_local' || action === 'disable_lan') {
          const local = action === 'revoke_local';
          setMessage(local ? '已撤销本机地址' : '已关闭局域网，原地址已失效');
          focusAfter.current = local ? copyLocal : network;
        } else {
          focusAfter.current = action === 'copy_local' ? copyLocal : copyLan;
          onCopy(action === 'copy_local' ? 'local' : 'lan');
        }
      } finally {
        setPending(undefined);
      }
    });
  }

  const revoke = (scope: 'local' | 'lan') => {
    const local = scope === 'local';
    const trigger = local ? localRevoke : lanRevoke;
    const cancel = () => {
      focusAfter.current = trigger;
      setConfirm(undefined);
    };
    if (confirm !== scope)
      return (
        <button
          ref={trigger}
          disabled={!!pending}
          className="link-revoke"
          onClick={() => setConfirm(scope)}
        >
          {local ? '撤销本机地址' : '关闭局域网'}
        </button>
      );
    return (
      <div
        className="mcp-confirm"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            cancel();
          }
        }}
        role="group"
        aria-label={local ? '撤销本机地址' : '关闭局域网'}
      >
        <p>使用此地址的 Agent 将立即断开，原地址会失效。</p>
        <div className="button-row">
          <button autoFocus onClick={cancel}>
            取消
          </button>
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
        <button
          ref={copyLocal}
          disabled={!!pending}
          className="primary"
          onClick={() => request('copy_local')}
        >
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
        <div className="connection-recovery" role="alert">
          <p>{access.notice}</p>
          {access.unsaved && (
            <button disabled={!!pending} onClick={() => request('retry_save')}>
              重新保存撤销操作
            </button>
          )}
        </div>
      )}
      <span className={message ? 'mcp-feedback' : 'sr-only'} role="status">
        {message ||
          (copied === 'local' ? '已复制本机地址' : copied === 'lan' ? '已复制局域网地址' : '')}
      </span>
      <details
        className="disclosure mcp-lan"
        onToggle={(event) => {
          setOpen(event.currentTarget.open);
          if (!event.currentTarget.open) setConfirm(undefined);
        }}
      >
        <summary ref={network}>
          另一台电脑
          <small data-active={!!lan?.active && !lan.issue}>
            {lan?.issue
              ? '需要处理'
              : lan?.active
                ? lan.sessions > 0
                  ? `局域网 · ${lan.sessions} 个会话`
                  : '局域网已开启'
                : lan
                  ? '需要处理'
                  : '局域网已关闭'}
          </small>
        </summary>
        {lan?.issue && (
          <div className="connection-recovery" role="alert">
            <p>{lan.issue}</p>
            {lan.active && (
              <button disabled={!!pending} onClick={() => request('refresh')}>
                刷新本机网络
              </button>
            )}
          </div>
        )}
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
              <button
                ref={copyLan}
                className="primary"
                disabled={!!pending || !!lan.issue}
                onClick={() => request('copy_lan')}
              >
                <Icon name={copied === 'lan' ? 'check' : 'copy'} />
                {copied === 'lan' ? '已复制局域网地址' : '复制局域网地址'}
              </button>
              {revoke('lan')}
            </div>
          </div>
        ) : (
          <McpNetworkForm
            key={lan ? [lan.host, lan.port, lan.peer].join('/') : 'new'}
            access={access}
            open={open}
            pending={!!pending}
            enabling={pending === 'enable_lan'}
            refresh={() => request('refresh')}
            enable={(settings) => request('enable_lan', settings)}
          >
            {lan && revoke('lan')}
          </McpNetworkForm>
        )}
      </details>
    </section>
  );
}
