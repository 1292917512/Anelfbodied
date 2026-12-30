import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { replyParts } from '../../shared/reply-text';
import type { CompanionState } from '../../contracts/client';
import type { PetState } from './engine';
import { Icon } from '../components/Icon';
import { connectionLabels } from '../connection-state';
import { submitOnEnter } from '../composer';
import { useMessageComposer } from '../useMessageComposer';
import { Question } from './Question';

export function PetBubble({
  state,
  companion,
  open,
  close,
  answer,
  decline,
  connect,
  history,
  placement,
}: {
  state: PetState;
  companion: CompanionState;
  open: boolean;
  close(): void;
  answer(id: string, text: string): void;
  decline(id: string): void;
  connect(): void;
  history(replyId?: string): void;
  placement: CSSProperties;
}) {
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const [turnError, setTurnError] = useState('');
  const [stopping, setStopping] = useState(false);
  const sending = useRef(false);
  const online = companion.status === 'online';
  const composing = open && !state.prompt;
  const composer = useMessageComposer(companion.conversationKey, composing);
  const draft = composer.text;
  const thinking = companion.busy && !state.text && !state.prompt;
  const canSend = !!draft.trim() && online && !companion.busy && !companion.connectionUpdating;
  useLayoutEffect(() => {
    setError('');
  }, [companion.conversationKey]);
  useEffect(() => setTurnError(companion.turnError ?? ''), [companion.turnError]);
  const alert = error || turnError;
  useEffect(() => {
    if (!composing) return;
    window.embodied.focusPet(true);
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [composing]);
  const run = async (task: () => Promise<unknown>) => {
    setError('');
    try {
      await task();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(error),
      );
    }
  };
  const send = () => {
    if (!canSend || sending.current) return;
    sending.current = true;
    void run(async () => {
      try {
        const unchanged = await composer.submit(companion.settingsRevision);
        // A slow acknowledgement must not dismiss a new draft or a question.
        if (unchanged && input.current) close();
      } finally {
        sending.current = false;
      }
    });
  };
  const stop = () => {
    if (stopping) return;
    setStopping(true);
    void run(async () => {
      try {
        if (companion.busy && companion.turn) await window.embodied.stopTurn(companion.turn);
        else await window.embodied.stop();
      } finally {
        setStopping(false);
      }
    });
  };
  const stream = useRef<HTMLParagraphElement>(null);
  const answerText = useRef<HTMLParagraphElement>(null);
  const reading = useRef({ follow: true, top: 0, streamed: false });
  const [away, setAway] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const isReply = Boolean(state.text && state.replyId);
  const preview = useMemo(() => {
    if (!isReply) return;
    const parts = replyParts(state.text);
    if (!parts) return;
    return {
      hasCode: parts.some((part) => part.kind === 'code'),
      content: parts.map((part, i) => {
        if (part.kind === 'code')
          return (
            <code className="bubble-code" key={i}>
              {part.text}
            </code>
          );
        if (part.kind === 'inline') return <code key={i}>{part.text}</code>;
        if (part.kind === 'strong' || part.kind === 'heading')
          return <strong key={i}>{part.text}</strong>;
        return part.text;
      }),
    };
  }, [isReply, state.text]);
  const canOpenReply = isReply && (showHistory || preview?.hasCode);
  useLayoutEffect(() => {
    // The draft clears before the final bubble arrives. Keep its reading position for this turn.
    reading.current = { follow: true, top: 0, streamed: false };
    setAway(false);
  }, [companion.turn]);
  useLayoutEffect(() => {
    const node = stream.current;
    if (!node) return;
    reading.current.streamed = true;
    node.scrollTop = reading.current.follow ? node.scrollHeight : reading.current.top;
  }, [thinking, companion.draft]);
  useLayoutEffect(() => {
    const node = answerText.current;
    if (!node || !isReply) {
      setShowHistory(false);
      if (node) node.scrollTop = 0;
      return;
    }
    const { streamed, follow, top } = reading.current;
    node.scrollTop = streamed ? (follow ? node.scrollHeight : top) : 0;
    const measure = () => setShowHistory(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [isReply, state.text, companion.turn]);
  if (!open && !state.text && !state.prompt && !thinking && !alert) return null;
  const stopLabel = companion.busy ? '停止本轮回复' : '停止当前动作';
  return (
    <div
      className={'pet-bubble' + (composing ? ' typing' : '')}
      style={placement}
      role="group"
      aria-label="桌宠对话"
    >
      {(composing || thinking) && (
        <div className="bubble-tools">
          {thinking ? (
            <span className="thinking-label" role="status">
              {companion.draft ? '正在回复' : '正在思考'}
              <span className="typing-dots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
            </span>
          ) : online ? (
            <span className="online-label">我在听</span>
          ) : (
            <button
              className="bubble-connect"
              onClick={connect}
              title={connectionLabels[companion.status] + ' · 查看连接'}
            >
              {companion.status === 'offline'
                ? '连接你的 AI ↗'
                : connectionLabels[companion.status] + ' · 查看连接 ↗'}
            </button>
          )}
          {thinking && away && companion.draft && (
            <button
              className="icon-button"
              title="回到最新"
              aria-label="回到最新"
              onClick={() => {
                const node = stream.current;
                reading.current.follow = true;
                if (node) node.scrollTop = node.scrollHeight;
                setAway(false);
              }}
            >
              <Icon name="down" />
            </button>
          )}
          {composing && !canOpenReply && (
            <button
              className="icon-button"
              title="打开对话面板"
              aria-label="打开对话面板"
              onClick={() => history()}
            >
              <Icon name="history" />
            </button>
          )}
          {(companion.busy || companion.active) && (
            <button
              className="icon-button stop-reply"
              aria-label={stopLabel}
              title={stopLabel}
              onClick={stop}
              disabled={stopping}
            >
              <Icon name="stop" />
            </button>
          )}
          {composing && (
            <button
              className="icon-button"
              aria-label="收起输入气泡"
              title="收起 · Esc"
              onClick={close}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
      )}
      {state.text && (
        <p ref={answerText} className="bubble-text" dir="auto" aria-live="polite">
          {preview?.content ?? state.text}
        </p>
      )}
      {canOpenReply && (
        <button
          className="bubble-history"
          onClick={() => history(state.replyId)}
          title="从这条回复的开头阅读"
        >
          {preview?.hasCode ? '在对话中查看代码' : '查看对话记录'} ↗
        </button>
      )}
      {thinking && companion.draft && (
        <p
          className="bubble-text draft"
          dir="auto"
          ref={stream}
          onScroll={(event) => {
            const node = event.currentTarget;
            const atEnd = node.scrollHeight - node.clientHeight - node.scrollTop < 24;
            if (atEnd || node.scrollTop < reading.current.top) reading.current.follow = atEnd;
            reading.current.top = node.scrollTop;
            setAway(!reading.current.follow);
          }}
        >
          {companion.draft}
        </p>
      )}
      {state.prompt ? (
        <Question
          key={state.prompt.id}
          prompt={state.prompt}
          question={state.question}
          options={state.options}
          answer={answer}
          decline={decline}
        />
      ) : (
        composing && (
          <form
            className="bubble-compose"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <textarea
              ref={input}
              rows={1}
              dir="auto"
              aria-label="发送消息"
              placeholder={
                !online ? '连接后即可发送' : companion.busy ? '可以先写下一条…' : '说点什么…'
              }
              maxLength={16000}
              title="Enter 发送 · Shift+Enter 换行"
              value={draft}
              onChange={(event) => composer.change(event.target.value)}
              onBlur={composer.flush}
              onKeyDown={(event) => submitOnEnter(event, send)}
            />
            <button type="submit" aria-label="发送消息" title="发送 · Enter" disabled={!canSend}>
              <Icon name="arrow" />
            </button>
          </form>
        )
      )}
      {alert && (
        <div className="bubble-error" role="alert">
          {alert}
          <button
            className="icon-button"
            aria-label="关闭错误"
            onClick={() => {
              setError('');
              setTurnError('');
            }}
          >
            <Icon name="close" />
          </button>
        </div>
      )}
      {composing && companion.detail && companion.detail !== alert && (
        <p className="bubble-note">{companion.detail}</p>
      )}
    </div>
  );
}
