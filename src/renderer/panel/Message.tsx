import { memo, useEffect, useMemo, useState, type ReactNode } from 'react';
import { replyParts } from '../../shared/reply-text';
import { Icon } from '../components/Icon';

export function messagePattern(needle: string): RegExp | undefined {
  if (needle) return new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
}

function highlighter(pattern?: RegExp) {
  // Limit a one-character query to 64 marks per message even with many code spans.
  const all = pattern && new RegExp(pattern, 'giu');
  let remaining = 64;
  return (text: string) => {
    if (!all || !remaining) return text;
    const nodes: ReactNode[] = [];
    let offset = 0;
    for (const hit of text.matchAll(all)) {
      nodes.push(text.slice(offset, hit.index), <mark key={hit.index}>{hit[0]}</mark>);
      offset = hit.index + hit[0].length;
      if (--remaining === 0) break;
    }
    nodes.push(text.slice(offset));
    return nodes;
  };
}

export const Message = memo(function Message({
  id,
  user,
  text,
  match,
  selected,
  locate,
  revision,
  run,
}: {
  id: string;
  user: boolean;
  text: string;
  match?: RegExp;
  selected: boolean;
  locate?: (id: string) => void;
  revision: string;
  run: (task: () => Promise<unknown>) => void;
}) {
  const [copied, setCopied] = useState<number>();
  const [raw, setRaw] = useState(false);
  const parts = useMemo(() => (user ? undefined : replyParts(text)), [user, text]);
  // Queries spanning markup or matching a fence must still lead to visible text.
  const available = parts && (!match || parts.some((part) => match.test(part.text)));
  const highlight = highlighter(match);
  const copy = (index?: number) =>
    run(async () => {
      await window.embodied.copyMessage(id, revision, index);
      setCopied(index ?? -1);
    });
  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <article
      data-message-id={id}
      className={'message ' + (user ? 'user' : 'assistant')}
      aria-current={selected || undefined}
    >
      <header>
        <small>{user ? '你' : '伙伴'}</small>
        {locate && (
          <button
            type="button"
            className="locate-message text-button"
            onClick={() => locate(id)}
            title={selected ? '查看前后文 · Enter' : '查看前后文'}
          >
            查看前后文
          </button>
        )}
        {available && (
          <button
            type="button"
            className="toggle-format text-button"
            onClick={() => setRaw((value) => !value)}
          >
            {raw ? '恢复排版' : '查看原文'}
          </button>
        )}
        <button
          type="button"
          className="icon-button copy-line"
          title={copied === -1 ? '已复制' : '复制消息'}
          aria-label={copied === -1 ? '已复制' : '复制消息'}
          onClick={() => copy()}
        >
          <Icon name={copied === -1 ? 'check' : 'copy'} />
        </button>
      </header>
      {available && !raw ? (
        <div className="reply-body" dir="auto">
          {parts.map((part, index) => {
            const value = highlight(part.text);
            switch (part.kind) {
              case 'strong':
                return <strong key={index}>{value}</strong>;
              case 'heading':
                return (
                  <strong className="reply-heading" key={index}>
                    {value}
                  </strong>
                );
              case 'inline':
                return <code key={index}>{value}</code>;
              case 'code':
                return (
                  <div className="reply-code" key={index} dir="ltr">
                    <div>
                      <span>{part.language || '代码'}</span>
                      {part.text && (
                        <button type="button" className="text-button" onClick={() => copy(index)}>
                          <Icon name={copied === index ? 'check' : 'copy'} />
                          {copied === index ? '已复制' : '复制代码'}
                        </button>
                      )}
                    </div>
                    <pre>
                      <code>{value}</code>
                    </pre>
                  </div>
                );
              default:
                return <span key={index}>{value}</span>;
            }
          })}
        </div>
      ) : (
        <p dir="auto">{highlight(text)}</p>
      )}
    </article>
  );
});
