import { useState } from 'react';
import type { Action, Receipt } from '../../protocol/schema';
import type { PanelReceipt } from '../../contracts/client';
import { Icon } from '../components/Icon';

const labels: Record<Receipt['status'], string> = {
  accepted: '排队中',
  running: '执行中',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败',
  unknown: '未确认',
};
const steps: Record<Action['action'], string> = {
  say: '说话',
  ask: '提问',
  move: '移动',
  emote: '表情',
  perform: '模型动作',
};
const sources = { agent: 'Agent', preview: '动作预览', channel: '频道' };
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
const descriptions: Record<string, string> = {
  'Question timed out without an answer': '等待回答超时，没有收到用户输入。',
  'Question dismissed by user': '用户取消了提问，未提交回答。',
  'User moved the pet': '用户拖动了桌宠，已停止当前动作。',
  'Command expired in queue': '等待时间超过了这批动作的有效期。',
  'Command deadline exceeded': '执行时间超过了这批动作的有效期。',
  'Client restarted before execution was confirmed': '应用重启前没有确认结果。请先核对执行情况。',
  'Receipt could not be persisted': '回执保存失败，请先核对执行情况。',
  'Renderer process exited': '桌宠窗口意外退出，请先核对执行情况。',
};
const explain = (value: string) =>
  Object.hasOwn(descriptions, value) ? descriptions[value] : value;
function ReceiptRow({ receipt, run }: { receipt: PanelReceipt; run: Run }) {
  const [cancelling, setCancelling] = useState(false);
  const { status, source, completed, total, results, detail, id, session } = receipt;
  const names = receipt.steps?.map((step) => steps[step]);
  const headline = names?.length
    ? names.slice(0, 3).join(' → ') + (names.length > 3 ? ' …' : '')
    : '动作记录';
  const inProgress = active(receipt);
  const bubble = source === 'channel' && receipt.steps?.length === 1 && receipt.steps[0] === 'say';
  const dismissed = bubble && status === 'cancelled' && !detail;
  const next = names?.[completed];
  return (
    <article className="receipt" data-status={status}>
      <details>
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
        <ol>
          {Array.from({ length: total }, (_, i) => {
            const result = results[i];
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
                {result?.answer && <p className="result">回答 · {result.answer}</p>}
                {result?.detail && result.detail !== detail && (
                  <p className="result">{explain(result.detail)}</p>
                )}
              </li>
            );
          })}
        </ol>
        {detail && !attention(receipt) && <p className="result">{explain(detail)}</p>}
        <dl>
          <dt>批次</dt>
          <dd>
            <code>{id}</code>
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
      </details>
    </article>
  );
}
export function Receipts({ receipts, run }: { receipts: PanelReceipt[]; run: Run }) {
  const [filter, setFilter] = useState<Filter>('all');
  const groups = {
    all: receipts,
    active: receipts.filter(active),
    issues: receipts.filter(attention),
    cancelled: receipts.filter((r) => r.status === 'cancelled'),
  };
  const shown = groups[filter];
  return (
    <section className="receipts">
      {receipts.length > 0 && (
        <div className="receipt-filter segmented" role="group" aria-label="按执行状态筛选">
          {(Object.keys(filters) as Filter[]).map((key) => (
            <button
              key={key}
              className={filter === key ? 'selected' : ''}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {filters[key]}
              <small>{groups[key].length}</small>
            </button>
          ))}
        </div>
      )}
      {!shown.length && (
        <div className="empty chat-empty">
          <span className="empty-icon">
            <Icon name={filter === 'issues' ? 'check' : 'history'} />
          </span>
          <strong>
            {filter === 'all'
              ? '还没有执行记录'
              : filter === 'issues'
                ? '没有需要查看的异常'
                : filter === 'active'
                  ? '当前没有进行中的动作'
                  : '没有已取消的动作'}
          </strong>
          <p>
            {filter === 'all'
              ? 'Agent 发起动作后，可以在这里查看每一步的结果。'
              : '切换到全部可查看其他记录。'}
          </p>
        </div>
      )}
      {shown.map((receipt) => (
        <ReceiptRow
          key={JSON.stringify([receipt.source, receipt.id, receipt.session])}
          receipt={receipt}
          run={run}
        />
      ))}
    </section>
  );
}
