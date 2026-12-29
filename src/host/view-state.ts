import type { BrowserWindow } from 'electron';
import type { CompanionState, Snapshot } from '../contracts/client';
import type { ConnectionState } from '../contracts/channel';
import type { AnelfClient } from '../integrations/anelf/client';
import type { ConnectionService } from '../integrations/anelf/connection';
import type { Settings } from '../integrations/anelf/settings';
import type { Controller } from '../runtime/controller';
import type { Journal } from '../runtime/journal';
import type { BehaviorPreferences } from '../skins/behavior-settings';
import type { SkinCatalog } from '../skins/catalog';
import type { Updater } from '../updates/updater';

interface Context {
  panel: BrowserWindow;
  pet: BrowserWindow;
  controller: Controller;
  journal: Journal;
  anelf: AnelfClient;
  connection: ConnectionService;
  updater: Updater;
  settings: Settings;
  skins: SkinCatalog;
  behaviors: BehaviorPreferences;
  apiUrl: string;
  dataDirectory: string;
  secureStorage: boolean;
  quitting(): boolean;
}

/** Full snapshots are for startup and window restores. Live events replace only their own fields. */
export function connectViews(context: Context) {
  const {
    panel,
    pet,
    controller,
    journal,
    anelf,
    connection,
    updater,
    settings,
    skins,
    behaviors,
    quitting,
  } = context;
  const available = () => !quitting() && !panel.isDestroyed() && panel.isVisible();
  const updatePanel = (read: () => Partial<Snapshot>) => {
    if (available()) panel.webContents.send('app:state', read());
  };
  const updatePet = (change: Partial<CompanionState>) => {
    if (!quitting() && !pet.isDestroyed()) pet.webContents.send('pet:state', change);
  };
  const target = () => ({
    settingsRevision: connection.revision,
    conversationKey: connection.conversationKey,
    connectionUpdating: connection.updating,
  });
  const viewport = () => {
    const { width, height } = pet.getBounds();
    return { width, height };
  };
  const appearance = () => {
    const catalog = skins.snapshot();
    const selected = catalog.skins.find((skin) => skin.id === catalog.skinId)!;
    return {
      appearance: { ...catalog, skins: catalog.skins.map((skin) => behaviors.resolve(skin)) },
      behaviors: behaviors.snapshot(selected),
      model: controller.models.snapshot(),
    };
  };
  const current = () => {
    const { skin, scale } = skins.current();
    return { skin: behaviors.resolve(skin), scale, revision: controller.models.revision! };
  };
  const snapshot = (): Snapshot => ({
    visible: panel.isVisible(),
    ...target(),
    ...appearance(),
    connection: anelf.snapshot(),
    receipts: journal.summaries(),
    agentBusy: controller.hasWork('external'),
    settings: settings.view(),
    apiUrl: context.apiUrl,
    petViewport: viewport(),
    dataDirectory: context.dataDirectory,
    update: updater.snapshot(),
    secureStorage: context.secureStorage,
  });
  const companion = (): CompanionState => ({
    visible: pet.isVisible(),
    ...anelf.live(),
    ...target(),
    appearance: current(),
    active: controller.active,
  });
  let watchingDraft = false,
    watchingReceipts = false;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  let lastBusy = controller.hasWork('external'),
    lastActive = controller.active;
  const publishReceipts = () => {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (watchingReceipts) updatePanel(() => ({ receipts: journal.summaries() }));
  };
  const publishChannel = (state?: ConnectionState) => {
    clearTimeout(draftTimer);
    draftTimer = undefined;
    const ids = target();
    updatePanel(() => ({
      ...ids,
      settings: settings.view(),
      connection: state ?? anelf.snapshot(),
    }));
    updatePet({ ...ids, ...anelf.live() });
  };
  panel.on('show', () => updatePanel(snapshot));
  // Chromium can still report 'visible' for a hidden transparent Electron window.
  panel.on('hide', () => {
    if (!quitting() && !panel.isDestroyed())
      panel.webContents.send('app:state', { visible: false });
  });
  panel.webContents.on('did-start-loading', () => {
    watchingDraft = false;
    watchingReceipts = false;
  });
  pet.on('show', () => updatePet(companion()));
  pet.on('hide', () => updatePet({ visible: false }));
  pet.on('resize', () => updatePanel(() => ({ petViewport: viewport() })));
  controller.on('receipt', () => {
    const active = controller.active,
      busy = controller.hasWork('external');
    if (active !== lastActive) updatePet({ active });
    if (busy !== lastBusy) updatePanel(() => ({ agentBusy: busy }));
    lastActive = active;
    lastBusy = busy;
    // Accepted, running and completed steps often arrive within the same frame.
    if (watchingReceipts && available()) receiptTimer ??= setTimeout(publishReceipts, 24);
  });
  anelf.on('state', publishChannel);
  connection.on('state', () => publishChannel());
  anelf.on('draft', () => {
    draftTimer ??= setTimeout(() => {
      draftTimer = undefined;
      if (quitting()) return;
      const { draft } = anelf.live();
      if (!pet.isDestroyed() && pet.isVisible()) pet.webContents.send('app:draft', draft);
      if (watchingDraft && available()) panel.webContents.send('app:draft', draft);
    }, 32);
  });
  updater.on('state', () => updatePanel(() => ({ update: updater.snapshot() })));
  const publishAppearance = () => {
    updatePanel(appearance);
    updatePet({ appearance: current() });
  };
  controller.models.on('change', (kind: string) => {
    if (kind === 'status') updatePanel(() => ({ model: controller.models.snapshot() }));
    else publishAppearance();
  });
  return {
    snapshot,
    companion,
    publishAppearance,
    watchDraft(enabled: boolean) {
      watchingDraft = enabled;
      if (enabled && available()) panel.webContents.send('app:draft', anelf.live().draft);
    },
    watchReceipts(enabled: boolean) {
      watchingReceipts = enabled;
      publishReceipts();
    },
    close() {
      clearTimeout(draftTimer);
      clearTimeout(receiptTimer);
    },
  };
}
