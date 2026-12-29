import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { CompanionState } from '../../contracts/client';
import type { PetState } from './engine';
import { Icon } from '../components/Icon';
import { connectionLabels } from '../connection-state';

export function PetBubble({
  state,
  companion,
  open,
  close,
  answer,
  connect,
  history,
  placement,
}: {
  state: PetState;
  companion: CompanionState;
  open: boolean;
  close(): void;
  answer(text: string): void;
  connect(): void;
  history(): void;
  placement: CSSProperties;
}) {
  const [draft, setDraft] = useState('');
  const [response, setResponse] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const [turnError, setTurnError] = useState('');
  const sending = useRef(false);
  useEffect(() => {
    setDraft('');
    setError('');
  }, [companion.settingsRevision]);
  useEffect(() => setTurnError(companion.turnError ?? ''), [companion.turnError]);
  const alert = error || turnError;
  useEffect(() => {
    if (!open || state.question) return;
    window.embodied.focusPet(true);
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, state.question]);
  useEffect(() => {
    setResponse('');
  }, [state.question]);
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
    if (!draft.trim() || companion.status !== 'online' || companion.busy || sending.current) return;
    const text = draft;
    sending.current = true;
    void run(async () => {
      try {
        await window.embodied.send(text, companion.settingsRevision);
        setDraft((previous) => (previous === text ? '' : previous));
        close();
      } finally {
        sending.current = false;
      }
    });
  };
  const thinking = companion.busy && !state.text && !state.question;
  const stream = useRef<HTMLParagraphElement>(null);
  const answerText = useRef<HTMLParagraphElement>(null);
  const reading = useRef({ follow: true, top: 0, streamed: false });
  const [showHistory, setShowHistory] = useState(false);
  const isReply = Boolean(state.text && state.text === companion.replyPreview);
  useLayoutEffect(() => {
    // The draft clears before the final bubble arrives. Keep its reading position for this turn.
    reading.current = { follow: true, top: 0, streamed: false };
  }, [companion.turn]);
  useLayoutEffect(() => {
    const node = stream.current;
    if (!node) return;
    reading.current.streamed = true;
    node.scrollTop = reading.current.follow ? node.scrollHeight : reading.current.top;
  }, [thinking, companion.draft]);
  useLayoutEffect(() => {
    const node = answerText.current;
    setShowHistory(Boolean(node && isReply && node.scrollHeight > node.clientHeight));
    if (!node) return;
    const { streamed, follow, top } = reading.current;
    node.scrollTop = isReply && streamed ? (follow ? node.scrollHeight : top) : 0;
  }, [isReply, state.text, state.question]);
  if (!open && !state.text && !state.question && !thinking && !alert) return null;
  return (
    <div className={`pet-bubble ${open ? 'typing' : ''}`} style={placement} role="status">
      {(open || thinking) && (
        <div className="bubble-tools">
          <span>
            {thinking
              ? '想一想…'
              : companion.status === 'online'
                ? '我在听'
                : connectionLabels[companion.status]}
          </span>
          {(companion.busy || companion.active) && (
            <button
              className="icon-button"
              aria-label="停止当前动作"
              title="停止当前动作"
              onClick={() => void run(() => window.embodied.stop())}
            >
              <Icon name="stop" />
            </button>
          )}
          {open && (
            <button className="icon-button" aria-label="收起输入气泡" onClick={close}>
              <Icon name="close" />
            </button>
          )}
        </div>
      )}
      {(state.text || state.question) && (
        <p ref={answerText} className="bubble-text">
          {state.text || state.question}
        </p>
      )}
      {showHistory && isReply && (
        <button className="bubble-history" onClick={history}>
          查看对话记录 ↗
        </button>
      )}
      {thinking && companion.draft && (
        <p
          className="bubble-text draft"
          ref={stream}
          onScroll={(event) => {
            const node = event.currentTarget;
            reading.current.follow = node.scrollHeight - node.clientHeight - node.scrollTop < 24;
            reading.current.top = node.scrollTop;
          }}
        >
          {companion.draft}
        </p>
      )}
      {state.question ? (
        <>
          <div className="choices">
            {state.options.map((option, index) => (
              <button key={`${option}-${index}`} onClick={() => answer(option)}>
                {option}
              </button>
            ))}
          </div>
          <form
            className="bubble-answer"
            onSubmit={(event) => {
              event.preventDefault();
              answer(response);
            }}
          >
            <input
              aria-label="回答桌宠"
              placeholder="或者告诉我你的想法…"
              value={response}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.nativeEvent.isComposing || event.keyCode === 229)
                )
                  event.preventDefault();
              }}
              onChange={(event) => setResponse(event.target.value)}
              maxLength={4000}
            />
            <button type="submit" disabled={!response.trim()} aria-label="确认回答">
              <Icon name="arrow" />
            </button>
          </form>
        </>
      ) : (
        open && (
          <>
            {companion.status !== 'online' && (
              <button className="bubble-connect" onClick={connect}>
                连接你的 AI ↗
              </button>
            )}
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
                aria-label="发送消息"
                placeholder="说点什么…"
                maxLength={16000}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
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
              <button
                type="submit"
                aria-label="发送消息"
                disabled={!draft.trim() || companion.status !== 'online' || companion.busy}
              >
                <Icon name="arrow" />
              </button>
            </form>
          </>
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
      {open && companion.detail && <p className="bubble-note">{companion.detail}</p>}
    </div>
  );
}
