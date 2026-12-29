import { dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SkinCatalog } from '../skins/catalog';
import type { ModelLibrary } from '../skins/library';
import type { ModelSourceProvider } from '../model/source';
import type { Controller } from '../runtime/controller';
import type { Receipt } from '../protocol/schema';
import type { BehaviorPreferences } from '../skins/behavior-settings';

/** Connects local appearance controls to the catalog and the shared command service. */
export function registerAppearance(
  handle: (name: string, action: (input: unknown) => unknown) => unknown,
  context: {
    panel: BrowserWindow;
    skins: SkinCatalog;
    behaviors: BehaviorPreferences;
    bindingsChanged(bindings: Record<string, string>): void;
    library: ModelLibrary;
    sources: readonly ModelSourceProvider[];
    control: Controller;
    dismissReply(): Promise<void>;
    activate(): void;
    publish(): void;
    scale(value: number): void;
  },
): () => Promise<void> {
  const { panel, skins, library, sources, control, activate, publish, scale } = context;
  handle('app:behaviors', (input) => {
    const skin = skins.current().skin;
    context.behaviors.update(skin, input);
    context.bindingsChanged(context.behaviors.resolve(skin).bindings);
  });
  const select = (skinId: string) => {
    skins.select({ skinId, scale: skins.current().scale });
    activate();
  };
  handle('app:appearance', (input) => {
    const previous = skins.current().skin.id;
    skins.select(input);
    const current = skins.current();
    scale(current.scale);
    if (previous !== current.skin.id) activate();
    else publish();
  });
  handle('app:import-skin', async () => {
    const picked = await dialog.showOpenDialog(panel, {
      title: '选择皮肤或原生 Live2D 文件夹',
      properties: ['openDirectory'],
    });
    if (!picked.canceled && picked.filePaths[0]) select(skins.import(picked.filePaths[0]));
  });
  handle('app:reload-model', activate);
  let previewId: string | undefined;
  let requestGeneration = 0;
  const stopPreview = async () => {
    requestGeneration++;
    if (previewId) await control.cancel('preview', { id: previewId });
  };
  // A preview never queues behind a task and gives way when a real task arrives.
  control.on('receipt', (receipt: Receipt, owner: string) => {
    if (owner !== 'preview' && receipt.status === 'accepted') void stopPreview();
  });
  panel.on('hide', stopPreview);
  panel.webContents.on('did-start-loading', stopPreview);
  panel.webContents.on('render-process-gone', stopPreview);
  handle('app:stop-preview', stopPreview);
  handle('app:preview-action', async (input) => {
    const { name, revision } = z
      .object({ name: z.string(), revision: z.string() })
      .strict()
      .parse(input);
    const model = control.models.snapshot();
    const action = model?.actions.find((item) => item.name === name);
    if (!model || !action || model.revision !== revision)
      throw new Error('形象已更换，请重新选择动作。');
    const generation = ++requestGeneration;
    await context.dismissReply();
    if (requestGeneration !== generation || !panel.isVisible()) return;
    if (control.active) throw new Error('桌宠正在执行动作，请等当前动作结束后再预览。');
    const id = randomUUID();
    previewId = id;
    try {
      control.submit('preview', {
        protocol: 'desktop-pet/1',
        id,
        session: `preview-${id}`,
        expiresAt: Date.now() + action.durationMs + 5000,
        commands: [
          { action: 'perform', name, revision: model.revision, durationMs: action.durationMs },
        ],
      });
      const receipt = await control.wait('preview', id);
      if (receipt.status === 'failed' || receipt.status === 'unknown')
        throw new Error(receipt.detail ?? '动作未完成');
    } finally {
      if (previewId === id) previewId = undefined;
    }
  });
  handle('app:remove-skin', (input) => {
    const previous = skins.current().skin.id;
    const id = z.string().parse(input);
    skins.remove(id);
    context.behaviors.remove(id);
    if (previous !== skins.current().skin.id) activate();
    else publish();
  });
  handle('app:model-library', async (input) => {
    const request = z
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
        provider: z.string().optional(),
        path: z.string().optional(),
        id: z.string().optional(),
      })
      .strict()
      .parse(input);
    if (request.action === 'list') return library.snapshot();
    if (request.action === 'browse') return library.browse();
    if (request.action === 'discover' || request.action === 'refresh')
      return library.refresh(request.action === 'discover');
    if (request.action === 'remove')
      return library.remove({ provider: request.provider, path: request.path });
    if (request.action === 'use') {
      select(skins.link(library.reference(z.string().parse(request.id))));
      return library.snapshot();
    }
    const provider = sources.find((item) => item.id === request.provider);
    if (!provider) throw new Error('请选择模型来源');
    const picked = await dialog.showOpenDialog(panel, {
      title: `添加 ${provider.name} 模型来源`,
      properties: [request.action === 'add-folder' ? 'openDirectory' : 'openFile'],
      ...(request.action === 'add-file'
        ? { filters: [{ name: provider.name, extensions: provider.extensions }] }
        : {}),
    });
    return !picked.canceled && picked.filePaths[0]
      ? library.add({ provider: provider.id, path: picked.filePaths[0] })
      : library.snapshot();
  });
  return stopPreview;
}
