import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import { petPlacementSchema } from '../contracts/pointer';
import { defaultPlacement, fullModelBounds, type PetPlacement } from '../shared/geometry';

const savedPlacement = z.object({
  version: z.literal(1),
  displayId: z.number().int(),
  skinId: z.string().min(1).max(40),
  point: petPlacementSchema,
});

export function loadPlacement(file: string, skinId: string) {
  if (existsSync(file)) {
    try {
      const saved = savedPlacement.parse(JSON.parse(readFileSync(file, 'utf8')));
      const { x, y, bounds } = saved.point;
      // A stale silhouette must never move a replacement model off screen.
      const usable =
        skinId === saved.skinId &&
        bounds.x <= 1 &&
        bounds.y <= 1 &&
        bounds.x + bounds.width > 0 &&
        bounds.y + bounds.height > 0;
      return {
        displayId: saved.displayId,
        point: { x, y, bounds: usable ? bounds : fullModelBounds },
      };
    } catch {
      // The next manual placement replaces an unreadable preference.
    }
  }
  return { displayId: undefined, point: defaultPlacement() };
}

/** Agent movement and transient display changes never write this preference. */
export function savePlacement(
  file: string,
  displayId: number,
  skinId: string,
  point: PetPlacement,
) {
  const data = savedPlacement.parse({ version: 1, displayId, skinId, point });
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
