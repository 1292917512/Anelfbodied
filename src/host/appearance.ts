import { dialog, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { libraryRequestSchema, type ModelLibraryRequest } from '../contracts/desktop';
import type { SkinCatalog } from '../skins/catalog';
import type { ModelLibrary } from '../skins/library';
import type { ModelSourceProvider } from '../model/source';
import type { Controller } from '../runtime/controller';
import type { Receipt } from '../protocol/schema';
import type { BehaviorPreferences } from '../skins/behavior-settings';
import type { DesktopSettings } from '../application/desktop-settings';

/** Connects local appearance controls to the catalog and the shared command service. */
export function registerAppearance(
  handle: (name: string, action: (input: unknown) => unknown) => unknown,
  context: {
    panel: BrowserWindow;
    skins: SkinCatalog;
    behaviors: BehaviorPreferences;
    preferences: DesktopSettings;
    library: ModelLibrary;
    sources: readonly ModelSourceProvider[];
    control: Controller;
    dismissReply(): Promise<void>;
    activate(): void;
  },
) {
  const { panel, skins, library, sources, control, activate, preferences } = context;
  const select = (skinId: string) => {
    try {
      skins.select({ skinId, scale: skins.selection().scale });
    } catch {
      // Import/link is already durable. Publish the new catalog even when selection failed.
      preferences.catalogChanged(false);
      throw new Error('形象已添加，但未能保存当前选择。请检查数据目录的写入权限。');
    }
    preferences.catalogChanged(true);
  };
  let choosing = false;
  const choose = async (options: Electron.OpenDialogOptions, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (choosing) throw new Error('请先完成当前选择');
    choosing = true;
    try {
      const picked = await dialog.showOpenDialog(panel, options);
      signal?.throwIfAborted();
      return picked.canceled ? undefined : picked.filePaths[0];
    } finally {
      choosing = false;
    }
  };
  const importSkin = async (signal?: AbortSignal) => {
    const revision = preferences.revision;
    const picked = await choose(
      {
        title: signal ? 'Agent 请求导入形象，请选择文件夹' : '选择皮肤或原生 Live2D 文件夹',
        properties: ['openDirectory'],
      },
      signal,
    );
    if (!picked) return false;
    preferences.check(revision);
    select(skins.import(picked));
    return true;
  };
  handle('app:import-skin', async () => {
    await importSkin();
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
  const removeSkin = (input: unknown) => {
    const previous = skins.selection().skinId;
    const id = z.string().parse(input);
    if (!skins.describe().some((skin) => skin.id === id && !skin.builtin))
      throw new Error('请选择已添加的形象');
    try {
      skins.remove(id);
      context.behaviors.remove(id);
    } finally {
      const changed = previous !== skins.selection().skinId;
      if (changed || !skins.describe().some((skin) => skin.id === id))
        preferences.catalogChanged(changed);
    }
  };
  handle('app:remove-skin', removeSkin);
  const modelLibrary = async (request: ModelLibraryRequest, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (request.action === 'list') return library.snapshot();
    if (request.action === 'browse') return library.browse();
    if (request.action === 'discover' || request.action === 'refresh')
      return library.refresh(request.action === 'discover');
    if (request.action === 'remove')
      return library.remove({ provider: request.provider, path: request.path }, signal);
    if (request.action === 'use') {
      select(skins.link(library.reference(z.string().parse(request.id))));
      return library.snapshot();
    }
    const provider = sources.find((item) => item.id === request.provider);
    if (!provider) throw new Error('请选择模型来源');
    const picked = await choose(
      {
        title: `${signal ? 'Agent 请求' : ''}添加 ${provider.name} 模型来源`,
        properties: [request.action === 'add-folder' ? 'openDirectory' : 'openFile'],
        ...(request.action === 'add-file'
          ? { filters: [{ name: provider.name, extensions: provider.extensions }] }
          : {}),
      },
      signal,
    );
    if (!picked && signal) throw new Error('用户已取消选择');
    return picked
      ? library.add({ provider: provider.id, path: picked }, signal)
      : library.snapshot();
  };
  handle('app:model-library', (input) => modelLibrary(libraryRequestSchema.parse(input)));
  return { stopPreview, importSkin, removeSkin, modelLibrary };
}
