import { screen, type BrowserWindow } from 'electron';
import {
  applyPointerUpdates,
  regionContains,
  type HitRegion,
  type PointerUpdate,
} from '../shared/hit-region';

/** Makes only the pet and its visible controls intercept desktop input. */
export class PointerBoundary {
  private regions: HitRegion[] = [];
  private captureUntil = 0;
  private ignored = true;
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly window: BrowserWindow) {
    window.once('closed', () => this.stopPolling());
    window.on('show', () => this.update());
    window.on('hide', () => {
      this.captureUntil = 0;
      this.stopPolling();
    });
    window.on('blur', () => {
      this.captureUntil = 0;
    });
    const reset = () => {
      this.regions = [];
      this.captureUntil = 0;
      this.update();
    };
    window.webContents.on('render-process-gone', reset);
    window.webContents.on('did-start-loading', reset);
  }
  setRegions(regions: PointerUpdate[]): void {
    this.regions = applyPointerUpdates(this.regions, regions);
    this.update();
  }
  capture(enabled: boolean): void {
    this.captureUntil = enabled ? Date.now() + 2000 : 0;
    this.update();
  }
  private stopPolling(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }
  private update(): void {
    if (this.window.isDestroyed() || !this.window.isVisible()) {
      this.stopPolling();
      return;
    }
    const captured = this.captureUntil > Date.now();
    if (this.regions.length || captured)
      this.timer ??= setInterval(() => this.update(), 40).unref();
    else this.stopPolling();
    const cursor = screen.getCursorScreenPoint(),
      bounds = this.window.getBounds();
    const x = cursor.x - bounds.x,
      y = cursor.y - bounds.y;
    const hovered = this.regions.some((region) => regionContains(region, x, y));
    const ignored = !hovered && !captured;
    if (ignored !== this.ignored) {
      this.ignored = ignored;
      this.window.setIgnoreMouseEvents(ignored, { forward: true });
    }
  }
}
