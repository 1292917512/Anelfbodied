import { useLayoutEffect, useRef } from 'react';
import type { UpdateState } from '../../contracts/update';
import { productName } from '../../shared/product';
import { Icon } from '../components/Icon';

function bytes(value: number) {
  if (value < 1024) return value + ' B';
  if (value < 1048576) return (value / 1024).toFixed(1) + ' KiB';
  return (value / 1048576).toFixed(1) + ' MiB';
}

const labels: Record<UpdateState['phase'], string> = {
  idle: '检查更新',
  checking: '检查中…',
  current: '检查更新',
  available: '下载更新',
  downloading: '下载中…',
  ready: '重启并升级',
  installing: '准备升级…',
  error: '重新检查',
};

export function UpdatePanel({
  state,
  run,
}: {
  state: UpdateState;
  run(task: () => Promise<unknown>): void;
}) {
  const { phase, received, total, detail } = state;
  const card = useRef<HTMLElement>(null);
  const reveal = useRef(false);
  useLayoutEffect(() => {
    if (!reveal.current) return;
    reveal.current = false;
    card.current?.scrollIntoView({ block: 'nearest' });
  }, [phase]);
  const downloading = phase === 'downloading';
  const pending = phase === 'checking' || downloading || phase === 'installing';
  const action = phase === 'ready' ? 'install' : phase === 'available' ? 'download' : 'check';
  const percent = total ? Math.min(100, Math.floor((received * 100) / total)) : undefined;
  const progress =
    percent === undefined
      ? bytes(received)
      : percent + '% · ' + bytes(received) + ' / ' + bytes(total);
  return (
    <section ref={card} className="update-card" aria-label="应用更新" data-phase={phase}>
      <div className="update-row">
        <div>
          <strong>{productName}</strong>
          <span>
            v{state.currentVersion}
            {state.nextVersion ? ' → v' + state.nextVersion : ''}
          </span>
        </div>
        <button
          className={action === 'check' ? undefined : 'primary'}
          disabled={!state.supported || pending}
          aria-busy={pending}
          onClick={() => {
            reveal.current = true;
            run(() => window.embodied.update(action));
          }}
        >
          {labels[phase]}
        </button>
      </div>
      {downloading && (
        <progress
          max={total || 1}
          value={total ? received : undefined}
          aria-label="更新下载进度"
          aria-valuetext={progress}
        />
      )}
      {(downloading || phase === 'checking') && (
        <div className="update-row update-progress">
          <small>{downloading ? progress : '正在获取发布信息…'}</small>
          <button
            className="text-button"
            onClick={() => run(() => window.embodied.update('cancel'))}
          >
            {downloading ? '取消下载' : '取消检查'}
          </button>
        </div>
      )}
      {phase === 'available' && total > 0 && (
        <p>安装包大小 {bytes(total)}，下载后可自行选择重启时间。</p>
      )}
      {phase === 'ready' && (
        <p className="update-ready" role="status">
          <Icon name="check" />
          安装包已下载，重启前会再次校验。
        </p>
      )}
      {detail && <p role={phase === 'error' ? 'alert' : 'status'}>{detail}</p>}
      {!state.supported && <p>开发模式下通过源码更新</p>}
    </section>
  );
}
