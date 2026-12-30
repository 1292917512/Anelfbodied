import { z } from 'zod';
import type { PointerUpdate } from '../shared/hit-region';
import type { Bounds, PetPlacement } from '../shared/geometry';

const normalized = z.number().min(0).max(1);
export const desktopPositionSchema = z
  .object({
    x: normalized,
    y: normalized,
    displayId: z.number().int().optional(),
  })
  .strict();
export type DesktopPosition = z.infer<typeof desktopPositionSchema>;
const modelBounds: z.ZodType<Bounds> = z.object({
  x: z.number().min(-4).max(4),
  y: z.number().min(-4).max(4),
  width: z.number().positive().max(8),
  height: z.number().positive().max(8),
});
export const petPlacementSchema: z.ZodType<PetPlacement> = z.object({
  x: normalized,
  y: normalized,
  bounds: modelBounds,
});
export const petDragSchema = z.object({
  grab: z.object({ x: normalized, y: normalized }),
  bounds: modelBounds,
});
export type PetDragRequest = z.infer<typeof petDragSchema>;

const coordinate = z.number().min(-100000).max(100000);
const point = z.object({ x: coordinate, y: coordinate });
const mask = z
  .object({
    width: z.number().int().min(1).max(256),
    height: z.number().int().min(1).max(256),
    bits: z.instanceof(Uint8Array).refine((bits) => bits.length <= 8192),
  })
  .refine((mask) => mask.bits.length === Math.ceil((mask.width * mask.height) / 8));

const transform = { origin: point, horizontal: point, vertical: point };
export const pointerRegionsSchema: z.ZodType<PointerUpdate[]> = z
  .array(
    z.discriminatedUnion('kind', [
      z.object({
        kind: z.literal('rect'),
        x: coordinate,
        y: coordinate,
        width: z.number().nonnegative().max(100000),
        height: z.number().nonnegative().max(100000),
        radius: z.number().nonnegative().max(100000).optional(),
      }),
      z.object({
        kind: z.literal('model'),
        ...transform,
        mask,
      }),
      z.object({ kind: z.literal('transform'), ...transform }).strict(),
    ]),
  )
  .max(4);
