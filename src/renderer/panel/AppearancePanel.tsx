import type { Appearance } from '../../model/schema';
import { SkinSprite } from '../components/SkinSprite';
import { useEffect, useRef, useState } from 'react';
import { useBehavior } from '../pet/useBehavior';
import { fullModelBounds } from '../../shared/geometry';
import { ActionPanel } from './ActionPanel';
import { ModelView } from '../components/ModelView';
import type { ModelCapabilities } from '../../protocol/model';
import { ModelLibraryPanel } from './ModelLibraryPanel';
import { AppearanceSizeControl } from './AppearanceSizeControl';
import { hasAudio } from '../../model/action-search';
import type { SoundSettings } from '../../contracts/client';
import { useSliderPreview } from './useSliderPreview';
import { BehaviorPanel } from './BehaviorPanel';
import type { BehaviorSettings } from '../../behavior/settings';
import type { Size } from '../../shared/geometry';

export function AppearancePanel({
  revision,
  appearance,
  sound,
  run,
  model,
  viewport,
  behaviors,
  busy,
  visible,
}: {
  visible: boolean;
  revision: string;
  busy: boolean;
  appearance: Appearance;
  sound: SoundSettings;
  viewport: Size;
  model?: ModelCapabilities;
  behaviors: BehaviorSettings;
  run: (task: () => Promise<unknown>) => void;
}) {
  const selected = appearance.skins.find((skin) => skin.id === appearance.skinId)!;
  const volume = useSliderPreview(
    sound.muted ? 0 : sound.volume,
    0,
    100,
    window.embodied.previewVolume,
    (next) => run(() => window.embodied.setVolume(next, revision)),
  );
  const [type, setType] = useState('all');
  const [confirm, setConfirm] = useState('');
  const removeButton = useRef<HTMLButtonElement>(null);
  const sample = useBehavior(selected, [], false, () => fullModelBounds, 'preview', visible);
  useEffect(() => setConfirm(''), [selected.id, visible]);
  const filtered = appearance.skins.filter((skin) => type === 'all' || skin.type === type);
  const cancelRemove = () => {
    setConfirm('');
    requestAnimationFrame(() => removeButton.current?.focus());
  };
  return (
    <section className="appearance-view">
      <div
        className="behavior-workspace"
        onFocusCapture={(event) => {
          const field = event.target;
          if (!field.matches(':focus-visible')) return;
          const dock = event.currentTarget.querySelector('.preview-dock');
          if (dock && field.getBoundingClientRect().top < dock.getBoundingClientRect().bottom) {
            field.scrollIntoView({ block: 'start' });
          }
        }}
      >
        <div className="preview-dock">
          <div className="appearance-hero" data-preview={sample.id}>
            <div className="skin-preview">
              <span className="skin-frame" ref={sample.frame}>
                {visible && (
                  <ModelView
                    skin={selected}
                    revision={model?.revision ?? selected.id}
                    behavior={sample.id}
                    sequence={sample.sequence}
                    muted
                  />
                )}
              </span>
              {sample.mark && (
                <span
                  className="behavior-mark"
                  key={sample.sequence + sample.id}
                  aria-hidden="true"
                >
                  {sample.mark}
                </span>
              )}
            </div>
            <div>
              <h2 title={selected.name}>{selected.name}</h2>
              <p className="hint">
                {appearance.types.find((type) => type.id === selected.type)?.name ?? selected.type}{' '}
                · {selected.actions.length} 个动作
              </p>
              <span className={'model-status ' + (model?.status ?? 'loading')} role="status">
                {model?.status === 'error'
                  ? '加载失败'
                  : model?.status !== 'ready'
                    ? '正在加载…'
                    : sample.sequence
                      ? '试播 · ' +
                        (behaviors.presets.find((preset) => preset.id === sample.id)?.name ??
                          sample.id)
                      : '已就绪'}
              </span>
            </div>
          </div>
        </div>
        {model?.status === 'error' && (
          <div className="model-status error">
            <button onClick={() => run(() => window.embodied.reloadModel())}>重新加载</button>
            <details>
              <summary>查看原因</summary>
              <p>{model.detail}</p>
            </details>
          </div>
        )}
        <AppearanceSizeControl
          key={'size-' + selected.id}
          scale={appearance.scale}
          viewport={viewport}
          change={(scale) =>
            run(() => window.embodied.setAppearance({ scale, expectedRevision: revision }))
          }
        />
        {selected.actions.some(hasAudio) && (
          <label className="sound-level">
            桌宠音量
            <input
              {...volume.range}
              aria-label="桌宠音量"
              aria-valuetext={volume.current ? volume.current + '%' : '静音'}
            />
            <span>{volume.current ? volume.current + '%' : '静音'}</span>
          </label>
        )}
        <BehaviorPanel
          revision={revision}
          key={'behavior-' + selected.id}
          skin={selected}
          settings={behaviors}
          run={run}
          preview={sample.trigger}
          clear={sample.clear}
          playing={sample.sequence ? sample.id : ''}
          ready={model?.status === 'ready'}
        />
      </div>
      <details
        className="disclosure skin-chooser"
        onToggle={(event) => {
          if (!event.currentTarget.open) setConfirm('');
        }}
      >
        <summary>
          更换形象 <small>{appearance.skins.length} 个</small>
        </summary>
        <label className="model-type-filter">
          模型类型
          <select
            aria-label="模型类型"
            value={type}
            onChange={(event) => setType(event.target.value)}
          >
            <option value="all">全部类型</option>
            {appearance.types.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <div className="skin-list">
          {!filtered.length && (
            <p className="hint">还没有这个类型的形象。可以导入文件夹或从模型库添加。</p>
          )}
          {filtered.map((skin) => (
            <button
              className={skin.id === appearance.skinId ? 'selected' : ''}
              key={skin.id}
              aria-pressed={skin.id === appearance.skinId}
              onClick={() =>
                run(() =>
                  window.embodied.setAppearance({ skinId: skin.id, expectedRevision: revision }),
                )
              }
            >
              <span className="skin-thumbnail">
                <SkinSprite skin={skin} />
              </span>
              <span>{skin.name}</span>
              <small>{skin.builtin ? '内置' : skin.linked ? '引用' : '已导入'}</small>
            </button>
          ))}
        </div>
        {confirm === selected.id && !selected.builtin ? (
          <div
            className="remove-confirm"
            role="group"
            aria-label="确认移除皮肤"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                cancelRemove();
              }
            }}
          >
            <strong>移除「{selected.name}」？</strong>
            <p>
              {selected.linked
                ? '将移除本地引用和行为设置，保留源文件。'
                : '将删除应用内的皮肤副本和行为设置，保留导入前的原文件。'}
            </p>
            <div className="button-row">
              <button autoFocus onClick={cancelRemove}>
                取消
              </button>
              <button
                className="danger"
                onClick={() => run(() => window.embodied.removeSkin(selected.id))}
              >
                确认移除
              </button>
            </div>
          </div>
        ) : (
          <div className="button-row">
            <button className="primary" onClick={() => run(() => window.embodied.importSkin())}>
              导入皮肤文件夹
            </button>
            {!selected.builtin && (
              <button ref={removeButton} onClick={() => setConfirm(selected.id)}>
                移除皮肤
              </button>
            )}
          </div>
        )}
      </details>
      {model && <ActionPanel model={model} busy={busy} run={run} />}
      <ModelLibraryPanel activeSkin={selected.linked ? selected.id : undefined} />
      <details className="disclosure">
        <summary>资源与开发</summary>
        <p className="hint">
          {selected.author}
          {selected.license ? ` · ${selected.license}` : ''}
        </p>
        {selected.notices?.map((notice) => (
          <p key={notice} className="hint">
            {notice}
          </p>
        ))}
        <p className="hint">支持 PNG、序列帧与 Live2D Cubism 3+；切换形象会停止旧模型动作。</p>
        <div className="button-row">
          <button onClick={() => run(() => window.embodied.openLocation('skins'))}>
            打开皮肤目录
          </button>
          <button onClick={() => run(() => window.embodied.openLocation('skin-guide'))}>
            皮肤开发说明
          </button>
        </div>
      </details>
    </section>
  );
}
