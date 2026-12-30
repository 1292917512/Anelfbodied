import { contextBridge, ipcRenderer } from 'electron';
import type {
  DesktopBridge,
  PanelUpdate,
  CompanionState,
  ComposerEdit,
  QuestionResponse,
  PanelView,
} from '../contracts/client';
import type { PresentationOrder } from '../protocol/presentation';
import type { PetPlacement } from '../shared/geometry';

const bridge: DesktopBridge = {
  snapshot: () => ipcRenderer.invoke('app:snapshot'),
  configure: (config) => ipcRenderer.invoke('app:configure', config),
  connect: () => ipcRenderer.invoke('app:connect'),
  disconnect: () => ipcRenderer.invoke('app:disconnect'),
  checkAccess: () => ipcRenderer.invoke('app:check-access'),
  retryContext: (revision) => ipcRenderer.invoke('app:retry-context', revision),
  copyMcpConfiguration: () => ipcRenderer.invoke('app:copy-mcp'),
  mcpAccess: (input) => ipcRenderer.invoke('app:mcp-access', input),
  revealMcpToken: () => ipcRenderer.invoke('app:reveal-mcp-token'),
  send: (text, expectedRevision, editId) =>
    ipcRenderer.invoke('app:send', { text, expectedRevision, editId }),
  editMessage: (edit, kind) =>
    ipcRenderer.send(kind === 'answer' ? 'app:answer-composer-edit' : 'app:composer-edit', edit),
  onComposer: (callback, kind) => {
    const channel = kind === 'answer' ? 'app:answer-composer' : 'app:composer';
    const handler = (_event: Electron.IpcRendererEvent, edit: ComposerEdit) => callback(edit);
    ipcRenderer.on(channel, handler);
    ipcRenderer.send(channel + '-watch', true);
    return () => {
      ipcRenderer.removeListener(channel, handler);
      if (!ipcRenderer.listenerCount(channel)) ipcRenderer.send(channel + '-watch', false);
    };
  },
  respond: (response) => ipcRenderer.invoke('app:respond', response),
  onResponse: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, response: QuestionResponse) =>
      callback(response);
    ipcRenderer.on('pet:response', handler);
    return () => ipcRenderer.removeListener('pet:response', handler);
  },
  stopTurn: (session) => ipcRenderer.invoke('app:stop-turn', session),
  cancelBatch: (id, session) => ipcRenderer.invoke('app:cancel-batch', { id, session }),
  receiptResults: (rowId) => ipcRenderer.invoke('app:receipt-results', rowId),
  copyReceipt: (rowId, answerIndex) =>
    ipcRenderer.invoke('app:copy-receipt', { rowId, answerIndex }),
  copyMessage: (id, expectedRevision, codePart) =>
    ipcRenderer.invoke('app:copy-message', { id, expectedRevision, codePart }),
  onDraft: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, draft: string) => callback(draft);
    ipcRenderer.on('app:draft', handler);
    ipcRenderer.send('app:watch-draft', true);
    return () => {
      ipcRenderer.removeListener('app:draft', handler);
      if (!ipcRenderer.listenerCount('app:draft')) ipcRenderer.send('app:watch-draft', false);
    };
  },
  sendGuide: (options) => ipcRenderer.invoke('app:send-guide', options),
  stop: () => ipcRenderer.invoke('app:stop'),
  showPanel: (view = 'settings', replyId) => ipcRenderer.send('app:show', view, replyId),
  hidePanel: () => ipcRenderer.send('app:hide'),
  setAppearance: (preference) => ipcRenderer.invoke('app:preferences', preference),
  setVolume: (volume, expectedRevision) =>
    ipcRenderer.invoke('app:preferences', { volume, expectedRevision }),
  previewVolume: (value) => ipcRenderer.send('app:preview-volume', value),
  previewScale: (value) => ipcRenderer.send('app:preview-scale', value),
  onScalePreview: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: number | null) => callback(value);
    ipcRenderer.on('pet:preview-scale', handler);
    return () => ipcRenderer.removeListener('pet:preview-scale', handler);
  },
  setBehaviors: ({ skinId, patch }, expectedRevision) =>
    ipcRenderer.invoke('app:preferences', {
      expectedSkinId: skinId,
      bindings: patch,
      expectedRevision,
    }),
  importSkin: () => ipcRenderer.invoke('app:import-skin'),
  modelLibrary: (request) => ipcRenderer.invoke('app:model-library', request),
  onLibraryChange: (callback) => {
    const change = () => callback();
    ipcRenderer.on('app:library-change', change);
    return () => {
      ipcRenderer.removeListener('app:library-change', change);
    };
  },
  previewAction: (name, revision) => ipcRenderer.invoke('app:preview-action', { name, revision }),
  stopPreview: () => ipcRenderer.invoke('app:stop-preview'),
  reloadModel: () => ipcRenderer.invoke('app:reload-model'),
  removeSkin: (id) => ipcRenderer.invoke('app:remove-skin', id),
  openLocation: (location) => ipcRenderer.invoke('app:open-location', location),
  update: (action) => ipcRenderer.invoke('app:update', action),
  focusPet: (focus) => ipcRenderer.send('pet:focus', focus),
  companion: () => ipcRenderer.invoke('pet:snapshot'),
  onCompanion: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Partial<CompanionState>) =>
      callback(state);
    ipcRenderer.on('pet:state', handler);
    return () => ipcRenderer.removeListener('pet:state', handler);
  },
  onView: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, view: PanelView, replyId?: string) =>
      callback(view, replyId);
    ipcRenderer.on('app:view', handler);
    return () => ipcRenderer.removeListener('app:view', handler);
  },
  position: (point) => ipcRenderer.send('pet:position', point),
  capturePet: (enabled) => ipcRenderer.send('pet:capture', enabled),
  dragPet: (grab) => ipcRenderer.send('pet:drag', grab),
  interaction: (kind) => ipcRenderer.send('pet:interaction', kind),
  onPetDrag: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, point: PetPlacement | null) =>
      callback(point);
    ipcRenderer.on('pet:drag-position', handler);
    return () => ipcRenderer.removeListener('pet:drag-position', handler);
  },
  hitRegions: (regions) => ipcRenderer.send('pet:regions', regions),
  answer: (id, result) => ipcRenderer.send('pet:result', id, result),
  ready: () => ipcRenderer.send('pet:ready'),
  modelStatus: (status) => ipcRenderer.send('pet:model-status', status),
  onOrder: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, order: PresentationOrder) =>
      callback(order);
    ipcRenderer.on('pet:order', handler);
    return () => ipcRenderer.removeListener('pet:order', handler);
  },
  watchReceipts: (enabled) => ipcRenderer.send('app:watch-receipts', enabled),
  onState: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, state: PanelUpdate) => callback(state);
    ipcRenderer.on('app:state', handler);
    return () => ipcRenderer.removeListener('app:state', handler);
  },
};
contextBridge.exposeInMainWorld('embodied', bridge);
