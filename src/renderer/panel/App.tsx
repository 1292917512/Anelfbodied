import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot, PanelUpdate, PanelView } from '../../contracts/client';
import { mergePanelUpdate } from '../../shared/connection-update';
import { SettingsPanel } from './SettingsPanel';
import { Receipts } from './Receipts';
import { Icon } from '../components/Icon';
import { AppearancePanel } from './AppearancePanel';
import { HistoryPanel } from './HistoryPanel';
import { applicationIcon } from '../../skins/builtin';
import { productName } from '../../shared/product';
import { connectionLabels } from '../connection-state';
import { ConnectionStatus } from './ConnectionStatus';
import { observeState } from '../observe-state';
import { PanelQuestion } from './PanelQuestion';
import { pages, PanelGuide } from './PanelGuide';

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [target, setView] = useState<PanelView>('settings');
  const mcp = target === 'mcp';
  const view = target === 'mcp' ? 'settings' : target;
  const [error, setError] = useState('');
  const [historyRequest, setHistoryRequest] = useState<{ replyId?: string }>({});
  const guide = useRef<HTMLDialogElement>(null);
  const nav = useRef<HTMLElement>(null);
  const settingsContent = useRef<HTMLElement>(null);
  useEffect(() => {
    if (settingsContent.current) settingsContent.current.scrollTop = 0;
  }, [mcp]);
  const navigate = (next: PanelView, reveal = false, replyId?: string) => {
    guide.current?.close();
    setError('');
    setView(next);
    if (next === 'history' && reveal) setHistoryRequest({ replyId });
  };
  useEffect(() => {
    const off = observeState<Snapshot, PanelUpdate>(
      window.embodied.snapshot,
      window.embodied.onState,
      setSnapshot,
      (error) => setError(String(error)),
      mergePanelUpdate,
    );
    const offView = window.embodied.onView((next, replyId) => navigate(next, true, replyId));
    const reveal = (event: Event) => {
      const section = event.target;
      if (!(section instanceof HTMLDetailsElement) || !section.open) return;
      requestAnimationFrame(() => {
        const host = section.closest('.detail-scroll');
        const heading = section.querySelector('summary');
        if (!section.open || !host || !heading) return;
        const space = host.getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom;
        if (space < Math.min(155, section.offsetHeight - heading.offsetHeight)) {
          heading.scrollIntoView({
            block: 'start',
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
          });
        }
      });
    };
    document.addEventListener('toggle', reveal, true);
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.keyCode === 229) return;
      if (event.target instanceof Element && event.target.closest('dialog')) return;
      if (event.key === 'F1') {
        event.preventDefault();
        if (!event.repeat) guide.current?.showModal();
      }
      if (event.key === 'Escape') window.embodied.hidePanel();
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        !event.shiftKey &&
        /^[1-4]$/.test(event.key)
      ) {
        event.preventDefault();
        const page = pages[Number(event.key) - 1]!;
        navigate(page.id);
        nav.current?.querySelector<HTMLButtonElement>('[data-page="' + page.id + '"]')?.focus();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => {
      off();
      offView();
      document.removeEventListener('toggle', reveal, true);
      window.removeEventListener('keydown', keyboard);
    };
  }, []);
  useEffect(() => {
    if (view !== 'receipts') return;
    window.embodied.watchReceipts(true);
    return () => window.embodied.watchReceipts(false);
  }, [view]);
  useEffect(() => {
    if (!snapshot?.visible || snapshot.question) guide.current?.close();
  }, [snapshot?.visible, snapshot?.question?.id]);
  const run = useCallback((task: () => Promise<unknown>) => {
    setError('');
    void task().catch((error) =>
      setError(
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(error),
      ),
    );
  }, []);
  if (!snapshot) return <main className="floating-shell loading">{error || '正在唤醒…'}</main>;
  const { connection, sound } = snapshot;
  const soundAction = sound.muted ? '恢复桌宠声音' : '桌宠静音';
  const settings = view === 'settings';
  const activePage = pages.findIndex((page) => page.id === view);
  return (
    <div className="floating-shell" data-view={view}>
      <header className="float-header">
        <div className="companion-identity">
          <span className="header-skin">
            <img src={'./' + applicationIcon} alt="" />
          </span>
          <strong>{productName}</strong>
          <span className={'connection ' + (mcp ? 'online' : connection.status)} role="status">
            <i />
            {mcp
              ? 'MCP 可用'
              : '频道' +
                (connection.status === 'syncing' ? '同步中' : connectionLabels[connection.status])}
          </span>
        </div>
        <button
          className="icon-button guide-toggle"
          aria-label="操作指南"
          title="操作指南 · F1"
          aria-keyshortcuts="F1"
          aria-haspopup="dialog"
          onClick={() => guide.current?.showModal()}
        >
          <Icon name="help" />
        </button>
        <button
          className={'icon-button sound-toggle' + (sound.muted ? ' selected' : '')}
          aria-label={soundAction}
          title={soundAction + ' · ' + sound.volume + '%'}
          onClick={() =>
            run(() =>
              window.embodied.setVolume(sound.muted ? sound.volume : 0, snapshot.desktopRevision),
            )
          }
        >
          <Icon name={sound.muted ? 'mute' : 'volume'} />
        </button>
        <button
          className="icon-button close-panel"
          aria-label="收起浮层"
          title="收起 · Esc"
          onClick={() => window.embodied.hidePanel()}
        >
          <Icon name="close" />
        </button>
      </header>
      <PanelGuide dialog={guide} navigate={navigate} />
      <nav ref={nav} className="window-actions" aria-label="桌宠面板">
        {pages.map(({ id, icon, short, label }, index) => (
          <button
            key={id}
            data-page={id}
            aria-label={label}
            aria-current={id === view ? 'page' : undefined}
            aria-keyshortcuts={'Control+' + (index + 1)}
            title={label + ' · Ctrl+' + (index + 1)}
            onClick={() => navigate(id, id === view)}
          >
            <Icon name={icon} />
            {short}
            {id === 'history' && connection.busy && <i aria-label="回复中" />}
          </button>
        ))}
        <span
          className="nav-indicator"
          aria-hidden="true"
          style={{ transform: 'translateX(' + activePage * 100 + '%)' }}
        />
      </nav>
      <h1 className="sr-only">{pages[activePage]!.label}</h1>
      {snapshot.question && (
        <PanelQuestion key={snapshot.question.id} question={snapshot.question} run={run} />
      )}
      {error && (
        <div role="alert" className="alert">
          <span>{error}</span>
          <button className="icon-button" onClick={() => setError('')} aria-label="关闭错误">
            <Icon name="close" />
          </button>
        </div>
      )}
      {target === 'settings' &&
        connection.status !== 'offline' &&
        (connection.status !== 'online' || connection.detail) && (
          <ConnectionStatus connection={connection} />
        )}
      <main
        ref={settingsContent}
        hidden={!settings}
        className={settings ? 'detail-scroll' : undefined}
      >
        <SettingsPanel
          active={settings}
          mcp={mcp}
          navigate={navigate}
          snapshot={snapshot}
          run={run}
        />
      </main>
      {view === 'appearance' && (
        <main className="detail-scroll" key="appearance">
          <AppearancePanel
            revision={snapshot.desktopRevision}
            visible={snapshot.visible}
            sound={sound}
            busy={snapshot.agentBusy}
            appearance={snapshot.appearance}
            behaviors={snapshot.behaviors}
            model={snapshot.model}
            viewport={snapshot.petViewport}
            run={run}
          />
        </main>
      )}
      {view === 'receipts' && (
        <main className="detail-scroll" key="receipts">
          <Receipts receipts={snapshot.receipts} run={run} />
        </main>
      )}
      <HistoryPanel
        active={view === 'history'}
        request={historyRequest}
        key={snapshot.conversationKey}
        snapshot={snapshot}
        connect={() => navigate('settings')}
        run={run}
      />
    </div>
  );
}
