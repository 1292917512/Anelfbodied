import { screen, type BrowserWindow } from 'electron';
import { normalizePet, petDisplaySize, type PetPlacement } from '../shared/geometry';
import type { PetDragRequest } from '../contracts/pointer';

/** Tracks a captured drag in desktop DIP coordinates across monitor boundaries. */
export class PetDrag {
  private timer?: ReturnType<typeof setInterval>;
  private request?: PetDragRequest;
  private previous?: string;
  private requestedArea?: string;

  constructor(
    private readonly window: BrowserWindow,
    private readonly scale: () => number,
    private readonly position: (point: PetPlacement | null) => void,
    private readonly capture: (enabled: boolean) => void,
  ) {
    const stop = () => this.stop();
    window.on('blur', stop);
    window.on('hide', stop);
    window.on('closed', stop);
    window.webContents.on('render-process-gone', stop);
    window.webContents.on('did-start-loading', stop);
  }

  start(request: PetDragRequest): void {
    if (this.request) return;
    this.request = request;
    this.previous = undefined;
    this.requestedArea = undefined;
    this.tick();
    if (!this.request) return;
    this.timer = setInterval(() => this.tick(), 16);
    this.timer.unref();
  }

  stop(final = false): void {
    if (final) this.tick();
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.request) return;
    this.request = undefined;
    this.capture(false);
    this.position(null);
  }

  private tick(): void {
    if (!this.request) return;
    if (this.window.isDestroyed() || !this.window.isVisible()) return this.stop();
    const cursor = screen.getCursorScreenPoint();
    const { workArea: area, scaleFactor } = screen.getDisplayNearestPoint(cursor);
    const size = petDisplaySize(area, this.scale()).diameter;
    const point = normalizePet(
      area,
      {
        x: cursor.x - area.x - this.request.grab.x * size,
        y: cursor.y - area.y - this.request.grab.y * size,
      },
      this.scale(),
      this.request.bounds,
    );
    const bounds = this.window.getBounds();
    const areaKey = [area.x, area.y, area.width, area.height, scaleFactor].join(',');
    const error = Math.max(
      Math.abs(bounds.x - area.x),
      Math.abs(bounds.y - area.y),
      Math.abs(bounds.width - area.width),
      Math.abs(bounds.height - area.height),
    );
    // At fractional display scales, a DIP rectangle may round outwards on readback.
    const tolerance = Number.isInteger(scaleFactor) ? 0 : 1;
    if (error > tolerance || (error > 0 && this.requestedArea !== areaKey)) {
      this.requestedArea = areaKey;
      this.window.setBounds(area);
    }
    if (!this.request) return;
    this.capture(true);
    const key = `${area.x},${area.y},${area.width},${area.height},${point.x},${point.y}`;
    if (key !== this.previous) {
      this.previous = key;
      this.position(point);
    }
  }
}
