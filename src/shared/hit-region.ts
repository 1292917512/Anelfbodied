import { maskContains, type HitMask } from '../model/hit-mask';
import type { Bounds } from './geometry';

export interface Point {
  x: number;
  y: number;
}
export type HitRegion =
  | { kind: 'rect'; x: number; y: number; width: number; height: number; radius?: number }
  | { kind: 'model'; origin: Point; horizontal: Point; vertical: Point; mask: HitMask };

type ModelRegion = Extract<HitRegion, { kind: 'model' }>;
export type PointerUpdate =
  HitRegion | (Pick<ModelRegion, 'origin' | 'horizontal' | 'vertical'> & { kind: 'transform' });

function sameMask(a: HitMask, b: HitMask): boolean {
  return (
    a === b ||
    (a.width === b.width &&
      a.height === b.height &&
      a.bits.length === b.bits.length &&
      a.bits.every((value, index) => value === b.bits[index]))
  );
}

/** Ordered IPC can reuse the previous mask at the same slot while the surface moves. */
export function pointerUpdates(
  previous: HitRegion[] | undefined,
  next: HitRegion[],
): PointerUpdate[] {
  return next.map((region, index) => {
    const before = previous?.[index];
    if (region.kind !== 'model' || before?.kind !== 'model' || !sameMask(before.mask, region.mask))
      return region;
    const { origin, horizontal, vertical } = region;
    return { kind: 'transform', origin, horizontal, vertical };
  });
}

export function applyPointerUpdates(previous: HitRegion[], updates: PointerUpdate[]): HitRegion[] {
  const result: HitRegion[] = [];
  for (const [index, update] of updates.entries()) {
    if (update.kind !== 'transform') result.push(update);
    else {
      const before = previous[index];
      if (before?.kind !== 'model') return [];
      result.push({ ...update, kind: 'model', mask: before.mask });
    }
  }
  return result;
}

/** Compares geometry and opacity samples before publishing pointer regions. */
export function sameHitRegions(previous: HitRegion[], next: HitRegion[], tolerance = 0): boolean {
  if (previous.length !== next.length) return false;
  return previous.every((region, index) => {
    const other = next[index]!;
    if (region.kind === 'rect' && other.kind === 'rect')
      return (
        region.x === other.x &&
        region.y === other.y &&
        region.width === other.width &&
        region.height === other.height &&
        region.radius === other.radius
      );
    if (region.kind !== 'model' || other.kind !== 'model') return false;
    // Bound displacement at all four corners, including combined translation, rotation and scale.
    for (const axis of ['x', 'y'] as const) {
      const origin = region.origin[axis] - other.origin[axis];
      const h = region.horizontal[axis] - other.horizontal[axis];
      const v = region.vertical[axis] - other.vertical[axis];
      if (
        Math.max(
          Math.abs(origin),
          Math.abs(origin + h),
          Math.abs(origin + v),
          Math.abs(origin + h + v),
        ) > tolerance
      )
        return false;
    }
    return sameMask(region.mask, other.mask);
  });
}

const spans = new WeakMap<HitMask, Bounds[]>();

/** Measures opaque rows after applying the surface transform, excluding transparent padding. */
export function regionBounds(region: HitRegion): Bounds | undefined {
  if (region.kind === 'rect') return region;
  const { mask, origin, horizontal: h, vertical: v } = region;
  let rows = spans.get(mask);
  if (!rows) {
    rows = [];
    for (let y = 0; y < mask.height; y++) {
      let left = mask.width,
        right = -1;
      for (let x = 0; x < mask.width; x++) {
        const index = y * mask.width + x;
        if (mask.bits[index >> 3]! & (1 << (index & 7))) {
          left = Math.min(left, x);
          right = x;
        }
      }
      if (right >= left)
        rows.push({
          x: left / mask.width,
          y: y / mask.height,
          width: (right - left + 1) / mask.width,
          height: 1 / mask.height,
        });
    }
    spans.set(mask, rows);
  }
  if (!rows.length) return;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const row of rows)
    for (const u of [row.x, row.x + row.width])
      for (const w of [row.y, row.y + row.height]) {
        const x = origin.x + h.x * u + v.x * w;
        const y = origin.y + h.y * u + v.y * w;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Inverts the surface transform, including rotation, reflection and nonuniform scale. */
export function regionContains(region: HitRegion, x: number, y: number): boolean {
  if (region.kind === 'rect') {
    const u = x - region.x,
      v = y - region.y;
    if (!(u >= 0 && v >= 0 && u < region.width && v < region.height)) return false;
    const radius = Math.min(region.radius ?? 0, region.width / 2, region.height / 2);
    if (radius <= 0) return true;
    return (
      Math.hypot(
        Math.max(0, radius - u, u - region.width + radius),
        Math.max(0, radius - v, v - region.height + radius),
      ) <= radius
    );
  }
  const { origin, horizontal: h, vertical: v } = region;
  const determinant = h.x * v.y - h.y * v.x;
  if (Math.abs(determinant) < 0.0001) return false;
  const dx = x - origin.x,
    dy = y - origin.y;
  return maskContains(
    region.mask,
    (dx * v.y - dy * v.x) / determinant,
    (h.x * dy - h.y * dx) / determinant,
  );
}
