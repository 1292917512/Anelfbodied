import type { Bounds, Point, Size } from '../../../shared/geometry';

export const wheelSize = 240;
export interface WheelPlacement extends Point {
  diameter: number;
}

/** Prefer the visible character's side, then free space above or below it.
 * Never obscure a question if there is another usable position. */
export function wheelPosition(viewport: Size, body: Bounds, occupied?: Bounds): WheelPlacement {
  const shortest = Math.min(viewport.width, viewport.height);
  const gap = Math.min(12, shortest / 10);
  const diameter = Math.min(wheelSize, shortest - gap * 2);
  const fit = (x: number, y: number) => ({
    diameter,
    x: Math.max(gap, Math.min(viewport.width - diameter - gap, x)),
    y: Math.max(gap, Math.min(viewport.height - diameter - gap, y)),
  });
  const right = body.x + body.width + gap;
  const left = body.x - diameter - gap;
  const top = body.y - diameter - gap;
  const bottom = body.y + body.height + gap;
  const cx = body.x + (body.width - diameter) / 2;
  const cy = body.y + (body.height - diameter) / 2;
  const preferred = fit(
    right + diameter <= viewport.width - gap ? right : left >= gap ? left : cx,
    cy,
  );
  const overlap = ({ x, y }: Point, target: Bounds) =>
    Math.max(
      0,
      Math.min(x + diameter, target.x + target.width + gap) - Math.max(x, target.x - gap),
    ) *
    Math.max(
      0,
      Math.min(y + diameter, target.y + target.height + gap) - Math.max(y, target.y - gap),
    );
  if (!overlap(preferred, body) && (!occupied || !overlap(preferred, occupied))) return preferred;
  const xs = [preferred.x, left, right, cx];
  const ys = [preferred.y, top, bottom];
  if (occupied) {
    xs.push(occupied.x - diameter - gap, occupied.x + occupied.width + gap);
    ys.push(occupied.y - diameter - gap, occupied.y + occupied.height + gap);
  }
  const candidates = xs.flatMap((x) => ys.map((y) => fit(x, y)));
  const distance = (p: Point) => Math.hypot(p.x - preferred.x, p.y - preferred.y);
  return candidates.sort(
    (a, b) =>
      (occupied ? overlap(a, occupied) - overlap(b, occupied) : 0) ||
      overlap(a, body) - overlap(b, body) ||
      distance(a) - distance(b),
  )[0]!;
}
