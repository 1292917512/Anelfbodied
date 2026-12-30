import { memo, useEffect, useRef, useState } from 'react';
import type { Receipt } from '../../protocol/schema';
import type { PanelReceipt } from '../../contracts/client';
import { Icon } from '../components/Icon';
import { ReceiptDetails } from './ReceiptDetails';
import { explain, labels, sources, steps } from './receipt-labels';

const filters = { all: '全部', active: '进行中', issues: '需查看', cancelled: '已取消' };
type Filter = keyof typeof filters;
type Run = (task: () => Promise<unknown>) => void;
const active = (receipt: Receipt) => receipt.status === 'accepted' || receipt.status === 'running';
const attention = (receipt: Receipt) => receipt.status === 'unknown' || receipt.status === 'failed';
const time = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const date = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
function formatDate(value: number) {
  const updated = new Date(value);
  if (!Number.isFinite(updated.valueOf())) return '';
  return (updated.toDateString() === new Date().toDateString() ? time : date).format(updated);
}
const ReceiptRow = memo(function ReceiptRow({ receipt, run }: { receipt: PanelReceipt; run: Run }) {
  const [expanded, setExpanded] = useState(false);
  const { status, source, completed, total, results, detail, id } = receipt;
  const names = receipt.steps?.map((step) => steps[step]);
  const headline = names?.length
    ? names.slice(0, 3).join(' → ') + (names.length > 3 ? ' …' : '')
    : '动作记录';
  const bubble = source === 'channel' && receipt.steps?.length === 1 && receipt.steps[0] === 'say';
  const dismissed = bubble && status === 'cancelled' && !detail;
  const next = names?.[completed];
  return (
    <article className="receipt" data-status={status}>
      <details
        onToggle={(event) => setExpanded(event.currentTarget.open)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !event.currentTarget.open || event.nativeEvent.isComposing)
            return;
          event.preventDefault();
          event.currentTarget.open = false;
          event.currentTarget.querySelector('summary')?.focus({ preventScroll: true });
        }}
      >
        <summary>
          <span className="receipt-top">
            <span className={'status-pill ' + status}>{dismissed ? '已收起' : labels[status]}</span>
            <strong>{bubble ? '回复气泡' : headline}</strong>
            <Icon name="right" />
          </span>
          <span className="receipt-info">
            <span>{sources[source]}</span>
            <span>
              {dismissed ? '对话内容不受影响' : completed + ' / ' + total + ' 步'}
              {status === 'running' && next && total > 1 ? ' · ' + next : ''}
            </span>
            {source === 'agent' && (
              <code title={id} className="receipt-id">
                {id}
              </code>
            )}
            <time title={new Date(receipt.updatedAt).toLocaleString('zh-CN')}>
              {formatDate(receipt.updatedAt)}
            </time>
          </span>
          {total > 1 && (
            <span aria-hidden="true" className="receipt-progress">
              {Array.from({ length: total }, (_, i) => (
                <i
                  key={i}
                  data-outcome={
                    results[i]?.outcome ??
                    (status === 'running' && i === completed ? 'running' : 'pending')
                  }
                />
              ))}
            </span>
          )}
          {attention(receipt) && (
            <span className="receipt-reason">
              {detail ? explain(detail) : '请先核对实际结果，避免重复执行。'}
            </span>
          )}
        </summary>
        {expanded && <ReceiptDetails receipt={receipt} run={run} />}
      </details>
    </article>
  );
});

const pageSize = 20;
function matches(row: PanelReceipt, query: string) {
  if (!query) return true;
  return [
    row.id,
    row.session,
    sources[row.source],
    labels[row.status],
    ...(row.steps?.map((step) => steps[step]) ?? []),
    row.detail && explain(row.detail),
  ].some((value) => value?.toLowerCase().includes(query));
}
export function Receipts({ receipts, run }: { receipts: PanelReceipt[]; run: Run }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [requested, setRequested] = useState(pageSize);
  const [readThrough, setReadThrough] = useState<number>();
  const [searching, setSearching] = useState(false);
  const [text, setText] = useState('');
  const view = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const query = text.trim().toLowerCase();
  const matching = receipts.filter((row) => matches(row, query));
  const groups = {
    all: matching,
    active: matching.filter(active),
    issues: matching.filter(attention),
    cancelled: matching.filter((r) => r.status === 'cancelled'),
  };
  const shown = groups[filter];
  // Once the reader scrolls down, insert incoming rows without unmounting the last
  // page item. Its open details, selection and keyboard focus must stay intact.
  const limit =
    readThrough === undefined
      ? requested
      : Math.max(requested, shown.findIndex((row) => row.rowId === readThrough) + 1);
  const lastRow = shown[Math.min(shown.length, limit) - 1]?.rowId;
  useEffect(() => {
    const host = view.current?.closest('.detail-scroll');
    if (!host) return;
    const remember = () => {
      if (host.scrollTop <= 1) setReadThrough(undefined);
      else if (readThrough !== lastRow) setReadThrough(lastRow);
    };
    host.addEventListener('scroll', remember);
    return () => host.removeEventListener('scroll', remember);
  }, [readThrough, lastRow]);
  const reset = () => {
    setReadThrough(undefined);
    setRequested(pageSize);
    view.current?.closest('.detail-scroll')?.scrollTo({ top: 0 });
  };
  const close = () => {
    setSearching(false);
    setText('');
    reset();
    searchToggle.current?.focus({ preventScroll: true });
  };
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || event.keyCode === 229) return;
      if (event.target instanceof Element && event.target.closest('dialog')) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        setSearching(true);
        search.current?.select();
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);
  return (
    <section
      className="receipts"
      ref={view}
      onKeyDown={(event) => {
        if (
          searching &&
          event.key === 'Escape' &&
          !event.defaultPrevented &&
          !event.nativeEvent.isComposing &&
          event.keyCode !== 229
        ) {
          event.preventDefault();
          close();
        }
      }}
    >
      {(receipts.length > 0 || searching) && (
        <div className="receipt-tools">
          <div className="receipt-filter segmented" role="group" aria-label="按执行状态筛选">
            {(Object.keys(filters) as Filter[]).map((key) => (
              <button
                key={key}
                className={filter === key ? 'selected' : ''}
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key);
                  reset();
                }}
              >
                {filters[key]}
                <small>{groups[key].length}</small>
              </button>
            ))}
          </div>
          <button
            className="icon-button"
            ref={searchToggle}
            aria-label={searching ? '关闭回执搜索' : '搜索回执'}
            aria-expanded={searching}
            aria-keyshortcuts="Control+f"
            title={searching ? '关闭搜索 · Esc' : '搜索回执 · Ctrl+F'}
            onClick={() => (searching ? close() : setSearching(true))}
          >
            <Icon name={searching ? 'close' : 'search'} />
          </button>
          {searching && (
            <input
              type="search"
              ref={search}
              autoFocus
              value={text}
              maxLength={150}
              aria-label="搜索回执"
              placeholder="批次号、任务、来源或动作"
              onChange={(event) => {
                setText(event.target.value);
                reset();
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229)
                  return;
                event.preventDefault();
                const first = view.current?.querySelector<HTMLDetailsElement>('.receipt details');
                if (!first) return;
                first.open = true;
                first.querySelector('summary')?.focus();
              }}
            />
          )}
        </div>
      )}
      {!shown.length && (
        <div className="empty chat-empty">
          <span className="empty-icon">
            <Icon name={query ? 'search' : filter === 'issues' ? 'check' : 'history'} />
          </span>
          <strong>
            {query
              ? '没有匹配的回执'
              : filter === 'all'
                ? '还没有执行记录'
                : filter === 'issues'
                  ? '没有需要查看的异常'
                  : filter === 'active'
                    ? '当前没有进行中的动作'
                    : '没有已取消的动作'}
          </strong>
          <p>
            {query
              ? matching.length
                ? '切换到全部可查看其他状态的匹配记录。'
                : '试试其他关键词，或缩短输入的批次号。'
              : filter === 'all'
                ? 'Agent 发起动作后，可以在这里查看每一步的结果。'
                : '切换到全部可查看其他记录。'}
          </p>
        </div>
      )}
      {shown.slice(0, limit).map((receipt) => (
        <ReceiptRow key={receipt.rowId} receipt={receipt} run={run} />
      ))}
      {shown.length > limit && (
        <button
          className="receipt-more"
          onClick={(event) => {
            const keyboard = event.detail === 0;
            setRequested(limit + pageSize);
            setReadThrough(shown[Math.min(shown.length, limit + pageSize) - 1]?.rowId);
            if (keyboard)
              requestAnimationFrame(() =>
                view.current?.querySelectorAll<HTMLElement>('.receipt summary')[limit]?.focus(),
              );
          }}
        >
          再显示 {Math.min(pageSize, shown.length - limit)} 条 · 已显示 {limit}/{shown.length}
        </button>
      )}
    </section>
  );
}
