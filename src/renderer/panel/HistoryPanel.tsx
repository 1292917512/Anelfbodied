import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Snapshot } from '../../contracts/client';
import { Icon } from '../components/Icon';
import { connectionLabels } from '../connection-state';

type Run = (task: () => Promise<unknown>) => void;

const Message = memo(function Message({
  id,
  user,
  text,
  match,
  revision,
  run,
}: {
  id: string;
  user: boolean;
  text: string;
  match: string;
  revision: string;
  run: Run;
}) {
  const [copied, setCopied] = useState(false);
  const offset = match ? text.toLowerCase().indexOf(match) : -1;
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <article className={'message ' + (user ? 'user' : 'assistant')}>
      <header>
        <small>{user ? '你' : '伙伴'}</small>
        <button
          type="button"
          className="icon-button copy-line"
          title={copied ? '已复制' : '复制消息'}
          aria-label={copied ? '已复制' : '复制消息'}
          onClick={() =>
            run(async () => {
              await window.embodied.copyMessage(id, revision);
              setCopied(true);
            })
          }
        >
          <Icon name={copied ? 'check' : 'copy'} />
        </button>
      </header>
      <p dir="auto">
        {offset < 0 ? (
          text
        ) : (
          <>
            {text.slice(0, offset)}
            <mark>{text.slice(offset, offset + match.length)}</mark>
            {text.slice(offset + match.length)}
          </>
        )}
      </p>
    </article>
  );
});

export function HistoryPanel({
  active,
  request,
  snapshot,
  connect,
  run,
}: {
  active: boolean;
  request: number;
  snapshot: Snapshot;
  connect: () => void;
  run: Run;
}) {
  const { connection, settingsRevision, connectionUpdating } = snapshot;
  const { messages, busy, status, session } = connection;
  const [draft, setDraft] = useState(connection.draft);
  const [text, setText] = useState('');
  const [posting, setPosting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [searching, setSearching] = useState(false);
  const [search, setSearch] = useState('');
  const [away, setAway] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const lastTop = useRef(0);
  const pending = useRef(false);
  const needle = search.trim().toLowerCase();
  const online = status === 'online';
  const last = messages.at(-1);
  const latest = () => {
    follow.current = true;
    setAway(false);
    const node = scroll.current;
    if (node) {
      node.scrollTop = node.scrollHeight;
      lastTop.current = node.scrollTop;
    }
  };
  const dismissSearch = () => {
    setSearching(false);
    setSearch('');
    input.current?.focus();
  };
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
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
    if (!active) return;
    setSearching(false);
    setSearch('');
    latest();
    const observer = new ResizeObserver(() => {
      if (follow.current) latest();
    });
    if (scroll.current) observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [active, request]);
  useLayoutEffect(() => {
    if (!active) return;
    if (needle && scroll.current) {
      follow.current = false;
      scroll.current.scrollTop = 0;
    } else latest();
  }, [active, needle]);
  useLayoutEffect(() => {
    if (active && follow.current && !needle) latest();
  }, [active, needle, busy, last?.text, last?.id, messages.length, draft, text]);
  if (!active) return null;
  const lines = needle
    ? messages.filter((line) => line.text.toLowerCase().includes(needle))
    : messages;
  const canSend = online && !busy && !posting && !connectionUpdating && !!text.trim();
  const send = () => {
    if (!canSend || pending.current) return;
    pending.current = true;
    setPosting(true);
    dismissSearch();
    latest();
    run(async () => {
      try {
        await window.embodied.send(text, settingsRevision);
        setText((value) => (value === text ? '' : value));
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
        if (e.key === 'Escape' && searching && !e.nativeEvent.isComposing) {
          e.preventDefault();
          dismissSearch();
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
                onChange={(e) => setSearch(e.target.value)}
              />
              <span role="status">{lines.length} 条</span>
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
                onClick={() => setSearching(true)}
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
          lastTop.current = host.scrollTop;
          setAway(!follow.current);
        }}
      >
        <div className="history-view" aria-label="消息记录">
          {lines.map((line) => (
            <Message
              key={line.id}
              id={line.id}
              user={line.role === 'user'}
              text={line.text}
              match={needle}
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
          onSubmit={(event) => {
            event.preventDefault();
            send();
          }}
        >
          <textarea
            rows={1}
            maxLength={16000}
            ref={input}
            aria-label="输入消息"
            value={text}
            placeholder={online ? (busy ? '可以先写下一条…' : '说点什么…') : '连接后即可发送'}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className="compose-actions">
            <small>
              {text.length >= 15000 ? text.length + ' / 16000' : 'Enter 发送 · Shift+Enter 换行'}
            </small>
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
