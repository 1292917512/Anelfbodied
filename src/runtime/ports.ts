import type {
  Action,
  ActionResult,
  Cancel,
  Receipt,
  ReceiptQuery,
  capabilities,
} from '../protocol/schema';
import type { ModelCapabilities } from '../protocol/model';
import type { PresentationOrder } from '../protocol/presentation';

/** Limit just the caller's wait. The command retains its own lifetime. */
export interface ReceiptWait {
  waitMs: number;
  signal: AbortSignal;
}

/** Transport-independent command, discovery and receipt operations. */
export interface ControlService {
  capabilities(): ReturnType<typeof capabilities> & { model?: ModelCapabilities };
  submit(owner: string, input: unknown, origin?: { replyId: string }): Receipt;
  commandDeadline(owner: string, id: string): number;
  get(owner: string, id: string): Receipt | undefined;
  list(owner?: string, query?: ReceiptQuery): Receipt[];
  wait(owner: string, id: string, options?: ReceiptWait): Promise<Receipt>;
  cancel(owner: string, target: Cancel): Promise<Receipt[]>;
}

/** Resolves only after presentation finishes or cancellation stops its effects. */
export interface ActionDriver {
  execute(action: Action, signal: AbortSignal, replyId?: string): Promise<ActionResult>;
}

/** A platform adapter delivers orders and can reset an unresponsive frontend. */
export interface PresentationChannel {
  send(order: PresentationOrder): void;
  settled?(id: string): void;
  reset(): void;
}
