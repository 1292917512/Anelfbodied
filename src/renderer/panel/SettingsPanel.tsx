import type { Snapshot } from '../../contracts/client';
import { UpdatePanel } from './UpdatePanel';
import { ConnectionForm } from '../../integrations/anelf/ui/ConnectionForm';
import { McpPanel } from './McpPanel';

export function SettingsPanel({
  snapshot,
  active,
  mcp,
  navigate,
  run,
}: {
  snapshot: Snapshot;
  active: boolean;
  mcp: boolean;
  navigate(view: 'settings' | 'mcp'): void;
  run(task: () => Promise<unknown>): void;
}) {
  return (
    <div className="settings-view">
      <div className="segmented" role="group" aria-label="对话与 Agent 接入">
        <button
          aria-pressed={!mcp}
          className={!mcp ? 'selected' : ''}
          onClick={() => navigate('settings')}
        >
          Anelf 对话频道
        </button>
        <button
          aria-pressed={mcp}
          className={mcp ? 'selected' : ''}
          onClick={() => navigate('mcp')}
        >
          MCP 接入
        </button>
      </div>
      {snapshot.controlNotice && (
        <div className="connection-recovery" role="status">
          <strong>本机 MCP 配置有变化</strong>
          <p>{snapshot.controlNotice}</p>
          {!mcp && (
            <button type="button" onClick={() => navigate('mcp')}>
              查看当前配置
            </button>
          )}
        </div>
      )}
      <div hidden={mcp}>
        <ConnectionForm active={active && snapshot.visible && !mcp} snapshot={snapshot} run={run} />
      </div>
      <div hidden={!mcp}>
        {active && snapshot.visible && mcp && (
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
