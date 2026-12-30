import { replaceFile } from '../storage/replace-file';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import type { ModelLibrarySnapshot, ModelSourceProvider, ModelReference } from '../model/source';

const rootSchema = z
  .object({ provider: z.string().max(40), path: z.string().min(1).max(1024) })
  .strict();

type ScanKind = 'refresh' | 'discover' | 'edit';

/** Persists source locations and merges provider catalogs without owning model resources. */
export class ModelLibrary {
  private roots: ModelLibrarySnapshot['roots'] = [];
  private state: ModelLibrarySnapshot;
  private freshUntil = 0;
  private pending?: { kind: ScanKind; result: Promise<ModelLibrarySnapshot> };
  constructor(
    private readonly file: string,
    private readonly providers: readonly ModelSourceProvider[],
  ) {
    this.state = {
      configured: false,
      providers: providers.map(({ id, name }) => ({ id, name })),
      roots: [],
      models: [],
      issues: [],
    };
    try {
      if (existsSync(file)) {
        this.roots = z
          .array(rootSchema)
          .max(32)
          .parse(JSON.parse(readFileSync(file, 'utf8')));
        this.state.configured = true;
        this.state.roots = structuredClone(this.roots);
      }
    } catch {
      this.state.issues.push('模型库目录配置无效，请重新添加目录');
    }
  }
  snapshot(): ModelLibrarySnapshot {
    return structuredClone(this.state);
  }
  /** Share scans across panel remounts, including scans which found no models. */
  async browse(): Promise<ModelLibrarySnapshot> {
    if (this.pending) return this.pending.result;
    if (performance.now() < this.freshUntil || (!this.state.configured && this.state.issues.length))
      return this.snapshot();
    return this.refresh(!this.state.configured);
  }
  add(input: unknown, signal?: AbortSignal): Promise<ModelLibrarySnapshot> {
    return this.enqueue('edit', () => {
      signal?.throwIfAborted();
      const root = rootSchema.parse(input);
      if (!this.providers.some((item) => item.id === root.provider))
        throw new Error('模型来源未注册');
      root.path = resolve(root.path);
      if (
        !this.roots.some(
          (item) =>
            item.provider === root.provider && item.path.toLowerCase() === root.path.toLowerCase(),
        )
      ) {
        if (this.roots.length >= 32) throw new Error('最多添加 32 个模型库目录');
        this.save([...this.roots, root]);
      }
      return this.scan(false);
    });
  }
  remove(input: unknown, signal?: AbortSignal): Promise<ModelLibrarySnapshot> {
    return this.enqueue('edit', () => {
      signal?.throwIfAborted();
      const root = rootSchema.parse(input);
      this.save(
        this.roots.filter((item) => item.provider !== root.provider || item.path !== root.path),
      );
      return this.scan(false);
    });
  }
  reference(id: string): ModelReference {
    const model = this.state.models.find((item) => item.id === id);
    if (!model || model.detail) throw new Error(model?.detail || '模型列表已改变，请刷新后重试');
    return model.reference;
  }
  refresh(discover = false): Promise<ModelLibrarySnapshot> {
    if (this.pending && (!discover || this.pending.kind === 'discover')) return this.pending.result;
    return this.enqueue(discover ? 'discover' : 'refresh', () => this.scan(discover));
  }
  /** A scan may be shared. Each source edit and the scan of its new roots run together, in order. */
  private enqueue(kind: ScanKind, run: () => Promise<ModelLibrarySnapshot>) {
    const previous = this.pending?.result ?? Promise.resolve();
    const result = previous.then(run, run).finally(() => {
      if (this.pending?.result === result) this.pending = undefined;
    });
    this.pending = { kind, result };
    return result;
  }
  private save(roots: ModelLibrarySnapshot['roots']) {
    replaceFile(this.file, JSON.stringify(roots, null, 2));
    this.roots = roots;
    this.state.configured = true;
    this.freshUntil = 0;
  }
  private async scan(discover: boolean): Promise<ModelLibrarySnapshot> {
    const issues: string[] = [];
    if (discover) {
      const roots = [...this.roots];
      for (const provider of this.providers) {
        for (const path of await provider.discover())
          if (
            roots.length < 32 &&
            !roots.some(
              (root) =>
                root.provider === provider.id && root.path.toLowerCase() === path.toLowerCase(),
            )
          )
            roots.push({ provider: provider.id, path });
      }
      this.save(roots);
    }
    const models = new Map<string, ModelLibrarySnapshot['models'][number]>();
    for (const root of this.roots) {
      try {
        const provider = this.providers.find((item) => item.id === root.provider);
        if (!provider) throw new Error('模型来源未注册');
        for (const model of await provider.scan(root.path))
          if (!models.has(model.id)) models.set(model.id, model);
      } catch (error) {
        issues.push(`${root.path}：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    this.state = {
      ...this.state,
      roots: structuredClone(this.roots),
      models: [...models.values()],
      issues,
    };
    this.freshUntil = performance.now() + 60_000;
    return this.snapshot();
  }
}
