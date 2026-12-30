import type { CompanionState, CompanionUpdate, PanelUpdate, Snapshot } from '../contracts/client';

/** Ignore delayed previews/settings for a model that has since been replaced. */
export function mergeCompanionUpdate(
  previous: CompanionState,
  patch: CompanionUpdate,
): CompanionState {
  const { adjustment, ...fields } = patch;
  const current = previous.appearance;
  if (
    adjustment &&
    current &&
    current.revision === adjustment.revision &&
    current.skin.id === adjustment.skinId
  ) {
    const { scale, bindings } = adjustment;
    fields.appearance = {
      ...current,
      scale,
      skin: bindings ? { ...current.skin, bindings } : current.skin,
    };
  }
  return { ...previous, ...fields };
}

export function panelAdjustment(
  previous: Snapshot,
  change: NonNullable<PanelUpdate['adjustment']>,
): Partial<Snapshot> {
  const { appearance, model } = previous;
  if (model?.revision !== change.revision || appearance.skinId !== change.skinId) return {};
  const { scale, bindings, desktopRevision, behaviors } = change;
  const skins = bindings
    ? appearance.skins.map((skin) => (skin.id === change.skinId ? { ...skin, bindings } : skin))
    : appearance.skins;
  return {
    desktopRevision,
    appearance: { ...appearance, scale, skins },
    ...(bindings ? { model: { ...model, bindings } } : {}),
    ...(behaviors ? { behaviors } : {}),
  };
}
