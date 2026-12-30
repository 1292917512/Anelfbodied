import { app, dialog, shell } from 'electron';
import {
  locationSchema,
  updateActionSchema,
  type Location,
  type UpdateAction,
} from '../contracts/desktop';
import type { DesktopOperations } from '../integrations/desktop/mcp';
import type { Updater } from '../updates/updater';
import type { createDesktop } from './desktop';
import { registerAppearance } from './appearance';
import { productName } from '../shared/product';

type Appearance = Parameters<typeof registerAppearance>[1];
type Context = Appearance & {
  desktop: ReturnType<typeof createDesktop>;
  updater: Updater;
  install(file: string): void;
  locations: Record<Location, string>;
  shutdown: AbortSignal;
};

/** Local approval always names the specific operation. It grants no future access. */
function approval(shutdown: AbortSignal) {
  let pending = false;
  return async (message: string, signal: AbortSignal) => {
    if (pending) throw new Error('另一个请求正在等待本机确认');
    const until = AbortSignal.any([signal, shutdown, AbortSignal.timeout(45000)]);
    until.throwIfAborted();
    pending = true;
    try {
      const answer = await dialog.showMessageBox({
        title: productName + ' · Agent 请求',
        type: 'question',
        message: '允许已接入的 Agent 执行此操作吗？',
        detail: message,
        buttons: ['取消', '允许这一次'],
        cancelId: 0,
        defaultId: 0,
        noLink: true,
        signal: until,
      });
      if (answer.response !== 1 || until.aborted) throw new Error('本机未批准此次操作');
    } finally {
      pending = false;
    }
  };
}

export function registerDesktopOperations(
  handle: Parameters<typeof registerAppearance>[0],
  context: Context,
) {
  const { desktop, preferences, control, updater, activate } = context;
  const { pet, panel } = desktop;
  const appearance = registerAppearance(handle, context);
  const openLocation = async (location: Location) => {
    const error = await shell.openPath(context.locations[location]);
    if (error) throw new Error(error);
  };
  const update = async (action: UpdateAction, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (action === 'cancel') return updater.cancel();
    if (action === 'install') {
      context.install(await updater.installer());
      return;
    }
    const cancel = () => updater.cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await updater[action]();
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  };
  handle('app:open-location', (input) => openLocation(locationSchema.parse(input)));
  handle('app:update', (input) => update(updateActionSchema.parse(input)));
  const stopActions = async () => {
    const results = await Promise.allSettled([
      appearance.stopPreview(),
      control.stopOwner('external'),
    ]);
    const failure = results.find((r) => r.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  };
  const operations: DesktopOperations = {
    ...appearance,
    preferences,
    update,
    updateState: () => updater.snapshot(),
    approve: approval(context.shutdown),
    libraryChanged() {
      if (!context.shutdown.aborted && !panel.isDestroyed())
        panel.webContents.send('app:library-change');
    },
    windows() {
      const model = control.models.summary();
      return {
        pet: { visible: pet.isVisible(), active: control.active, ...desktop.placementState() },
        panel: { visible: panel.isVisible() },
        model,
      };
    },
    control({ action, view, location, position }) {
      context.shutdown.throwIfAborted();
      switch (action) {
        case 'show':
          return pet.showInactive();
        case 'hide':
          return pet.hide();
        case 'open_panel':
          return desktop.showPanel(view);
        case 'close_panel':
          return panel.hide();
        case 'move_to_cursor':
          return desktop.moveToCursor();
        case 'set_position':
          if (control.presenting === 'move') throw new Error('请等待移动完成');
          return desktop.setPlacement(position!);
        case 'reset_position':
          return desktop.resetPlacement();
        case 'reload_model':
          return activate();
        case 'stop_preview':
          return appearance.stopPreview();
        case 'stop':
          return stopActions();
        case 'open_location':
          return openLocation(location!);
        case 'quit':
          setImmediate(() => app.quit());
          return;
      }
    },
  };
  return { operations, stopActions };
}
