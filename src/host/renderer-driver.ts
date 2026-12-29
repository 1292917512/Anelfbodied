import type { WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import type { PendingQuestion } from '../contracts/client';
import type { PresentationOrder } from '../protocol/presentation';
import { PresentationDriver } from '../runtime/presentation-driver';

/** Only the pet renderer can finish an order. The panel provides a second input surface. */
export class PanelQuestions extends EventEmitter<{ change: [] }> {
  current: PendingQuestion | null = null;
  track(order: PresentationOrder) {
    if (order.type === 'cancel') return this.clear(order.id);
    const { id, action } = order;
    if (action.action !== 'ask') return;
    this.current = {
      id,
      question: action.question,
      options: action.options,
      expiresAt: Date.now() + action.durationMs,
    };
    this.emit('change');
  }
  clear(id: string) {
    if (this.current?.id !== id) return;
    this.current = null;
    this.emit('change');
  }
}

/** Adapts Electron IPC and renderer lifecycle to the shared presentation driver. */
export function createRendererDriver(
  contents: WebContents,
  questions: PanelQuestions,
): PresentationDriver {
  const driver = new PresentationDriver({
    send: (order) => {
      contents.send('pet:order', order);
      questions.track(order);
    },
    settled: (id) => questions.clear(id),
    reset: () => {
      if (!contents.isDestroyed()) contents.forcefullyCrashRenderer();
    },
  });
  contents.on('render-process-gone', () => driver.disconnected('Renderer process exited'));
  contents.on('did-start-loading', () => driver.disconnected('Renderer reloaded'));
  contents.on('destroyed', () => driver.disconnected('Desktop window closed'));
  return driver;
}
