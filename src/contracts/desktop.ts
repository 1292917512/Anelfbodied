import { z } from 'zod';
import { bindingPatchSchema } from '../behavior/settings';
import { appearanceSchema, skinSchema } from '../model/schema';

export const volumeSchema = z.number().int().min(0).max(100);
export const soundSchema = z.object({ muted: z.boolean(), volume: volumeSchema.min(1) });
export type SoundSettings = z.infer<typeof soundSchema>;

export const desktopPatchSchema = z
  .object({
    expectedRevision: z.uuid().optional(),
    expectedSkinId: skinSchema.shape.id.optional(),
    skinId: skinSchema.shape.id.optional(),
    scale: appearanceSchema.shape.scale.optional(),
    volume: volumeSchema.optional(),
    muted: z.boolean().optional(),
    bindings: bindingPatchSchema.shape.patch.optional(),
  })
  .strict();
export type DesktopPatch = z.infer<typeof desktopPatchSchema>;
