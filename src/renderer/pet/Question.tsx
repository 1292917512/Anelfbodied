import { useEffect, useState, useRef } from 'react';
import { Icon } from '../components/Icon';
import { submitOnEnter } from '../composer';
import type { PetState } from './engine';
import { useAnswerComposer } from '../useMessageComposer';

export function Countdown({ deadline }: { deadline: number }) {
  const [remaining, setRemaining] = useState(() =>
    Math.ceil((deadline - performance.now()) / 1000),
  );
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const left = deadline - performance.now();
      const seconds = Math.ceil(left / 1000);
      setRemaining(seconds);
      if (seconds > 0) timer = setTimeout(update, Math.max(10, left - (seconds - 1) * 1000));
    };
    update();
    return () => clearTimeout(timer);
  }, [deadline]);
  return (
    <span className="answer-time" role="timer" data-soon={remaining <= 10} title="剩余回答时间">
      {Math.max(0, remaining)} 秒
    </span>
  );
}

/** Mounted per presentation id, even if consecutive questions have identical text. */
export function Question({
  prompt,
  question,
  options,
  answer,
  decline,
  back,
}: {
  prompt: NonNullable<PetState['prompt']>;
  question: string;
  options: string[];
  answer(id: string, text: string): void;
  decline(id: string): void;
  back?(): void;
}) {
  const { text: response, change, flush } = useAnswerComposer(prompt.id);
  const [confirming, setConfirming] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const resume = () => {
    setConfirming(false);
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  };
  const body = useRef<HTMLDivElement>(null);
  const choices = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(false);
  useEffect(() => {
    const first = choices.current?.querySelector('button');
    if (!body.current || !first) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.rootBounds)
          setBelow(entry.boundingClientRect.top >= entry.rootBounds.bottom - 4);
      },
      { root: body.current, threshold: [0, 0.15] },
    );
    observer.observe(first);
    return () => observer.disconnect();
  }, []);
  const submit = () => {
    if (response.trim()) answer(prompt.id, response);
  };
  return (
    <div
      className="question-content"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229)
          return;
        event.preventDefault();
        if (confirming) resume();
        else if (back) back();
        else setConfirming(true);
      }}
    >
      <div className="question-header">
        {back ? (
          <button
            type="button"
            className="icon-button"
            aria-label="稍后回答"
            title="稍后回答 · Esc"
            onClick={back}
          >
            <Icon name="right" style={{ transform: 'rotate(180deg)' }} />
          </button>
        ) : (
          <Icon name="chat" />
        )}
        <span>{confirming ? '取消这次提问？' : '等你回答'}</span>
        {below && !confirming && (
          <button
            className="jump-choices"
            onClick={() => {
              const first = choices.current?.querySelector('button');
              first?.focus({ preventScroll: true });
              const host = body.current;
              if (first && host)
                host.scrollTop +=
                  first.getBoundingClientRect().top - host.getBoundingClientRect().top - 5;
            }}
          >
            {options.length} 个选项 <Icon name="down" />
          </button>
        )}
        <Countdown deadline={prompt.deadline} />
        {!confirming && (
          <button
            type="button"
            className="icon-button dismiss-question"
            aria-label="取消提问"
            title={back ? '取消提问' : '取消提问 · Esc'}
            onClick={() => setConfirming(true)}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
      {confirming && (
        <div className="question-confirm" role="group" aria-label="确认取消提问">
          <p>不会提交回答。本组剩余动作将停止，其他任务不受影响。</p>
          <div className="button-row">
            <button autoFocus type="button" onClick={resume}>
              继续回答
            </button>
            <button type="button" className="danger" onClick={() => decline(prompt.id)}>
              确认取消
            </button>
          </div>
        </div>
      )}
      <div
        hidden={confirming}
        className="question-body"
        ref={body}
        role="group"
        aria-label="问题与选项"
      >
        <p className="bubble-text" dir="auto" aria-live="polite">
          {question}
        </p>
        {options.length > 0 && (
          <div className="choices" ref={choices}>
            {options.map((option, index) => (
              <button key={index} dir="auto" onClick={() => answer(prompt.id, option)}>
                {option}
              </button>
            ))}
          </div>
        )}
      </div>
      <form
        hidden={confirming}
        className="bubble-answer"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={input}
          aria-label="回答桌宠"
          rows={1}
          placeholder={options.length ? '也可以自己回答…' : '写下你的回答…'}
          value={response}
          onKeyDown={(event) => submitOnEnter(event, submit)}
          onChange={(event) => change(event.target.value)}
          onBlur={flush}
          maxLength={4000}
          dir="auto"
          title="Enter 回答 · Shift+Enter 换行"
        />
        <button
          type="submit"
          disabled={!response.trim()}
          aria-label="确认回答"
          title="回答 · Enter"
        >
          <Icon name="arrow" />
        </button>
      </form>
    </div>
  );
}
