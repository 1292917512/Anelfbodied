export interface ChatLine {
  id: string;
  role: string;
  text: string;
}
export type ContextStatus =
  'syncing' | 'synced' | 'disabled' | 'unsupported' | 'occupied' | 'unavailable';
export interface ConnectionState {
  status: 'offline' | 'connecting' | 'syncing' | 'online' | 'reconnecting' | 'error';
  detail: string;
  messages: ChatLine[];
  draft: string;
  session: string;
  busy: boolean;
  turnError?: string;
  context?: ContextStatus;
}
