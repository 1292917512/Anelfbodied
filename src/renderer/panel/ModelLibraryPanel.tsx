import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelLibrarySnapshot } from '../../model/source';
import type { ModelLibraryRequest } from '../../contracts/client';
import { Icon } from '../components/Icon';

const pageSize = 20;

export function ModelLibraryPanel({ activeSkin }: { activeSkin?: string }) {
  const [catalog, setCatalog] = useState<ModelLibrarySnapshot>();
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState('');
  const [error, setError] = useState<{ text: string; id?: string }>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [provider, setProvider] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const list = useRef<HTMLDivElement>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => window.embodied.onLibraryChange(() => setRevision((r) => r + 1)), []);
  const loaded = !!catalog;
  useEffect(() => {
    if (!revision || !loaded || busy) return;
    let current = true;
    void window.embodied
      .modelLibrary({ action: 'list' })
      .then((state) => {
        if (current) setCatalog(state);
      })
      .catch(() => {
        if (current) setError({ text: '模型库已更改，请刷新列表' });
      })
      .finally(() => {
        if (current) setRevision(0);
      });
    return () => {
      current = false;
    };
  }, [revision, loaded, busy]);
  const resetPage = () => {
    setLimit(pageSize);
    if (list.current) list.current.scrollTop = 0;
  };
  const execute = async (request: ModelLibraryRequest, message: string) => {
    if (busy) return;
    setBusy(message);
    setLoading(request.id ?? '');
    setError(undefined);
    try {
      const state = await window.embodied.modelLibrary(request);
      setCatalog(state);
      if (!provider) setProvider(state.providers[0]?.id ?? '');
      if (request.action !== 'use') resetPage();
    } catch (error) {
      setError({
        id: request.id,
        text:
          error instanceof Error
            ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
            : String(error),
      });
    } finally {
      setBusy('');
      setLoading('');
    }
  };
  const models = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (
      catalog?.models.filter(
        (model) =>
          (!filter || (filter === 'unavailable') === Boolean(model.detail)) &&
          (!needle ||
            model.name.toLowerCase().includes(needle) ||
            model.format.toLowerCase().includes(needle)),
      ) ?? []
    );
  }, [catalog, filter, search]);
  const count = catalog?.models.length ?? 0;
  const unavailable = useMemo(
    () => catalog?.models.filter((model) => !!model.detail).length ?? 0,
    [catalog],
  );
  const filtered = !!search.trim() || !!filter;
  return (
    <details
      className="model-library"
      onToggle={(event) => {
        if (event.currentTarget.open && !catalog && !busy)
          void execute({ action: 'browse' }, '正在检索模型库…');
      }}
    >
      <summary>
        模型库{' '}
        {catalog && (
          <small>
            {count - unavailable} 个可选{unavailable ? ' · ' + unavailable + ' 个不可用' : ''}
          </small>
        )}
      </summary>
      <p className="hint">直接使用本机或 Steam 中的模型。移除来源会保留原文件和已引用的形象。</p>
      {catalog && catalog.providers.length > 1 && (
        <select
          aria-label="模型来源"
          value={provider}
          onChange={(event) => setProvider(event.target.value)}
        >
          {catalog.providers.map((source) => (
            <option key={source.id} value={source.id}>
              {source.name}
            </option>
          ))}
        </select>
      )}
      <div className="library-tools">
        <button
          disabled={!!busy || !provider}
          onClick={() => void execute({ action: 'add-folder', provider }, '正在读取目录…')}
        >
          添加目录
        </button>
        <button
          disabled={!!busy || !provider}
          onClick={() => void execute({ action: 'add-file', provider }, '正在读取模型包…')}
        >
          添加模型文件
        </button>
        <button
          disabled={!!busy}
          onClick={() => void execute({ action: 'discover' }, '正在查找 Steam 模型库…')}
        >
          自动查找
        </button>
        <button disabled={!!busy} onClick={() => void execute({ action: 'refresh' }, '正在刷新…')}>
          <Icon name="reset" />
          刷新
        </button>
      </div>
      {busy && !loading && (
        <p className="hint" role="status">
          {busy}
        </p>
      )}
      {error && !error.id && (
        <p className="model-library-error" role="alert">
          {error.text}
        </p>
      )}
      {!!catalog?.roots.length && (
        <details className="library-locations">
          <summary>来源目录 · {catalog.roots.length}</summary>
          {catalog.roots.map((root) => (
            <div key={root.provider + ':' + root.path}>
              <span title={root.path}>{root.path}</span>
              <button
                disabled={!!busy}
                aria-label={'移除来源 ' + root.path}
                onClick={() => void execute({ action: 'remove', ...root }, '正在更新目录…')}
              >
                移除
              </button>
            </div>
          ))}
        </details>
      )}
      {!!catalog?.issues.length && (
        <details className="model-library-error">
          <summary>{catalog.issues.length} 个来源无法读取，查看原因</summary>
          {catalog.issues.map((issue) => (
            <p key={issue}>{issue}</p>
          ))}
        </details>
      )}
      {(!!count || filtered) && (
        <div className="action-tools library-filter">
          <input
            type="search"
            aria-label="搜索模型库"
            placeholder="搜索名称或格式"
            maxLength={100}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetPage();
            }}
          />
          <select
            aria-label="模型可用性"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              resetPage();
            }}
          >
            <option value="">全部 · {count}</option>
            <option value="available">可选 · {count - unavailable}</option>
            <option value="unavailable">不可用 · {unavailable}</option>
          </select>
        </div>
      )}
      {filtered && (
        <div className="library-result">
          <span role="status">
            {models.length ? '匹配 ' + models.length + ' 个模型' : '没有匹配的模型'}
          </span>
          <button
            className="text-button"
            onClick={() => {
              setSearch('');
              setFilter('');
              resetPage();
            }}
          >
            清空筛选
          </button>
        </div>
      )}
      <div className="library-models" ref={list}>
        {models.slice(0, limit).map((model) => {
          const selected = !!activeSkin && activeSkin === model.skinId;
          return (
            <div className="library-model" key={model.id} data-selected={selected}>
              <div>
                <strong>{model.name}</strong>
                <small>
                  {model.format}
                  {model.detail ? ' · ' + model.detail : selected ? ' · 使用中' : ' · 只读引用'}
                </small>
                {error?.id === model.id && (
                  <p className="model-library-error" role="alert">
                    {error.text}
                  </p>
                )}
              </div>
              <button
                disabled={!!busy || !!model.detail}
                title={model.detail || (selected ? '从原文件重新载入' : '使用 ' + model.name)}
                onClick={() => void execute({ action: 'use', id: model.id }, '正在加载模型…')}
              >
                {loading === model.id ? '加载中…' : selected ? '重新载入' : '使用'}
              </button>
            </div>
          );
        })}
        {models.length > limit && (
          <button className="show-more" onClick={() => setLimit(limit + pageSize)}>
            显示更多 · 还有 {models.length - limit} 个
          </button>
        )}
      </div>
      {!busy && !count && !filtered && !error && (
        <p className="hint">
          没有找到模型。可添加 Live2DViewerEX 目录、原生模型目录或导出的 WPK / LPK 文件。
        </p>
      )}
    </details>
  );
}
