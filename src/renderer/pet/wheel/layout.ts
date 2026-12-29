import type { Point, Size } from '../../../shared/geometry';

export const wheelSize = 240;
export function wheelPosition(viewport: Size, body: Point & Size, occupied?: Point & Size): Point {
  const gap = 12;
  const right = body.x + body.width + gap;
  const left = body.x - wheelSize - gap;
  const x =
    right + wheelSize <= viewport.width - gap
      ? right
      : left >= gap
        ? left
        : body.x + body.width / 2 - wheelSize / 2;
  const preferred = {
    x: Math.max(gap, Math.min(viewport.width - wheelSize - gap, x)),
    y: Math.max(
      gap,
      Math.min(viewport.height - wheelSize - gap, body.y + body.height / 2 - wheelSize / 2),
    ),
  };
  if (!occupied) return preferred;
  const xs = [
    preferred.x,
    left,
    right,
    occupied.x - wheelSize - gap,
    occupied.x + occupied.width + gap,
  ];
  const ys = [preferred.y, occupied.y - wheelSize - gap, occupied.y + occupied.height + gap];
  const overlap = ({ x, y }: Point, target: Point & Size) =>
    Math.max(
      0,
      Math.min(x + wheelSize, target.x + target.width + gap) - Math.max(x, target.x - gap),
    ) *
    Math.max(
      0,
      Math.min(y + wheelSize, target.y + target.height + gap) - Math.max(y, target.y - gap),
    );
  const candidates = xs.flatMap((x) =>
    ys.map((y) => ({
      x: Math.max(gap, Math.min(viewport.width - gap - wheelSize, x)),
      y: Math.max(gap, Math.min(viewport.height - gap - wheelSize, y)),
    })),
  );
  const distance = (p: Point) => Math.hypot(p.x - preferred.x, p.y - preferred.y);
  return candidates.sort(
    (a, b) =>
      overlap(a, occupied) - overlap(b, occupied) ||
      overlap(a, body) - overlap(b, body) ||
      distance(a) - distance(b),
  )[0]!;
}
