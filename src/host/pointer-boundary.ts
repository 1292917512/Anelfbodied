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
  private origin?: { x: number; y: number };
  private timer?: ReturnType<typeof setInterval>;
  constructor(private readonly window: BrowserWindow) {
    window.once('closed', () => this.stopPolling());
    const reposition = () => {
      this.origin = undefined;
      this.update();
    };
    window.on('show', reposition);
    window.on('move', reposition);
    window.on('resize', reposition);
    window.on('hide', () => {
      this.captureUntil = 0;
      this.stopPolling();
    });
    window.on('blur', () => {
      this.captureUntil = 0;
      this.update();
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
    // Geometry updates already sample the cursor. A timer is the fallback between frames.
    if (this.regions.length || captured) {
      if (this.timer) this.timer.refresh();
      else this.timer = setInterval(() => this.update(), 40).unref();
    } else this.stopPolling();
    const ignored = !captured && (!this.regions.length || !this.hovered());
    if (ignored !== this.ignored) {
      this.ignored = ignored;
      this.window.setIgnoreMouseEvents(ignored, { forward: true });
    }
  }
  private hovered(): boolean {
    const origin = (this.origin ??= this.window.getBounds());
    const cursor = screen.getCursorScreenPoint();
    return this.regions.some((region) =>
      regionContains(region, cursor.x - origin.x, cursor.y - origin.y),
    );
  }
}
