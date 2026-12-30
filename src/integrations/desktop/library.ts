import { createHash } from 'node:crypto';
import { z } from 'zod';
import { libraryRequestSchema, type ModelLibraryRequest } from '../../contracts/desktop';
import type { ModelLibrarySnapshot } from '../../model/source';
import type { DesktopSettings } from '../../application/desktop-settings';
import { mcpResult as result, type McpExtension } from '../../transports/mcp-extension';

const schema = libraryRequestSchema
  .omit({ path: true })
  .extend({
    action: libraryRequestSchema.shape.action.or(z.enum(['import', 'remove-skin'])),
    expectedRevision: z.uuid().optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(40).optional(),
    query: z.string().trim().max(100).optional(),
  })
  .strict();

type Root = ModelLibrarySnapshot['roots'][number];
function sourceId({ provider, path }: Root) {
  return createHash('sha256')
    .update(JSON.stringify([provider, path]))
    .digest('hex')
    .slice(0, 24);
}

// Project an explicit allow-list. References and diagnostic strings may contain local paths.
export function libraryPage(
  catalog: ModelLibrarySnapshot,
  { offset = 0, limit = 20, query }: Pick<z.infer<typeof schema>, 'offset' | 'limit' | 'query'>,
) {
  const needle = query?.toLowerCase();
  const matches = needle
    ? catalog.models.filter(
        (model) =>
          model.name.toLowerCase().includes(needle) || model.format.toLowerCase().includes(needle),
      )
    : catalog.models;
  return {
    configured: catalog.configured,
    providers: catalog.providers.map(({ id, name }) => ({ id, name })),
    sources: catalog.roots.map((root) => ({ id: sourceId(root), provider: root.provider })),
    issueCount: catalog.issues.length,
    models: matches.slice(offset, offset + limit).map(({ id, name, format, detail, skinId }) => ({
      id,
      name,
      format,
      available: !detail,
      skinId,
    })),
    total: matches.length,
    offset,
    ...(offset + limit < matches.length ? { nextOffset: offset + limit } : {}),
  };
}
export interface LibraryOperations {
  preferences: DesktopSettings;
  modelLibrary(request: ModelLibraryRequest, signal?: AbortSignal): Promise<ModelLibrarySnapshot>;
  importSkin(signal?: AbortSignal): Promise<boolean>;
  removeSkin(id: string): void;
  libraryChanged(): void;
  approve(message: string, signal: AbortSignal): Promise<void>;
}

export const libraryMcp =
  (ops: LibraryOperations): McpExtension =>
  (server) => {
    server.registerTool(
      'pet_model_library',
      {
        description:
          'List cached models, browse installed sources, refresh, or discover supported model locations. Filter by query, offset and limit. use takes a model id and selects it. add-folder/add-file take provider and ask the user to pick locally. import selects a local skin folder. remove takes a source id and keeps files. remove-skin takes an installed skin id and requires local approval. For changes pass expectedRevision from pet_desktop_state settings. No filesystem paths.',
        inputSchema: schema,
      },
      async (input, extra) => {
        const { action, id, provider, expectedRevision } = input;
        const { signal } = extra;
        signal.throwIfAborted();
        const { preferences } = ops;
        preferences.check(expectedRevision);
        const revision = preferences.revision;
        let catalog: ModelLibrarySnapshot;
        if (action === 'remove-skin') {
          const selected = preferences.snapshot().skins.find((skin) => skin.id === id);
          if (!selected || selected.builtin) throw new Error('请选择已添加的形象');
          await ops.approve(
            `移除形象「${selected.name}」和它的行为设置？\n${selected.linked ? '保留来源文件。' : '将删除导入到应用的副本。'}`,
            signal,
          );
          signal.throwIfAborted();
          preferences.check(revision);
          try {
            ops.removeSkin(selected.id);
          } catch {
            throw new Error('移除失败，请重新读取桌宠设置并检查数据目录');
          }
          catalog = await ops.modelLibrary({ action: 'list' });
        } else if (action === 'import') {
          const imported = await ops.importSkin(signal).catch(() => {
            throw new Error('无法导入，请检查模型和当前桌宠设置');
          });
          if (!imported) throw new Error('用户已取消选择');
          catalog = await ops.modelLibrary({ action: 'list' });
        } else {
          let request: ModelLibraryRequest = { action };
          if (action === 'use') {
            if (!id) throw new Error('请选择模型 id');
            request = { action, id };
          }
          if (action === 'remove') {
            const state = await ops.modelLibrary({ action: 'list' });
            const source = state.roots.find((root) => sourceId(root) === id);
            if (!source) throw new Error('来源已变化，请重新读取模型库');
            request = { action, ...source };
          }
          if (action === 'add-file' || action === 'add-folder') {
            if (!provider) throw new Error('请选择模型来源 provider');
            request = { action, provider };
          }
          signal.throwIfAborted();
          preferences.check(expectedRevision);
          try {
            catalog = await ops.modelLibrary(request, signal);
          } catch {
            throw new Error('模型库操作已取消或未完成，请在桌面查看模型来源和可用状态');
          }
          if (action !== 'list' && action !== 'use') ops.libraryChanged();
        }
        const { skinId, revision: current } = preferences.snapshot();
        return result({ ...libraryPage(catalog, input), skinId, revision: current });
      },
    );
  };
