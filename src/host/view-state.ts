import type { BrowserWindow } from 'electron';
import type { CompanionState, CompanionUpdate, PanelUpdate, Snapshot } from '../contracts/client';
import { connectionUpdate } from '../shared/connection-update';
import { receiptUpdate } from '../shared/receipt-update';
import type { ConnectionState } from '../contracts/channel';
import type { AnelfClient } from '../integrations/anelf/client';
import type { ConnectionService } from '../integrations/anelf/connection';
import type { Settings } from '../integrations/anelf/settings';
import type { Controller } from '../runtime/controller';
import type { Journal } from '../runtime/journal';
import type { BehaviorPreferences } from '../skins/behavior-settings';
import type { SkinCatalog } from '../skins/catalog';
import type { Updater } from '../updates/updater';
import type { SoundPreferences } from './sound';
import type { PanelQuestions } from './renderer-driver';
import type { DesktopSettings } from '../application/desktop-settings';
import type { McpAccess } from '../application/mcp-access';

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
  sound: SoundPreferences;
  preferences: DesktopSettings;
  access: McpAccess;
  questions: PanelQuestions;
  apiUrl: string;
  controlNotice?: string;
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
    sound,
    questions,
    quitting,
  } = context;
  const available = () => !quitting() && !panel.isDestroyed() && panel.isVisible();
  const updatePanel = (read: () => PanelUpdate) => {
    if (available()) panel.webContents.send('app:state', read());
  };
  const updatePet = (change: CompanionUpdate) => {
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
      desktopRevision: context.preferences.revision,
      behaviors: behaviors.snapshot(selected),
      model: controller.models.snapshot(),
    };
  };
  const current = () => {
    const { skin, scale } = skins.current();
    return { skin: behaviors.resolve(skin), scale, revision: controller.models.revision! };
  };
  let sent: Pick<Snapshot, 'conversationKey' | 'connection'> | undefined;
  const snapshot = (): Snapshot => ({
    visible: panel.isVisible(),
    question: panel.isVisible() ? questions.current : null,
    sound: sound.snapshot(),
    ...target(),
    ...appearance(),
    connection: anelf.snapshot(),
    receipts: journal.summaries(),
    agentBusy: controller.hasWork('external'),
    settings: settings.view(),
    apiUrl: context.apiUrl,
    mcpAccess: context.access.snapshot(),
    controlNotice: context.controlNotice,
    petViewport: viewport(),
    dataDirectory: context.dataDirectory,
    update: updater.snapshot(),
    secureStorage: context.secureStorage,
  });
  const companion = (): CompanionState => ({
    visible: pet.isVisible(),
    volume: sound.volume / 100,
    ...anelf.live(),
    ...target(),
    appearance: current(),
    active: controller.active,
  });
  let watchingDraft = false,
    watchingReceipts = false;
  let draftTimer: ReturnType<typeof setTimeout> | undefined;
  let receiptTimer: ReturnType<typeof setTimeout> | undefined;
  let sentReceipts: Snapshot['receipts'] | undefined;
  let lastBusy = controller.hasWork('external'),
    lastActive = controller.active;
  const publishReceipts = () => {
    clearTimeout(receiptTimer);
    receiptTimer = undefined;
    if (!watchingReceipts || !available()) return;
    const next = journal.summaries();
    if (sentReceipts?.length === next.length && next.every((row, i) => row === sentReceipts?.[i]))
      return;
    const change = receiptUpdate(sentReceipts, next);
    sentReceipts = next;
    updatePanel(() => change);
  };
  const publishChannel = (state?: ConnectionState) => {
    clearTimeout(draftTimer);
    draftTimer = undefined;
    const ids = target();
    updatePanel(() => {
      const next = state ?? anelf.snapshot();
      const previous =
        sent?.conversationKey === ids.conversationKey ? sent.connection.messages : undefined;
      sent = { conversationKey: ids.conversationKey, connection: next };
      return { ...ids, settings: settings.view(), connection: connectionUpdate(previous, next) };
    });
    updatePet({ ...ids, ...anelf.live() });
  };
  const restorePanel = () => {
    const next = snapshot();
    if (next.visible) sent = { conversationKey: next.conversationKey, connection: next.connection };
    return next;
  };
  panel.on('show', () =>
    updatePanel(() => {
      const next = restorePanel();
      sentReceipts = next.receipts;
      return next;
    }),
  );
  // Chromium can still report 'visible' for a hidden transparent Electron window.
  panel.on('hide', () => {
    sent = undefined;
    sentReceipts = undefined;
    if (!quitting() && !panel.isDestroyed())
      panel.webContents.send('app:state', { visible: false, question: null });
  });
  panel.webContents.on('did-start-loading', () => {
    sent = undefined;
    sentReceipts = undefined;
    watchingDraft = false;
    watchingReceipts = false;
  });
  pet.on('show', () => updatePet(companion()));
  pet.on('hide', () => updatePet({ visible: false }));
  pet.on('resize', () => updatePanel(() => ({ petViewport: viewport() })));
  questions.on('change', () => updatePanel(() => ({ question: questions.current })));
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
  const publishAccess = () => updatePanel(() => ({ mcpAccess: context.access.snapshot() }));
  context.access.on('state', publishAccess);
  updater.on('state', () => updatePanel(() => ({ update: updater.snapshot() })));
  const publishAppearance = () => {
    updatePanel(appearance);
    updatePet({ appearance: current() });
  };
  controller.models.on('change', (kind: string) => {
    if (kind === 'status') updatePanel(() => ({ model: controller.models.snapshot() }));
    else if (kind === 'activation') publishAppearance();
  });
  return {
    snapshot: restorePanel,
    companion,
    publishAppearance,
    publishAdjustment(change?: ReturnType<DesktopSettings['behaviorState']>) {
      const revision = controller.models.revision;
      if (!revision) return;
      const adjustment = { ...skins.selection(), revision, bindings: change?.bindings };
      updatePanel(() => ({
        adjustment: {
          ...adjustment,
          desktopRevision: context.preferences.revision,
          behaviors: change?.behaviors,
        },
      }));
      updatePet({ adjustment });
    },
    publishSound() {
      updatePanel(() => ({
        sound: sound.snapshot(),
        desktopRevision: context.preferences.revision,
      }));
      updatePet({ volume: sound.volume / 100 });
    },
    previewVolume(value: number | null) {
      updatePet({ volume: (value ?? sound.volume) / 100 });
    },
    watchDraft(enabled: boolean) {
      watchingDraft = enabled;
      if (enabled && available()) panel.webContents.send('app:draft', anelf.live().draft);
    },
    watchReceipts(enabled: boolean) {
      watchingReceipts = enabled;
      publishReceipts();
    },
    close() {
      context.access.off('state', publishAccess);
      clearTimeout(draftTimer);
      clearTimeout(receiptTimer);
    },
  };
}
