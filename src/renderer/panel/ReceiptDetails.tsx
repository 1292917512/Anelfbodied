import { useEffect, useRef, useState } from 'react';
import type { ActionResult } from '../../protocol/schema';
import type { PanelReceipt } from '../../contracts/client';
import { Icon } from '../components/Icon';
import { explain, labels, steps } from './receipt-labels';

function Answer({ value, copy, copied }: { value: string; copy(): void; copied: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const text = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const node = text.current;
    if (!node || expanded) return;
    const update = () => setLong(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(update);
    observer.observe(node);
    update();
    return () => observer.disconnect();
  }, [value, expanded]);
  return (
    <section className="result receipt-answer">
      <p ref={text} dir="auto" className={expanded ? undefined : 'short-answer'}>
        {value}
      </p>
      <div className="answer-actions">
        {long && (
          <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
            {expanded ? '收起回答' : '展开回答'}
          </button>
        )}
        <button type="button" onClick={copy} aria-label="复制回答">
          <Icon name={copied ? 'check' : 'copy'} /> {copied ? '已复制' : '复制回答'}
        </button>
      </div>
    </section>
  );
}

export function ReceiptDetails({
  receipt,
  run,
}: {
  receipt: PanelReceipt;
  run(task: () => Promise<unknown>): void;
}) {
  const { status, source, completed, total, results, detail, id, session, rowId, detailsThrough } =
    receipt;
  const names = receipt.steps?.map((step) => steps[step]);
  const inProgress = status === 'accepted' || status === 'running';
  const [cancelling, setCancelling] = useState(false);
  const [copied, setCopied] = useState<number | 'id'>();
  const [loaded, setLoaded] = useState<ActionResult[]>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!detailsThrough) return;
    let active = true;
    setFailed(false);
    void window.embodied.receiptResults(rowId).then(
      (value) => {
        if (active) setLoaded(value);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [rowId, detailsThrough, retry]);
  useEffect(() => {
    if (copied === undefined) return;
    const timeout = setTimeout(() => setCopied(undefined), 1800);
    return () => clearTimeout(timeout);
  }, [copied]);
  const copy = (key: number | 'id') =>
    run(async () => {
      await window.embodied.copyReceipt(rowId, key === 'id' ? undefined : key);
      setCopied(key);
    });
  return (
    <>
      {failed && (
        <button type="button" onClick={() => setRetry((n) => n + 1)}>
          读取详情失败，点击重试
        </button>
      )}
      {copied !== undefined && (
        <span className="sr-only" role="status">
          {copied === 'id' ? '批次号已复制' : '回答已复制'}
        </span>
      )}
      <ol>
        {Array.from({ length: total }, (_, i) => {
          const result = loaded?.[i] ?? results[i];
          const state = result
            ? labels[result.outcome]
            : inProgress
              ? i === completed && status === 'running'
                ? '执行中'
                : '等待中'
              : status === 'unknown' && i === completed
                ? '未确认'
                : '未执行';
          return (
            <li key={i}>
              <div>
                <span>
                  {i + 1}. {names?.[i] ?? '动作'}
                </span>
                <span>{state}</span>
              </div>
              {result?.answer && (
                <Answer value={result.answer} copy={() => copy(i)} copied={copied === i} />
              )}
              {result?.detail && result.detail !== detail && (
                <p className="result">{explain(result.detail)}</p>
              )}
            </li>
          );
        })}
      </ol>
      {detail && status !== 'failed' && status !== 'unknown' && (
        <p className="result">{explain(detail)}</p>
      )}
      <dl>
        <dt>批次</dt>
        <dd className="batch-id">
          <code>{id}</code>
          <button
            type="button"
            className="icon-button"
            aria-label="复制批次号"
            title={copied === 'id' ? '已复制' : '复制批次号'}
            onClick={() => copy('id')}
          >
            <Icon name={copied === 'id' ? 'check' : 'copy'} />
          </button>
        </dd>
        {session !== id && (
          <>
            <dt>任务</dt>
            <dd>
              <code>{session}</code>
            </dd>
          </>
        )}
      </dl>
      {source === 'agent' && inProgress && (
        <button
          className="cancel-batch"
          disabled={cancelling}
          onClick={() => {
            setCancelling(true);
            run(async () => {
              try {
                await window.embodied.cancelBatch(id, session);
              } finally {
                setCancelling(false);
              }
            });
          }}
        >
          <Icon name="stop" />
          {cancelling ? '正在停止…' : '停止这批动作'}
        </button>
      )}
    </>
  );
}
