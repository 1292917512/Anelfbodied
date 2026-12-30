import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Snapshot } from '../../contracts/client';
import { Icon } from '../components/Icon';
import { connectionLabels } from '../connection-state';
import { submitOnEnter } from '../composer';
import { useMessageComposer } from '../useMessageComposer';
import { Message, messagePattern } from './Message';

type Run = (task: () => Promise<unknown>) => void;

// Message heights vary with wrapping and code. Keep a visible row and its offset, since
// the first row may be evicted while another tab or the search results are visible.
function readingAnchor(host: HTMLElement) {
  const rows = host.firstElementChild?.children;
  if (!rows?.length) return;
  const top = host.getBoundingClientRect().top;
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (rows[mid]!.getBoundingClientRect().bottom <= top) low = mid + 1;
    else high = mid;
  }
  const row = rows[low];
  const id = row?.getAttribute('data-message-id');
  if (row && id) return { id, offset: row.getBoundingClientRect().top - top };
}

export function HistoryPanel({
  active,
  request,
  snapshot,
  connect,
  run,
}: {
  active: boolean;
  request: { replyId?: string };
  snapshot: Snapshot;
  connect: () => void;
  run: Run;
}) {
  const { connection, settingsRevision, connectionUpdating } = snapshot;
  const { messages, busy, status, session } = connection;
  const [draft, setDraft] = useState(connection.draft);
  const composer = useMessageComposer(snapshot.conversationKey, active && snapshot.visible);
  const { text } = composer;
  const [expanded, setExpanded] = useState(false);
  const [posting, setPosting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState('');
  const [hit, setHit] = useState<string>();
  const [located, setLocated] = useState<{ id: string; match?: RegExp }>();
  const jumping = useRef('');
  const lastRequest = useRef(request);
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const anchor = useRef<ReturnType<typeof readingAnchor>>(undefined);
  const pending = useRef(false);
  const draftScroll = useRef({ end: true, top: 0 });
  const needle = useMemo(() => messagePattern(search.trim()), [search]);
  const lines = useMemo(
    () => (active && needle ? messages.filter((line) => needle.test(line.text)) : messages),
    [active, messages, needle],
  );
  const current = hit
    ? Math.max(
        0,
        lines.findIndex((line) => line.id === hit),
      )
    : 0;
  const selectedId = needle && lines[current]?.id;
  const moveHit = (direction: number) => {
    if (lines.length) setHit(lines[(current + direction + lines.length) % lines.length]?.id);
  };
  const online = status === 'online';
  const last = messages.at(-1);
  const latest = () => {
    follow.current = true;
    anchor.current = undefined;
    setAway(false);
    const node = scroll.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
      lastTop.current = node.scrollTop;
    }
  };
  const hold = (host: HTMLElement) => {
    lastTop.current = host.scrollTop;
    anchor.current = follow.current ? undefined : readingAnchor(host);
    setAway(!follow.current);
  };
  const restore = (host: HTMLElement) => {
    if (follow.current) return latest();
    const saved = anchor.current;
    const row = saved && host.querySelector('[data-message-id="' + CSS.escape(saved.id) + '"]');
    if (row) {
      host.scrollTop +=
        row.getBoundingClientRect().top - host.getBoundingClientRect().top - saved.offset;
    } else host.scrollTop = lastTop.current;
    lastTop.current = host.scrollTop;
  };
  const dismissSearch = useCallback(() => {
    setSearching(false);
    setSearch('');
    setHit(undefined);
    input.current?.focus({ preventScroll: true });
  }, []);
  const locate = useCallback(
    (id: string) => {
      jumping.current = id;
      setLocated({ id, match: needle });
      dismissSearch();
    },
    [needle, dismissSearch],
  );
  useEffect(() => {
    if (!located) return;
    const timer = setTimeout(() => setLocated(undefined), 2200);
    return () => clearTimeout(timer);
  }, [located]);
  useLayoutEffect(() => {
    if (!text) {
      setExpanded(false);
      draftScroll.current = { end: true, top: 0 };
    }
  }, [text]);
  useLayoutEffect(() => {
    const editor = input.current;
    if (!active || !editor) return;
    const resize = new ResizeObserver(() => {
      // Retain the last line across window resizes without disturbing a reader
      // who has scrolled back or selected an earlier part of a long draft.
      if (draftScroll.current.end && editor.selectionStart === editor.value.length) {
        editor.scrollTop = editor.scrollHeight;
        draftScroll.current.top = editor.scrollTop;
      }
    });
    resize.observe(editor);
    return () => resize.disconnect();
  }, [active]);
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest('dialog')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setExpanded(false);
        setSearching(true);
        find.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    const off = window.embodied.onDraft(setDraft);
    return () => {
      off();
      window.removeEventListener('keydown', onKey);
    };
  }, [active]);
  useLayoutEffect(() => {
    if (active) setDraft(connection.draft);
  }, [active, connection]);
  useLayoutEffect(() => {
    if (!active || !snapshot.visible) return;
    if (lastRequest.current !== request) {
      lastRequest.current = request;
      dismissSearch();
      const id = request.replyId;
      if (id && messages.some((line) => line.id === id)) {
        jumping.current = id;
        setLocated({ id });
      } else latest();
    } else if (find.current) find.current.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
  }, [active, request, dismissSearch, snapshot.visible]);
  const filtering = !!needle;
  useLayoutEffect(() => {
    const host = scroll.current;
    if (!active || filtering || !host) return;
    // Keep the unfiltered reader's position independent of the search results.
    if (located && jumping.current === located.id) {
      jumping.current = '';
      const target = host.querySelector('.message[aria-current]');
      if (located.match) target?.querySelector('mark')?.scrollIntoView({ block: 'center' });
      else target?.scrollIntoView({ block: 'start' });
      follow.current = host.scrollHeight - host.scrollTop - host.clientHeight < 28;
      hold(host);
    } else restore(host);
  }, [active, filtering, located, messages]);
  useLayoutEffect(() => {
    const host = scroll.current;
    if (!active || filtering || !host) return;
    const observer = new ResizeObserver(() => restore(host));
    observer.observe(host);
    if (host.firstElementChild) observer.observe(host.firstElementChild);
    return () => observer.disconnect();
  }, [active, filtering]);
  useLayoutEffect(() => {
    if (!active || !needle || !scroll.current) return;
    if (current === 0) scroll.current.scrollTop = 0;
    scroll.current
      .querySelector('.message[aria-current] mark')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active, needle, current, selectedId]);
  if (!active) return null;
  const canSend = online && !busy && !posting && !connectionUpdating && !!text.trim();
  const send = () => {
    if (!canSend || pending.current) return;
    pending.current = true;
    setPosting(true);
    dismissSearch();
    latest();
    run(async () => {
      try {
        await composer.submit(settingsRevision);
      } finally {
        pending.current = false;
        setPosting(false);
      }
    });
  };
  return (
    <main
      className="conversation"
      onKeyDown={(e) => {
        if (
          e.key === 'Escape' &&
          !e.nativeEvent.isComposing &&
          e.keyCode !== 229 &&
          (searching || expanded)
        ) {
          e.preventDefault();
          if (searching) dismissSearch();
          else {
            setExpanded(false);
            input.current?.focus({ preventScroll: true });
          }
        }
      }}
    >
      {(messages.length > 0 || searching) && (
        <div className="conversation-tools">
          {searching ? (
            <>
              <Icon name="search" />
              <input
                autoFocus
                ref={find}
                aria-label="搜索当前对话"
                type="text"
                value={search}
                placeholder="搜索当前对话"
                maxLength={200}
                title="↑ ↓ 切换结果，Enter 查看前后文"
                onChange={(e) => {
                  setSearch(e.target.value);
                  setHit(undefined);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229 || !needle || !lines.length)
                    return;
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    moveHit(e.key === 'ArrowUp' ? -1 : 1);
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    locate(lines[current]!.id);
                  }
                }}
              />
              <span role="status">
                {needle && lines.length ? current + 1 + ' / ' + lines.length : lines.length + ' 条'}
              </span>
              {needle && lines.length > 1 && (
                <>
                  <button
                    className="icon-button"
                    aria-label="上一条匹配"
                    title="上一条 · ↑"
                    onClick={() => moveHit(-1)}
                  >
                    <Icon name="arrow" />
                  </button>
                  <button
                    className="icon-button"
                    aria-label="下一条匹配"
                    title="下一条 · ↓"
                    onClick={() => moveHit(1)}
                  >
                    <Icon name="down" />
                  </button>
                </>
              )}
              <button className="icon-button" aria-label="关闭搜索" onClick={dismissSearch}>
                <Icon name="close" />
              </button>
            </>
          ) : (
            <>
              <span>最近 {messages.length} 条消息</span>
              <button
                className="icon-button"
                title="搜索 · Ctrl+F"
                aria-label="搜索对话"
                aria-keyshortcuts="Control+F"
                onClick={() => {
                  setExpanded(false);
                  setSearching(true);
                }}
              >
                <Icon name="search" />
              </button>
            </>
          )}
        </div>
      )}
      <div
        className="detail-scroll history-scroll"
        ref={scroll}
        onScroll={(event) => {
          if (needle) return;
          const host = event.currentTarget;
          const atEnd = host.scrollHeight - host.scrollTop - host.clientHeight < 28;
          // A resize may move the bottom away without the user scrolling up.
          if (atEnd || host.scrollTop < lastTop.current) follow.current = atEnd;
          hold(host);
        }}
      >
        <div className="history-view" aria-label="消息记录">
          {lines.map((line, index) => (
            <Message
              key={line.id}
              id={line.id}
              user={line.role === 'user'}
              text={line.text}
              match={needle || (located?.id === line.id ? located.match : undefined)}
              selected={needle ? index === current : located?.id === line.id}
              locate={needle ? locate : undefined}
              revision={settingsRevision}
              run={run}
            />
          ))}
          {!needle && busy && (draft || last?.role !== 'assistant') && (
            <article className="message assistant draft">
              <header>
                <small>伙伴 · 正在回复</small>
              </header>
              {draft ? (
                <p dir="auto">{draft}</p>
              ) : (
                <div className="typing-dots" role="status" aria-label="正在思考">
                  <i />
                  <i />
                  <i />
                </div>
              )}
            </article>
          )}
          {!lines.length && (needle || !busy) && (
            <div className="empty chat-empty">
              <span className="empty-icon">
                <Icon name={needle ? 'search' : online ? 'sparkle' : 'chat'} />
              </span>
              <strong>
                {needle ? '没有匹配的消息' : online ? '想聊点什么？' : '和桌宠聊一聊'}
              </strong>
              <p>
                {needle
                  ? '换个关键词试试'
                  : online
                    ? '在下方发消息，也可以双击桌宠聊天。'
                    : '连接 Anelf 频道后，就能在这里继续对话。'}
              </p>
              {!needle && !online && (
                <button className="primary" onClick={connect}>
                  去连接 <Icon name="right" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>
      <div className="composer-dock">
        {away && !needle && (
          <button type="button" className="latest" onClick={latest}>
            <Icon name="down" />
            回到最新
          </button>
        )}
        {connection.turnError && (
          <p role="alert" className="conversation-error">
            {connection.turnError}
          </p>
        )}
        {!online && messages.length > 0 && (
          <button className="connection-link" onClick={connect}>
            {connectionLabels[status]} · 查看连接 <Icon name="right" />
          </button>
        )}
        <form
          className="conversation-compose"
          data-expanded={expanded}
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            rows={1}
            dir="auto"
            id="message-draft"
            maxLength={16000}
            ref={input}
            aria-label="输入消息"
            value={text}
            placeholder={online ? (busy ? '可以先写下一条…' : '说点什么…') : '连接后即可发送'}
            onChange={(event) => composer.change(event.target.value)}
            onScroll={(event) => {
              const node = event.currentTarget;
              // Chromium can stop a few CSS pixels short of the scroll limit at Ctrl+End.
              const atEnd = node.scrollHeight - node.scrollTop - node.clientHeight < 8;
              const scrolled = draftScroll.current;
              if (atEnd || node.scrollTop < scrolled.top) scrolled.end = atEnd;
              scrolled.top = node.scrollTop;
            }}
            onBlur={composer.flush}
            onKeyDown={(event) => submitOnEnter(event, send)}
          />
          <div className="compose-actions">
            <small>
              {text.length >= 15000 ? text.length + ' / 16000' : 'Enter 发送 · Shift+Enter 换行'}
            </small>
            {(expanded || text.includes('\n') || text.length > 72) && (
              <button
                type="button"
                className="text-button expand-compose"
                aria-expanded={expanded}
                aria-controls="message-draft"
                title={expanded ? '收起编辑区 · Esc' : '展开编辑区'}
                onClick={() => {
                  setExpanded((value) => !value);
                  input.current?.focus({ preventScroll: true });
                }}
              >
                {expanded ? '收起编辑' : '展开编辑'}
              </button>
            )}
            {busy ? (
              <button
                type="button"
                key="stop"
                className="stop-reply"
                aria-label="停止本轮回复"
                title="停止本轮回复"
                disabled={stopping}
                onClick={() => {
                  if (stopping) return;
                  setStopping(true);
                  run(async () => {
                    try {
                      await window.embodied.stopTurn(session);
                    } finally {
                      setStopping(false);
                    }
                  });
                }}
              >
                <Icon name="stop" />
              </button>
            ) : (
              <button
                type="submit"
                key="send"
                className="send-message primary"
                aria-label="发送消息"
                title="发送 · Enter"
                disabled={!canSend}
              >
                <Icon name="arrow" />
              </button>
            )}
          </div>
        </form>
      </div>
    </main>
  );
}
