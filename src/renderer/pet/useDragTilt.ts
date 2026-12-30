import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Bounds } from '../../shared/geometry';

export function dragAngle(dx: number, elapsed: number, diameter: number, clearance: number) {
  if (elapsed > 160 || elapsed <= 0 || diameter <= 0 || clearance <= 0) return 0;
  // Ignore discontinuities when the desktop switches monitors.
  if (Math.abs(dx) > Math.max(360, diameter * 2)) return 0;
  const limit = Math.min(5.5, (clearance / diameter) * 36);
  return limit * Math.tanh((dx * 1000) / (Math.max(12, elapsed) * Math.max(460, diameter * 2)));
}

/** Rotate around the point actually held. CSS eases back without a permanent animation loop. */
export function useDragTilt(
  enabled: boolean,
  grip: RefObject<{ offsetX: number; offsetY: number } | null>,
  x: number,
  diameter: number,
  visible: Bounds,
) {
  const layer = useRef<HTMLSpanElement>(null);
  const last = useRef<{ x: number; time: number }>(undefined);
  const clearance = Math.min(
    visible.x,
    visible.y,
    innerWidth - visible.x - visible.width,
    innerHeight - visible.y - visible.height,
  );
  useLayoutEffect(() => {
    const node = layer.current;
    if (!node) return;
    if (!enabled || !grip.current) {
      last.current = undefined;
      node.style.rotate = '';
      return;
    }
    if (!last.current)
      node.style.transformOrigin =
        grip.current.offsetX * 100 + '% ' + grip.current.offsetY * 100 + '%';
    const now = performance.now();
    const angle = last.current
      ? dragAngle(x - last.current.x, now - last.current.time, diameter, clearance)
      : 0;
    last.current = { time: now, x };
    node.style.rotate = angle ? angle.toFixed(2) + 'deg' : '';
    if (!angle) return;
    const settle = setTimeout(() => {
      node.style.rotate = '';
    }, 75);
    return () => clearTimeout(settle);
  }, [enabled, grip, x, diameter, clearance]);
  return layer;
}
