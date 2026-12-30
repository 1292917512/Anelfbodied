import { useLayoutEffect, useRef } from 'react';
import type { HitMask } from '../../model/hit-mask';
import {
  regionContains,
  regionBounds,
  sameHitRegions,
  pointerUpdates,
  type HitRegion,
} from '../../shared/hit-region';
import { fullModelBounds, type Bounds } from '../../shared/geometry';

function rectangles(root: HTMLElement, selector: string): HitRegion[] {
  return [...root.querySelectorAll(selector)].map((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const radius = element.classList.contains('pet-wheel')
      ? Math.min(width, height) / 2
      : element.classList.contains('pet-bubble')
        ? 19
        : 0;
    return { kind: 'rect', x, y, width, height, radius };
  });
}

function modelRegions(root: HTMLElement, mask?: HitMask): HitRegion[] {
  const model = root.querySelector('.model-view');
  if (!model || model.getAttribute('data-model-status') !== 'ready')
    return rectangles(root, '.model-placeholder-symbol, .model-placeholder small');
  if (!mask) return [];
  const points = ['origin', 'horizontal', 'vertical'].map((name) =>
    model.querySelector(`.model-hit-${name}`)!.getBoundingClientRect(),
  );
  const [o, h, v] = points as [DOMRect, DOMRect, DOMRect];
  return [
    {
      kind: 'model',
      mask,
      origin: { x: o.x, y: o.y },
      horizontal: { x: h.x - o.x, y: h.y - o.y },
      vertical: { x: v.x - o.x, y: v.y - o.y },
    },
  ];
}

export function usePointerRegions(hitMask: () => HitMask | undefined, visible: boolean) {
  const anchor = useRef<HTMLDivElement>(null);
  const current = useRef(hitMask);
  current.current = hitMask;
  const dirty = useRef(true);
  useLayoutEffect(() => {
    // React commits all placement changes, including the last frame of a drag or move.
    dirty.current = true;
  });
  useLayoutEffect(() => {
    const root = anchor.current;
    if (!root || !visible) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0,
      measuredAt = -Infinity,
      changedAt = -Infinity,
      settled = false;
    let previous: HitRegion[] | undefined;
    const measure = (now: number) => {
      if (dirty.current) changedAt = now;
      // Keep tracking the short pose and hover transitions after movement ends.
      if (dirty.current || (!reduced.matches && now - changedAt < 200) || now - measuredAt >= 40) {
        const mask = current.current();
        const model = previous?.[0];
        // Recheck after effects settle. Animated sprites can still change the mask
        // and a bubble can change its own layout independently of the pet.
        const reuse =
          settled &&
          !dirty.current &&
          reduced.matches &&
          model?.kind === 'model' &&
          model.mask === mask;
        const regions = [
          ...(reuse ? [model] : modelRegions(root, mask)),
          ...rectangles(root, '.pet-bubble, .pet-wheel'),
        ];
        // Coalesce subpixel breathing motion against the last *published* transform.
        // Keep exact updates for movement, dragging, controls and reduced motion.
        const tolerance =
          !reduced.matches && now - changedAt >= 200 && regions.length === 1
            ? 0.25 / window.devicePixelRatio
            : 0;
        if (!previous || !sameHitRegions(previous, regions, tolerance)) {
          window.embodied.hitRegions(pointerUpdates(previous, regions));
          previous = regions;
        }
        measuredAt = now;
        settled = !dirty.current && reduced.matches;
        dirty.current = false;
      }
      frame = requestAnimationFrame(measure);
    };
    frame = requestAnimationFrame(measure);
    return () => {
      cancelAnimationFrame(frame);
      window.embodied.hitRegions([]);
    };
  }, [visible]);
  return {
    anchor,
    bounds: (): Bounds => {
      const root = anchor.current;
      const body = root?.querySelector('.pet-anchor')?.getBoundingClientRect();
      const region =
        root && modelRegions(root, current.current()).find((item) => item.kind === 'model');
      const bounds = region && regionBounds(region);
      if (!body?.width || !body.height || !bounds) return fullModelBounds;
      return {
        x: (bounds.x - body.x) / body.width,
        y: (bounds.y - body.y) / body.height,
        width: bounds.width / body.width,
        height: bounds.height / body.height,
      };
    },
    hitTest: (x: number, y: number) =>
      !!anchor.current &&
      modelRegions(anchor.current, current.current()).some((region) =>
        regionContains(region, x, y),
      ),
  };
}
