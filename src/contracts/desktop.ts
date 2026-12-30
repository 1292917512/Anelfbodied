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

export const panelViewSchema = z.enum(['history', 'settings', 'mcp', 'receipts', 'appearance']);
export const locationSchema = z.enum(['data', 'skins', 'skin-guide']);
export const updateActionSchema = z.enum(['check', 'download', 'cancel', 'install']);
export const libraryRequestSchema = z
  .object({
    action: z.enum([
      'list',
      'browse',
      'refresh',
      'discover',
      'add-folder',
      'add-file',
      'remove',
      'use',
    ]),
    provider: z.string().max(40).optional(),
    path: z.string().max(1024).optional(),
    id: z.string().min(1).max(128).optional(),
  })
  .strict();
export type ModelLibraryRequest = z.infer<typeof libraryRequestSchema>;
export type PanelView = z.infer<typeof panelViewSchema>;
export type Location = z.infer<typeof locationSchema>;
export type UpdateAction = z.infer<typeof updateActionSchema>;
