import type { ActionResult } from '../protocol/schema';
import type { PointerUpdate } from '../shared/hit-region';
import type { PresentationOrder, ReceiptSummary } from '../protocol/presentation';
import type { ChatLine, ConnectionState } from './channel';
import type { AccessRequest, AccessState } from './mcp-access';
import type {
  AccessReport,
  SettingsView,
  ConfigureConnection,
  ConnectionOverview,
} from '../integrations/anelf/contracts';
import type { Appearance, Skin } from '../model/schema';
import type { UpdateState } from './update';
import type { ModelCapabilities } from '../protocol/model';
import type { ModelLibrarySnapshot } from '../model/source';
import type { PetPlacement, Size } from '../shared/geometry';
import type { PetDragRequest } from './pointer';
import type { BehaviorSettings, BindingPatch } from '../behavior/settings';
import type {
  SoundSettings,
  PanelView,
  ModelLibraryRequest,
  UpdateAction,
  Location,
} from './desktop';
export type { SoundSettings, PanelView, ModelLibraryRequest } from './desktop';

export type PanelReceipt = ReceiptSummary;
export interface PendingQuestion {
  id: string;
  question: string;
  options: string[];
  expiresAt: number;
}
export interface QuestionResponse {
  id: string;
  answer: string | null;
}
export interface Snapshot {
  desktopRevision: string;
  visible: boolean;
  question: PendingQuestion | null;
  sound: SoundSettings;
  connection: ConnectionState;
  receipts: PanelReceipt[];
  agentBusy: boolean;
  settings: SettingsView;
  settingsRevision: string;
  conversationKey: string;
  connectionUpdating: boolean;
  apiUrl: string;
  mcpAccess: AccessState;
  controlNotice?: string;
  secureStorage: boolean;
  appearance: Appearance;
  behaviors: BehaviorSettings;
  petViewport: Size;
  model?: ModelCapabilities;
  dataDirectory: string;
  update: UpdateState;
}
export type ConnectionUpdate = Omit<ConnectionState, 'messages'> & {
  messages?: ChatLine[];
  append?: { line: ChatLine; count: number };
};
export interface AppearanceAdjustment {
  skinId: string;
  revision: string;
  scale: number;
  bindings?: Record<string, string>;
}
export type PanelUpdate = Partial<Omit<Snapshot, 'connection'>> & {
  connection?: ConnectionUpdate;
  adjustment?: AppearanceAdjustment & { desktopRevision: string; behaviors?: BehaviorSettings };
  receiptUpdates?: { order?: number[]; rows: PanelReceipt[] };
};
export interface ComposerEdit {
  conversationKey: string;
  editId: string;
  text: string;
}
export interface CompanionState extends Pick<
  ConnectionState,
  'status' | 'detail' | 'draft' | 'busy' | 'turnError'
> {
  settingsRevision?: string;
  conversationKey?: string;
  connectionUpdating?: boolean;
  visible?: boolean;
  turn?: string;
  placement?: PetPlacement;
  active: boolean;
  volume?: number;
  appearance?: { skin: Skin; scale: number; revision: string };
}
export type CompanionUpdate = Partial<CompanionState> & { adjustment?: AppearanceAdjustment };
export interface DesktopBridge {
  snapshot(): Promise<Snapshot>;
  configure(config: ConfigureConnection): Promise<ConnectionOverview>;
  connect(): Promise<ConnectionOverview>;
  disconnect(): Promise<ConnectionOverview>;
  checkAccess(): Promise<AccessReport>;
  retryContext(expectedRevision: string): Promise<void>;
  copyMcpConfiguration(): Promise<void>;
  mcpAccess(request: AccessRequest): Promise<AccessState>;
  revealMcpToken(): Promise<string>;
  send(text: string, expectedRevision?: string, editId?: string): Promise<boolean>;
  editMessage(edit: ComposerEdit, kind?: 'message' | 'answer'): void;
  onComposer(callback: (edit: ComposerEdit) => void, kind?: 'message' | 'answer'): () => void;
  respond(response: QuestionResponse): Promise<void>;
  onResponse(callback: (response: QuestionResponse) => void): () => void;
  stopTurn(session: string): Promise<void>;
  cancelBatch(id: string, session: string): Promise<void>;
  receiptResults(rowId: number): Promise<ActionResult[]>;
  copyReceipt(rowId: number, answerIndex?: number): Promise<void>;
  copyMessage(id: string, expectedRevision: string, codePart?: number): Promise<void>;
  onDraft(callback: (draft: string) => void): () => void;
  sendGuide(options: { includeToken: boolean; expectedRevision: string }): Promise<void>;
  stop(): Promise<void>;
  showPanel(view?: PanelView, replyId?: string): void;
  hidePanel(): void;
  focusPet(focus: boolean): void;
  companion(): Promise<CompanionState>;
  onCompanion(callback: (state: CompanionUpdate) => void): () => void;
  onView(callback: (view: PanelView, replyId?: string) => void): () => void;
  setAppearance(preference: {
    skinId?: string;
    scale?: number;
    expectedRevision?: string;
  }): Promise<void>;
  setVolume(value: number, expectedRevision?: string): Promise<void>;
  previewVolume(value: number | null): void;
  previewScale(value: number | null): void;
  onScalePreview(callback: (value: number | null) => void): () => void;
  setBehaviors(patch: BindingPatch, expectedRevision?: string): Promise<void>;
  importSkin(): Promise<void>;
  modelLibrary(request: ModelLibraryRequest): Promise<ModelLibrarySnapshot>;
  previewAction(name: string, revision: string): Promise<void>;
  stopPreview(): Promise<void>;
  reloadModel(): Promise<void>;
  removeSkin(id: string): Promise<void>;
  openLocation(location: Location): Promise<void>;
  update(action: UpdateAction): Promise<void>;
  onLibraryChange(callback: () => void): () => void;
  position(point: PetPlacement): void;
  capturePet(enabled: boolean): void;
  dragPet(request: PetDragRequest | null): void;
  interaction(kind: 'touch' | 'drag' | 'drop' | 'drag_cancelled'): void;
  onPetDrag(callback: (point: PetPlacement | null) => void): () => void;
  hitRegions(regions: PointerUpdate[]): void;
  answer(id: string, result: ActionResult): void;
  ready(): void;
  modelStatus(status: Pick<ModelCapabilities, 'revision' | 'status' | 'detail'>): void;
  onOrder(callback: (order: PresentationOrder) => void): () => void;
  watchReceipts(enabled: boolean): void;
  onState(callback: (state: PanelUpdate) => void): () => void;
}
declare global {
  interface Window {
    embodied: DesktopBridge;
  }
}
