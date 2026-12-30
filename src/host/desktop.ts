import { BrowserWindow, Menu, screen, dialog } from 'electron';
import {
  petAnchor,
  panelAnchor,
  petDisplaySize,
  defaultPlacement,
  visibleModelBounds,
  type PetPlacement,
} from '../shared/geometry';
import type { PanelView } from '../contracts/client';
import type { DesktopPosition } from '../contracts/pointer';
import { productName } from '../shared/product';
import { loadPlacement, savePlacement } from './placement';

/** Owns the floating windows, placement and bounded renderer recovery. */
export function createDesktop(
  preload: string,
  log: (event: string, detail?: string) => void,
  isQuitting: () => boolean,
  preference: { file: string; skinId(): string },
) {
  Menu.setApplicationMenu(null);
  const saved = loadPlacement(preference.file, preference.skinId());
  const display =
    screen.getAllDisplays().find((item) => item.id === saved.displayId) ??
    screen.getPrimaryDisplay();
  const webPreferences = {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
  };
  const pet = new BrowserWindow({
    ...display.workArea,
    transparent: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences,
  });
  pet.setAlwaysOnTop(true, 'floating');
  pet.setIgnoreMouseEvents(true, { forward: true });
  const panel = new BrowserWindow({
    width: 400,
    height: 600,
    minWidth: 360,
    minHeight: 460,
    maxWidth: 560,
    frame: false,
    transparent: true,
    skipTaskbar: true,
    show: false,
    title: `${productName} · 桌面伙伴`,
    webPreferences,
  });
  panel.setAlwaysOnTop(true, 'floating');
  let position: PetPlacement = saved.point;
  let savedPosition = { x: position.x, y: position.y, displayId: saved.displayId ?? display.id };
  let origin: { placement: PetPlacement; displayId: number } | undefined;
  const place = (point: PetPlacement) => {
    position = point;
    pet.webContents.send('pet:state', { placement: point });
  };
  const currentDisplay = () => screen.getDisplayMatching(pet.getBounds());
  const persist = (point: PetPlacement, displayId: number) => {
    savePlacement(preference.file, displayId, preference.skinId(), point);
    savedPosition = { x: point.x, y: point.y, displayId };
  };
  const remember = () => {
    try {
      persist(position, currentDisplay().id);
    } catch {
      log('placement-save-failed');
    }
  };
  let scale = 1;
  const showPanel = (view?: PanelView, replyId?: string) => {
    if (view) panel.webContents.send('app:view', view, replyId);
    if (panel.isVisible()) {
      panel.focus();
      return;
    }
    const area = pet.getBounds();
    panel.setMinimumSize(Math.min(360, area.width - 24), Math.min(460, area.height - 24));
    const current = panel.getBounds();
    if (current.width > area.width - 24 || current.height > area.height - 24)
      panel.setSize(
        Math.min(current.width, area.width - 24),
        Math.min(current.height, area.height - 24),
      );
    const anchor = petAnchor(area, position, scale, position.bounds);
    const visible = visibleModelBounds(
      anchor,
      petDisplaySize(area, scale).diameter,
      position.bounds,
    );
    const location = panelAnchor(area, panel.getBounds(), {
      ...visible,
      x: area.x + visible.x,
      y: area.y + visible.y,
    });
    panel.setPosition(location.x, location.y);
    panel.show();
    panel.focus();
  };
  const updateDisplay = () => {
    if (pet.isDestroyed()) return;
    pet.setBounds(screen.getDisplayMatching(pet.getBounds()).workArea);
    if (panel.isVisible()) {
      const area = screen.getDisplayMatching(panel.getBounds()).workArea;
      const bounds = panel.getBounds();
      const width = Math.min(bounds.width, area.width - 24);
      const height = Math.min(bounds.height, area.height - 24);
      panel.setMinimumSize(Math.min(360, width), Math.min(460, height));
      panel.setBounds({
        width,
        height,
        x: Math.max(area.x + 12, Math.min(bounds.x, area.x + area.width - width - 12)),
        y: Math.max(area.y + 12, Math.min(bounds.y, area.y + area.height - height - 12)),
      });
    }
  };
  for (const window of [pet, panel]) {
    const role = window === pet ? 'pet' : 'panel';
    let failures: number[] = [];
    window.webContents.on('render-process-gone', (_event, details) => {
      log('renderer-exited', `${role} ${details.reason} ${details.exitCode}`);
      if (isQuitting()) return;
      failures = failures.filter((time) => time > Date.now() - 60000);
      failures.push(Date.now());
      if (failures.length > 3) {
        if (!process.env.EMBODIED_TEST)
          dialog.showErrorBox(
            `${productName} 显示异常`,
            '显示进程反复退出，请重新启动并检查 runtime.log。',
          );
        return;
      }
      setTimeout(() => {
        if (!isQuitting() && !window.isDestroyed()) window.reload();
      }, 300);
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false),
    );
    window.on('close', (event) => {
      if (!isQuitting()) {
        event.preventDefault();
        window.hide();
      }
    });
  }
  screen.on('display-metrics-changed', updateDisplay);
  screen.on('display-removed', updateDisplay);
  screen.on('display-added', updateDisplay);
  return {
    pet,
    panel,
    showPanel,
    updateDisplay,
    dragEvent: (event: 'drag' | 'drag_cancelled' | 'drop') => {
      if (event === 'drag') {
        origin = { placement: position, displayId: screen.getDisplayMatching(pet.getBounds()).id };
        return;
      }
      if (!origin) return;
      if (event === 'drop') remember();
      else {
        const { displayId, placement } = origin;
        const start = screen.getAllDisplays().find((item) => item.id === displayId);
        if (start) pet.setBounds(start.workArea);
        place(placement);
      }
      origin = undefined;
    },
    placement: () => position,
    placementState: () => {
      const primary = screen.getPrimaryDisplay().id;
      return {
        position: { x: position.x, y: position.y, displayId: currentDisplay().id },
        savedPosition: { ...savedPosition },
        displays: screen.getAllDisplays().map(({ id }) => ({ id, primary: id === primary })),
        dragging: !!origin,
      };
    },
    setPlacement: ({ x, y, displayId }: DesktopPosition) => {
      if (origin) throw new Error('请等待拖动完成');
      const current = currentDisplay();
      const destination =
        displayId === undefined
          ? current
          : screen.getAllDisplays().find((item) => item.id === displayId);
      if (!destination) throw new Error('目标屏幕已不可用');
      const point = { x, y, bounds: position.bounds };
      persist(point, destination.id);
      if (destination.id !== current.id) pet.setBounds(destination.workArea);
      place(point);
    },
    resetPlacement: () => {
      place(defaultPlacement());
      remember();
      if (!pet.isVisible()) pet.showInactive();
    },
    moveToCursor: () => {
      pet.setBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea);
      remember();
    },
    scale: (value: number) => {
      scale = value;
    },
    position: (point: PetPlacement) => {
      position = point;
    },
  };
}
