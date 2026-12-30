import { it, expect } from 'vitest';
import type { Snapshot, CompanionState } from '../src/contracts/client';
import { mergeCompanionUpdate } from '../src/shared/appearance-update';
import { mergePanelUpdate } from '../src/shared/connection-update';

const selection = { skinId: 'selected', revision: 'new', scale: 1.35 };
const actions = Array.from({ length: 1000 }, (_, index) => ({
  name: 'act-' + index,
  description: 'sample',
  durationMs: 500,
  kind: 'pose',
}));
const skin = {
  id: selection.skinId,
  type: 'png',
  name: 'Selected',
  actions,
  bindings: {},
  model: {},
  author: '',
  license: '',
  builtin: true,
};
const appearanceState: Pick<Snapshot, 'desktopRevision' | 'appearance' | 'model'> = {
  desktopRevision: 'last',
  appearance: { skinId: skin.id, scale: 1, types: [], skins: [skin, { ...skin, id: 'other' }] },
  model: { ...selection, type: 'png', name: 'Selected', status: 'ready', actions, bindings: {} },
};
const panel = appearanceState as Snapshot;
const companion: CompanionState = {
  active: false,
  status: 'offline',
  busy: false,
  detail: '',
  draft: '',
  appearance: { revision: 'new', scale: 1, skin },
};

it('updates scale without replacing skins and applies a mapping without rebuilding the action list', () => {
  const scaled = mergePanelUpdate(panel, {
    adjustment: { ...selection, desktopRevision: 'changed' },
  });
  expect(scaled.desktopRevision).toBe('changed');
  expect(scaled.appearance.scale).toBe(1.35);
  expect(scaled.appearance.skins).toBe(panel.appearance.skins);
  expect(scaled.model).toBe(panel.model);
  const pet = mergeCompanionUpdate(companion, { adjustment: selection });
  expect(pet.appearance?.scale).toBe(1.35);
  expect(pet.appearance?.skin).toBe(skin);
  const bindings = { touch: 'act-7' };
  const adjustment = {
    ...selection,
    bindings,
    desktopRevision: 'mapped',
    behaviors: { overrides: bindings, presets: [], defaults: {} },
  };
  const mapped = mergePanelUpdate(scaled, { adjustment });
  expect(mapped.appearance.skins[1]).toBe(panel.appearance.skins[1]);
  expect(mapped.appearance.skins[0]?.actions).toBe(actions);
  expect(mapped.appearance.skins[0]?.bindings).toEqual(bindings);
  expect(mapped.model?.actions).toBe(actions);
  expect(mapped.model?.bindings).toEqual(bindings);
  expect(mapped.behaviors.overrides).toEqual(bindings);
  expect(mergeCompanionUpdate(pet, { adjustment }).appearance?.skin.bindings).toEqual(bindings);
  expect(skin.bindings).toEqual({});
});
it('discards obsolete adjustments even after switching back to the same skin', () => {
  for (const target of [{ revision: 'old' }, { skinId: 'other' }]) {
    const adjustment = {
      ...selection,
      ...target,
      desktopRevision: 'stale',
      bindings: { touch: 'act-5' },
    };
    const stale = mergePanelUpdate(panel, { adjustment });
    expect(stale.appearance).toBe(panel.appearance);
    expect(stale.desktopRevision).toBe(panel.desktopRevision);
    expect(stale.model).toBe(panel.model);
    expect(mergeCompanionUpdate(companion, { adjustment }).appearance).toBe(companion.appearance);
  }
});
