import { useEffect, useState } from 'react';
import type { Snapshot } from '../../contracts/client';
import { UpdatePanel } from './UpdatePanel';
import { ConnectionForm } from '../../integrations/anelf/ui/ConnectionForm';
import { McpPanel } from './McpPanel';

export function SettingsPanel({
  snapshot,
  active,
  run,
}: {
  snapshot: Snapshot;
  active: boolean;
  run(task: () => Promise<unknown>): void;
}) {
  const [source, setSource] = useState<'anelf' | 'mcp'>('anelf');
  useEffect(() => {
    if (!active) setSource('anelf');
  }, [active]);
  return (
    <div className="settings-view">
      <div className="segmented" role="group" aria-label="对话与 Agent 接入">
        <button
          aria-pressed={source === 'anelf'}
          className={source === 'anelf' ? 'selected' : ''}
          onClick={() => setSource('anelf')}
        >
          Anelf 对话频道
        </button>
        <button
          aria-pressed={source === 'mcp'}
          className={source === 'mcp' ? 'selected' : ''}
          onClick={() => setSource('mcp')}
        >
          MCP 接入
        </button>
      </div>
      {snapshot.controlNotice && (
        <div className="connection-recovery" role="status">
          <strong>本机 MCP 配置有变化</strong>
          <p>{snapshot.controlNotice}</p>
          {source !== 'mcp' && (
            <button type="button" onClick={() => setSource('mcp')}>
              查看当前配置
            </button>
          )}
        </div>
      )}
      <div hidden={source !== 'anelf'}>
        <ConnectionForm
          active={active && snapshot.visible && source === 'anelf'}
          snapshot={snapshot}
          run={run}
        />
      </div>
      <div hidden={source !== 'mcp'}>
        {active && snapshot.visible && source === 'mcp' && (
          <McpPanel
            url={snapshot.apiUrl}
            access={snapshot.mcpAccess}
            showManual={!!snapshot.controlNotice}
            run={run}
          />
        )}
      </div>
      <details className="disclosure">
        <summary>应用与更新</summary>
        <p className="hint">{snapshot.dataDirectory}</p>
        <button onClick={() => run(() => window.embodied.openLocation('data'))}>
          打开数据目录
        </button>
        <UpdatePanel state={snapshot.update} run={run} />
      </details>
    </div>
  );
}
