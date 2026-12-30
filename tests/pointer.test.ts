import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { alphaMask, maskContains } from '../src/model/hit-mask';
import {
  applyPointerUpdates,
  pointerUpdates,
  regionBounds,
  regionContains,
  sameHitRegions,
  type HitRegion,
} from '../src/shared/hit-region';
import { petDragSchema, petPlacementSchema, pointerRegionsSchema } from '../src/contracts/pointer';
import { PointerBoundary } from '../src/host/pointer-boundary';

const cursor = vi.hoisted(() => ({ x: 0, y: 0 }));
vi.mock('electron', () => ({ screen: { getCursorScreenPoint: () => cursor } }));
const mask = alphaMask(
  new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 31, 0, 0, 0, 128]),
  2,
  2,
);
const region: HitRegion = {
  kind: 'model',
  origin: { x: 10, y: 20 },
  horizontal: { x: 100, y: 0 },
  vertical: { x: 0, y: 80 },
  mask,
};
afterEach(() => vi.useRealTimers());

describe('model pointer boundary', () => {
  it('reuses only the previous surface, replaces changed opacity, and clears stale transforms', () => {
    const moved = { ...region, origin: { x: 50, y: 80 }, mask: structuredClone(mask) };
    const update = pointerUpdates([region], [moved]);
    expect(update[0]).toMatchObject({ kind: 'transform', origin: moved.origin });
    expect(update[0]).not.toHaveProperty('mask');
    expect(pointerRegionsSchema.safeParse(update).success).toBe(true);
    expect(pointerRegionsSchema.safeParse([{ ...update[0], mask }]).success).toBe(false);
    const applied = applyPointerUpdates([region], update);
    expect(applied).toEqual([moved]);
    expect(applied[0]?.kind === 'model' && applied[0].mask).toBe(mask);
    expect(applyPointerUpdates([], update)).toEqual([]);
    expect(
      applyPointerUpdates([{ kind: 'rect', x: 1, y: 1, width: 1, height: 1 }], update),
    ).toEqual([]);
    expect(pointerUpdates(undefined, [moved])).toEqual([moved]);
    moved.mask.bits[0]! ^= 2;
    expect(pointerUpdates([region], [moved])).toEqual([moved]);
    expect(pointerUpdates([], [moved])).toEqual([moved]);
  });
  it('does not poll the cursor with no visible input regions', () => {
    vi.useFakeTimers();
    let visible = true;
    const window = Object.assign(new EventEmitter(), {
      webContents: new EventEmitter(),
      isDestroyed: () => false,
      isVisible: () => visible,
      getBounds: () => ({ x: 0, y: 0 }),
      setIgnoreMouseEvents: vi.fn(),
    });
    const boundary = new PointerBoundary(window as unknown as BrowserWindow);
    expect(vi.getTimerCount()).toBe(0);
    boundary.setRegions([region]);
    expect(vi.getTimerCount()).toBe(1);
    visible = false;
    window.emit('hide');
    boundary.setRegions([region]);
    expect(vi.getTimerCount()).toBe(0);
    visible = true;
    window.emit('show');
    expect(vi.getTimerCount()).toBe(1);
    window.webContents.emit('did-start-loading');
    expect(vi.getTimerCount()).toBe(0);
    window.emit('closed');
  });
  it('reuses the desktop origin until the window moves, resizes or returns from hiding', () => {
    vi.useFakeTimers();
    const window = Object.assign(new EventEmitter(), {
      webContents: new EventEmitter(),
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: vi.fn(() => ({ x: 0, y: 0 })),
      setIgnoreMouseEvents: vi.fn(),
    });
    Object.assign(cursor, { x: 30, y: 40 });
    const boundary = new PointerBoundary(window as unknown as BrowserWindow);
    boundary.setRegions([region]);
    vi.advanceTimersByTime(160);
    boundary.setRegions([region]);
    expect(window.getBounds).toHaveBeenCalledTimes(1);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    window.getBounds.mockReturnValue({ x: -1000, y: 200 });
    window.emit('move');
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    window.getBounds.mockReturnValue({ x: 0, y: 0 });
    window.emit('resize');
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    window.emit('hide');
    window.emit('show');
    expect(window.getBounds).toHaveBeenCalledTimes(4);
    boundary.capture(true);
    Object.assign(cursor, { x: 500, y: 400 });
    vi.advanceTimersByTime(1960);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    vi.advanceTimersByTime(40);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    window.emit('closed');
  });

  it('coalesces only subpixel transforms that keep every corner within tolerance', () => {
    const shifted = {
      ...region,
      origin: { x: 10.1, y: 19.9 },
      horizontal: { x: 100.05, y: -0.05 },
    };
    expect(sameHitRegions([region], [shifted])).toBe(false);
    expect(sameHitRegions([region], [shifted], 0.2)).toBe(true);
    expect(sameHitRegions([region], [{ ...shifted, vertical: { x: 0.1, y: 80 } }], 0.2)).toBe(
      false,
    );
    const changed = structuredClone(mask);
    changed.bits[0]! ^= 1;
    expect(sameHitRegions([region], [{ ...shifted, mask: changed }], 0.2)).toBe(false);
  });

  it('skips identical payloads but publishes pixel, transform and control changes', () => {
    const copy = { ...region, mask: { ...mask, bits: mask.bits.slice() } };
    expect(sameHitRegions([region], [copy])).toBe(true);
    copy.mask.bits[0]! ^= 1;
    expect(sameHitRegions([region], [copy])).toBe(false);
    expect(sameHitRegions([region], [{ ...region, origin: { x: 11, y: 20 } }])).toBe(false);
    const control: HitRegion = { kind: 'rect', x: 0, y: 0, width: 240, height: 240 };
    expect(sameHitRegions([region], [region, control])).toBe(false);
    expect(sameHitRegions([control], [{ ...control, width: 241 }])).toBe(false);
    expect(sameHitRegions([control], [])).toBe(false);
    expect(sameHitRegions([control], [{ ...control }])).toBe(true);
  });
  it('measures visible pixels without transparent padding, including rotated sparse shapes', () => {
    const pixels = new Uint8ClampedArray(8 * 8 * 4);
    for (const [x, y] of [
      [3, 1],
      [4, 1],
      [3, 6],
      [4, 6],
    ])
      pixels[(y! * 8 + x!) * 4 + 3] = 255;
    const sparse = alphaMask(pixels, 8, 8);
    const bounds = regionBounds({ ...region, mask: sparse });
    expect(bounds).toEqual({ x: 47.5, y: 30, width: 25, height: 60 });
    expect(
      regionBounds({ ...region, mask: alphaMask(new Uint8ClampedArray(16), 2, 2) }),
    ).toBeUndefined();
    const diagonal = { ...region, horizontal: { x: 100, y: 100 }, vertical: { x: -80, y: 80 } };
    expect(regionBounds(diagonal)).toEqual({ x: -30, y: 20, width: 100, height: 180 });
  });
  it('validates finite visible placement bounds at the IPC boundary', () => {
    const placement = { x: 1, y: 0, bounds: { x: 0.3, y: 0.1, width: 0.4, height: 0.8 } };
    expect(petPlacementSchema.safeParse(placement).success).toBe(true);
    expect(
      petDragSchema.safeParse({ grab: { x: 0.5, y: 0.5 }, bounds: placement.bounds }).success,
    ).toBe(true);
    for (const bounds of [
      { ...placement.bounds, width: 0 },
      { ...placement.bounds, x: NaN },
      { ...placement.bounds, height: Infinity },
    ])
      expect(petPlacementSchema.safeParse({ ...placement, bounds }).success).toBe(false);
  });
  it('excludes transparent holes, faint shadows and coordinates outside the surface', () => {
    expect(maskContains(mask, 0.2, 0.2)).toBe(true);
    expect(maskContains(mask, 0.7, 0.2)).toBe(false);
    expect(maskContains(mask, 0.2, 0.7)).toBe(false);
    expect(maskContains(mask, 0.7, 0.7)).toBe(true);
    for (const x of [-1, 1, Infinity, NaN]) expect(maskContains(mask, x, 0.2)).toBe(false);
  });
  it('keeps opacity aligned with rotated, reflected and stretched surfaces', () => {
    for (const horizontal of [
      { x: 0, y: 80 },
      { x: -200, y: 60 },
    ]) {
      const transformed = { ...region, horizontal, vertical: { x: 120, y: 30 } };
      const point = (u: number, v: number) => ({
        x: 10 + horizontal.x * u + 120 * v,
        y: 20 + horizontal.y * u + 30 * v,
      });
      const hit = point(0.2, 0.2),
        miss = point(0.7, 0.2);
      expect(regionContains(transformed, hit.x, hit.y)).toBe(true);
      expect(regionContains(transformed, miss.x, miss.y)).toBe(false);
    }
    expect(regionContains({ ...region, horizontal: { x: 0, y: 0 } }, 10, 20)).toBe(false);
  });
  it('bounds IPC payloads and rejects truncated masks and non-finite transforms', () => {
    expect(pointerRegionsSchema.safeParse([region]).success).toBe(true);
    for (const invalid of [
      { ...region, mask: { ...mask, bits: new Uint8Array() } },
      { ...region, mask: { ...mask, width: 257 } },
      { ...region, origin: { x: NaN, y: 0 } },
    ])
      expect(pointerRegionsSchema.safeParse([invalid]).success).toBe(false);
    expect(pointerRegionsSchema.safeParse(Array(5).fill(region)).success).toBe(false);
  });
  it('passes empty pixels to the desktop while preserving captured drags and controls', () => {
    vi.useFakeTimers();
    const window = Object.assign(new EventEmitter(), {
      webContents: new EventEmitter(),
      isDestroyed: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: -100, y: 40 }),
      setIgnoreMouseEvents: vi.fn(),
    });
    const boundary = new PointerBoundary(window as unknown as BrowserWindow);
    Object.assign(cursor, { x: -70, y: 80 });
    boundary.setRegions([region]);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    Object.assign(cursor, { x: -20, y: 80 });
    vi.advanceTimersByTime(40);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    boundary.capture(true);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    boundary.capture(false);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    boundary.setRegions([{ kind: 'rect', x: 75, y: 35, width: 20, height: 20 }]);
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(false, { forward: true });
    window.webContents.emit('render-process-gone');
    expect(window.setIgnoreMouseEvents).toHaveBeenLastCalledWith(true, { forward: true });
    window.emit('closed');
  });
});
