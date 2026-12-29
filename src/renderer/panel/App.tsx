import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Snapshot, PanelView } from '../../contracts/client';
import { SettingsPanel } from './SettingsPanel';
import { Receipts } from './Receipts';
import { Icon } from '../components/Icon';
import { AppearancePanel } from './AppearancePanel';
import { applicationIcon } from '../../skins/builtin';
import { productName } from '../../shared/product';
import { connectionLabels } from '../connection-state';
import { ConnectionStatus } from './ConnectionStatus';

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [view, setView] = useState<PanelView>('settings');
  const [error, setError] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const followLatest = useRef(true);
  const lastMessage = snapshot?.connection.messages.at(-1);
  useLayoutEffect(() => {
    if (view !== 'history') {
      followLatest.current = true;
      return;
    }
    const host = scroll.current;
    if (host && followLatest.current) host.scrollTop = host.scrollHeight;
  }, [view, lastMessage?.id, lastMessage?.text, snapshot?.connection.messages.length]);
  useEffect(() => {
    void window.embodied
      .snapshot()
      .then(setSnapshot)
      .catch((error) => setError(String(error)));
    const off = window.embodied.onState(setSnapshot);
    const offView = window.embodied.onView((next) => {
      if (next === 'history') {
        followLatest.current = true;
        const host = scroll.current;
        if (host) host.scrollTop = host.scrollHeight;
      }
      setView(next);
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented)
        window.embodied.hidePanel();
    };
    window.addEventListener('keydown', escape);
    return () => {
      off();
      offView();
      window.removeEventListener('keydown', escape);
    };
  }, []);
  const run = (task: () => Promise<unknown>) => {
    setError('');
    void task().catch((error) =>
      setError(
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(error),
      ),
    );
  };
  if (!snapshot) return <main className="floating-shell loading">{error || '正在唤醒…'}</main>;
  return (
    <div className="floating-shell">
      <header className="float-header">
        <div className="companion-identity">
          <span className="header-skin">
            <img src={`./${applicationIcon}`} alt="" />
          </span>
          <div>
            <strong>{productName}</strong>
            <span className={`connection ${snapshot.connection.status}`}>
              <i />
              {connectionLabels[snapshot.connection.status]}
            </span>
          </div>
        </div>
        <div className="window-actions">
          <button
            className={`icon-button ${view === 'history' ? 'selected' : ''}`}
            aria-label="对话记录"
            title="对话记录"
            onClick={() => setView('history')}
          >
            <Icon name="chat" />
          </button>
          <button
            className={`icon-button ${view === 'receipts' ? 'selected' : ''}`}
            aria-label="执行回执"
            title="执行回执"
            onClick={() => setView('receipts')}
          >
            <Icon name="history" />
          </button>
          <button
            className={`icon-button ${view === 'settings' ? 'selected' : ''}`}
            aria-label="连接设置"
            title="连接设置"
            onClick={() => setView('settings')}
          >
            <Icon name="settings" />
          </button>
          <button
            className={`icon-button ${view === 'appearance' ? 'selected' : ''}`}
            aria-label="更换形象"
            title="更换形象"
            onClick={() => setView('appearance')}
          >
            <Icon name="skin" />
          </button>
          <button
            className="icon-button"
            aria-label="收起浮层"
            title="收起 · Esc"
            onClick={() => window.embodied.hidePanel()}
          >
            <Icon name="close" />
          </button>
        </div>
      </header>
      <div className={view === 'settings' ? 'sr-only' : 'view-heading'}>
        <h1>
          {view === 'settings'
            ? '连接'
            : view === 'history'
              ? '对话记录'
              : view === 'appearance'
                ? '我的形象'
                : '动作足迹'}
        </h1>
      </div>
      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
          <button className="icon-button" onClick={() => setError('')} aria-label="关闭错误">
            <Icon name="close" />
          </button>
        </div>
      )}
      {view === 'settings' &&
        snapshot.connection.status !== 'offline' &&
        (snapshot.connection.status !== 'online' || snapshot.connection.detail) && (
          <ConnectionStatus connection={snapshot.connection} />
        )}
      <div
        className="detail-scroll"
        ref={scroll}
        onScroll={(event) => {
          if (view === 'history') {
            const host = event.currentTarget;
            followLatest.current = host.scrollHeight - host.scrollTop - host.clientHeight < 28;
          }
        }}
      >
        {view === 'appearance' ? (
          <AppearancePanel
            appearance={snapshot.appearance}
            behaviors={snapshot.behaviors}
            model={snapshot.model}
            viewport={snapshot.petViewport}
            run={run}
          />
        ) : view === 'settings' ? (
          <SettingsPanel snapshot={snapshot} run={run} />
        ) : view === 'receipts' ? (
          <Receipts receipts={snapshot.receipts} />
        ) : (
          <div className="history-view">
            {!snapshot.connection.messages.length && (
              <p className="empty">还没有对话。双击桌宠，说点什么吧。</p>
            )}
            {snapshot.connection.messages.map((line) => (
              <div
                className={`message ${line.role === 'user' ? 'user' : 'assistant'}`}
                key={line.id}
              >
                <small>{line.role === 'user' ? '你' : '伙伴'}</small>
                <p>{line.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
