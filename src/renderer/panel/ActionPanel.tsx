import { useEffect, useRef, useState } from 'react';
import {
  actionKinds,
  hasAudio,
  matchingActions,
  modelActionCounts,
} from '../../model/action-search';
import type { ModelCapabilities } from '../../protocol/model';
import { Icon } from '../components/Icon';

const categories = {
  pose: '姿势',
  animation: '序列帧',
  motion: '动作',
  expression: '表情',
  sound: '声音',
  audio: '带声音',
};
type Props = {
  model: ModelCapabilities;
  busy: boolean;
  run(task: () => Promise<unknown>): void;
};
function ActionBrowser({ model, busy, run }: Props) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('');
  const [limit, setLimit] = useState(20);
  const [playing, setPlaying] = useState('');
  const active = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const counts = modelActionCounts(model.actions);
  const matches = matchingActions(model.actions, query, kind);
  const options = [...actionKinds, 'audio' as const].filter((key) => counts[key]);
  const filter = () => {
    setLimit(20);
    if (list.current) list.current.scrollTop = 0;
  };
  const play = (name: string) => {
    if (active.current) return;
    active.current = true;
    setPlaying(name);
    run(async () => {
      try {
        await window.embodied.previewAction(name, model.revision);
      } finally {
        active.current = false;
        setPlaying('');
      }
    });
  };
  useEffect(
    () => () => {
      if (active.current) void window.embodied.stopPreview().catch(() => {});
    },
    [],
  );
  return (
    <>
      <p className="hint" role="status">
        {busy
          ? '桌宠正在执行任务，结束后即可预览。'
          : model.status !== 'ready'
            ? '请等待模型就绪。'
            : counts.audio
              ? '在桌宠上播放。带扬声器标记的动作会发声。'
              : '在桌宠上播放，收到新任务时自动结束。'}
      </p>
      {model.actions.length > 5 && (
        <div className="action-tools">
          <input
            type="search"
            aria-label="搜索动作"
            maxLength={80}
            value={query}
            placeholder="搜索名称或描述"
            onChange={(e) => {
              setQuery(e.target.value);
              filter();
            }}
          />
          {options.length > 1 && (
            <select
              aria-label="动作类别"
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                filter();
              }}
            >
              <option value="">全部类别</option>
              {options.map((category) => (
                <option key={category} value={category}>
                  {categories[category]} · {counts[category]}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      {playing && (
        <div className="action-playing" role="status">
          <span>正在预览 · {playing}</span>
          <button onClick={() => run(() => window.embodied.stopPreview())}>
            <Icon name="stop" />
            停止预览
          </button>
        </div>
      )}
      {!matches.length && <p className="hint">没有匹配的动作，试试其他关键词或类别。</p>}
      <div className="model-action-list" ref={list}>
        {matches.slice(0, limit).map((index) => {
          const action = model.actions[index]!;
          const label = action.description || action.name;
          const voiced = hasAudio(action);
          return (
            <button
              key={action.name}
              title={label}
              aria-label={'预览 ' + label + (voiced ? '，带声音' : '')}
              aria-pressed={playing === action.name}
              disabled={!!playing || busy || model.status !== 'ready'}
              onClick={() => play(action.name)}
            >
              <Icon name={voiced ? 'volume' : 'play'} />
              <span>
                {label}
                {label !== action.name && <small className="action-name">{action.name}</small>}
              </span>
              <small>{(action.durationMs / 1000).toFixed(1)} 秒</small>
            </button>
          );
        })}
        {matches.length > limit && (
          <button className="show-more" onClick={() => setLimit((previous) => previous + 20)}>
            显示更多 · 还有 {matches.length - limit} 个
          </button>
        )}
      </div>
    </>
  );
}
export function ActionPanel(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="disclosure model-actions"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        预览动作 <small>{props.model.actions.length} 个</small>
      </summary>
      {open && <ActionBrowser {...props} key={props.model.revision} />}
    </details>
  );
}
