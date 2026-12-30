import { randomUUID } from 'node:crypto';
import { desktopPatchSchema, type SoundSettings } from '../contracts/desktop';
import type { BehaviorPreferences } from '../skins/behavior-settings';
import type { SkinCatalog } from '../skins/catalog';
import { petSize } from '../shared/pet-size';

interface Stores {
  skins: Pick<SkinCatalog, 'selection' | 'behaviorSource' | 'select' | 'describe'>;
  behaviors: Pick<BehaviorPreferences, 'prepare' | 'bindings' | 'snapshot'>;
  sound: { snapshot(): SoundSettings; replace(next: SoundSettings): void };
}
export interface SettingsChange {
  activation: boolean;
  scale?: number;
  bindings: boolean;
  sound: boolean;
  catalog: boolean;
}

/** The panel and MCP write through one synchronous, revision-checked preference boundary. */
export class DesktopSettings {
  private generation = randomUUID();
  constructor(
    private readonly stores: Stores,
    private readonly changed: (change: SettingsChange) => void,
  ) {}
  get revision(): string {
    return this.generation;
  }
  behaviorState() {
    const { skins, behaviors } = this.stores;
    const skin = skins.behaviorSource(skins.selection().skinId);
    return { behaviors: behaviors.snapshot(skin), bindings: behaviors.bindings(skin) };
  }
  snapshot() {
    const { skins, sound } = this.stores;
    const selected = skins.selection();
    const {
      bindings,
      behaviors: { presets, defaults, overrides },
    } = this.behaviorState();
    return {
      revision: this.revision,
      ...selected,
      ...sound.snapshot(),
      scaleRange: { min: petSize.minScale, max: petSize.maxScale },
      skins: skins.describe(),
      behaviors: presets,
      defaults,
      overrides,
      bindings,
    };
  }
  check(revision?: string) {
    if (revision !== undefined && revision !== this.revision)
      throw new Error('桌宠设置已更新，请按最新配置重新操作');
  }
  /** Import, relink and remove can replace the current model even when its id is unchanged. */
  catalogChanged(activation: boolean) {
    this.publish({ catalog: true, activation, bindings: false, sound: false });
  }
  configure(input: unknown) {
    const patch = desktopPatchSchema.parse(input);
    this.check(patch.expectedRevision);
    if (
      !Object.entries(patch).some(
        ([key, value]) => !key.startsWith('expected') && value !== undefined,
      )
    )
      throw new Error('请提供要更新的桌宠设置');
    if (patch.volume === 0 && patch.muted === false) throw new Error('音量为 0 时不能同时开启声音');
    const { skins, sound, behaviors } = this.stores;
    const before = skins.selection(),
      beforeAudio = sound.snapshot();
    if (patch.expectedSkinId !== undefined && patch.expectedSkinId !== before.skinId)
      throw new Error('形象已切换，请重新选择行为');
    const skinId = patch.skinId ?? before.skinId;
    const scale = patch.scale ?? before.scale;
    const nextAudio = {
      volume: patch.volume || beforeAudio.volume,
      muted: patch.muted ?? (patch.volume === undefined ? beforeAudio.muted : patch.volume === 0),
    };
    const activation = skinId !== before.skinId;
    const resize = scale !== before.scale;
    const audio = beforeAudio.muted !== nextAudio.muted || beforeAudio.volume !== nextAudio.volume;
    const selected = activation || patch.bindings ? skins.behaviorSource(skinId) : undefined;
    let applyBindings: (() => void) | undefined;
    if (selected && patch.bindings) {
      const apply = behaviors.prepare(selected, { skinId, patch: patch.bindings });
      const { overrides } = behaviors.snapshot(selected);
      if (
        Object.entries(patch.bindings).some(
          ([key, value]) => overrides[key] !== (value ?? undefined),
        )
      )
        applyBindings = apply;
    }
    if (!activation && !resize && !audio && !applyBindings) return;
    // Each store atomically replaces its file. Restore earlier stores on a later I/O failure.
    const undo: Array<() => void> = [];
    try {
      if (activation || resize) {
        skins.select({ skinId, scale });
        undo.push(() => skins.select(before));
      }
      if (audio) {
        sound.replace(nextAudio);
        undo.push(() => sound.replace(beforeAudio));
      }
      applyBindings?.();
    } catch {
      let incomplete = false;
      for (const restore of undo.reverse()) {
        try {
          restore();
        } catch {
          incomplete = true;
        }
      }
      if (incomplete) {
        const current = skins.selection();
        this.publish({
          activation: before.skinId !== current.skinId,
          scale: current.scale,
          bindings: false,
          sound: true,
          catalog: false,
        });
        throw new Error('部分设置未能恢复，请重新读取设置并检查数据目录的写入权限');
      }
      throw new Error('无法保存桌宠设置，请检查数据目录的写入权限');
    }
    this.publish({
      activation,
      scale: resize ? scale : undefined,
      bindings: !!applyBindings,
      sound: audio,
      catalog: false,
    });
  }
  private publish(change: SettingsChange) {
    this.generation = randomUUID();
    this.changed(change);
  }
}
