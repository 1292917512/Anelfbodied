import { useMemo, useState } from 'react';
import type { Skin } from '../../model/schema';
import type { BehaviorSettings } from '../../behavior/settings';
import { matchingActions, hasAudio } from '../../model/action-search';
import { Icon } from '../components/Icon';

const pageSize = 30;

export function BehaviorPanel({
  revision,
  skin,
  settings,
  run,
  preview,
  clear,
  playing,
  ready,
}: {
  skin: Skin;
  revision: string;
  settings: BehaviorSettings;
  run(task: () => Promise<unknown>): void;
  preview(id: string): void;
  clear(): void;
  playing: string;
  ready: boolean;
}) {
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const byName = useMemo(
    () => new Map(opened ? skin.actions.map((item) => [item.name, item]) : []),
    [opened, skin.actions],
  );
  const matches = useMemo(
    () => (opened ? matchingActions(skin.actions, query) : []),
    [opened, skin.actions, query],
  );
  const page = matches.slice(offset, offset + pageSize).map((i) => skin.actions[i]!);
  const overrides = Object.keys(settings.overrides);
  const set = (id: string, action: string | null) =>
    run(() => window.embodied.setBehaviors({ skinId: skin.id, patch: { [id]: action } }, revision));
  return (
    <details
      className="disclosure behavior-settings"
      onToggle={(event) => {
        setOpened(event.currentTarget.open);
        if (!event.currentTarget.open) {
          clear();
          setQuery('');
          setOffset(0);
        }
      }}
    >
      <summary>
        交互与行为{' '}
        <small>{overrides.length ? '已自定义 ' + overrides.length + ' 项' : '跟随皮肤'}</small>
      </summary>
      {opened && (
        <>
          <p className="hint">点播放按钮在上方静音试播。选择后立即应用，只影响当前形象。</p>
          {skin.actions.length > 20 && (
            <input
              type="search"
              aria-label="筛选可选动作"
              placeholder="按名称或描述筛选动作"
              maxLength={80}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setOffset(0);
              }}
            />
          )}
          {(!!query || matches.length > pageSize) && (
            <div className="binding-pages">
              <span role="status">
                {matches.length > pageSize
                  ? `动作 ${offset + 1}–${offset + page.length} / ${matches.length}`
                  : matches.length
                    ? `匹配 ${matches.length} 个动作`
                    : '没有匹配的动作，已保留当前选项。'}
              </span>
              {matches.length > pageSize && (
                <>
                  <button disabled={!offset} onClick={() => setOffset(offset - pageSize)}>
                    上一组
                  </button>
                  <button
                    disabled={offset + pageSize >= matches.length}
                    onClick={() => setOffset(offset + pageSize)}
                  >
                    下一组
                  </button>
                </>
              )}
            </div>
          )}
          <div className="behavior-mappings">
            {settings.presets.map((preset) => {
              const override = settings.overrides[preset.id];
              const unavailable = !!override && !byName.has(override);
              const current = override ? byName.get(override) : undefined;
              const defaultAction = settings.defaults[preset.id];
              const disabled = override === '' || !ready;
              const playingThis = playing === preset.id;
              const choices = current && !page.includes(current) ? [current, ...page] : page;
              const fallback = defaultAction
                ? '皮肤默认 · ' + (byName.get(defaultAction)?.description || defaultAction)
                : '自动反馈';
              return (
                <div className="behavior-row" key={preset.id}>
                  <span>
                    {preset.name}
                    <small>{preset.description}</small>
                  </span>
                  <select
                    aria-label={preset.name + '动作'}
                    title={
                      override === ''
                        ? '不播放反馈'
                        : current?.description || current?.name || fallback
                    }
                    value={override === undefined ? 'default' : JSON.stringify(override)}
                    onChange={(event) => {
                      clear();
                      set(
                        preset.id,
                        event.target.value === 'default' ? null : JSON.parse(event.target.value),
                      );
                    }}
                  >
                    <option value="default">{fallback}</option>
                    <option value={'""'}>不播放反馈</option>
                    {unavailable && (
                      <option disabled value={JSON.stringify(override)}>
                        原动作已移除（使用默认）
                      </option>
                    )}
                    {choices.map((action) => (
                      <option key={action.name} value={JSON.stringify(action.name)}>
                        {(action.description || action.name) + (hasAudio(action) ? ' · 有声' : '')}
                      </option>
                    ))}
                  </select>
                  <button
                    className="icon-button"
                    title={playingThis ? '停止试播' : '静音试播 · ' + preset.name}
                    aria-label={(playingThis ? '停止试播' : '试播') + preset.name}
                    aria-pressed={playingThis}
                    disabled={disabled}
                    onClick={() => (playingThis ? clear() : preview(preset.id))}
                  >
                    <Icon name={playingThis ? 'stop' : 'play'} />
                  </button>
                  {override !== undefined && (
                    <button
                      className="icon-button reset-binding"
                      title={'恢复' + preset.name + '默认设置'}
                      aria-label={'恢复' + preset.name + '默认设置'}
                      onClick={() => {
                        clear();
                        set(preset.id, null);
                      }}
                    >
                      <Icon name="reset" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          {!!overrides.length && (
            <button
              className="text-button"
              onClick={() => {
                clear();
                run(() =>
                  window.embodied.setBehaviors(
                    {
                      skinId: skin.id,
                      patch: Object.fromEntries(overrides.map((id) => [id, null])),
                    },
                    revision,
                  ),
                );
              }}
            >
              恢复此形象的默认行为
            </button>
          )}
        </>
      )}
    </details>
  );
}
