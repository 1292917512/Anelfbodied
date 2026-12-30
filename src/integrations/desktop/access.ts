import { z } from 'zod';
import { accessChangeSchema } from '../../contracts/mcp-access';
import type { McpAccess } from '../../application/mcp-access';
import { mcpResult as result, type McpExtension } from '../../transports/mcp-extension';
import type { DesktopOperations } from './mcp';

/** Network grants are separate from the optional conversation target. */
export const accessMcp =
  (access: McpAccess, approve: DesktopOperations['approve']): McpExtension =>
  (server) => {
    server.registerTool(
      'pet_mcp_access',
      {
        description:
          'Inspect direct MCP access status and available private IPv4 addresses. Changes require one-time approval on the desktop. For enable_lan supply lan.host, lan.port and optionally lan.peer. Only the local user can copy the resulting secret address. Revoking your current link disconnects you immediately. For a chat target use pet_configure_connection.',
        inputSchema: accessChangeSchema
          .extend({ action: accessChangeSchema.shape.action.or(z.literal('status')) })
          .strict(),
      },
      async ({ action, lan, expectedRevision }, extra) => {
        const state = access.snapshot();
        if (action === 'status') return result(state);
        if (expectedRevision !== undefined && expectedRevision !== state.revision)
          throw new Error('MCP 接入设置已变化，请刷新后再试');
        if ((action === 'enable_lan') !== !!lan) throw new Error('仅开启局域网时需要提供网络设置');
        if (
          lan &&
          (!state.interfaces.includes(lan.host) ||
            state.lan?.active ||
            state.transport === 'incomplete')
        )
          throw new Error('当前无法开启此地址，请检查网络、已有接入和证书设置');
        if (
          (action === 'issue_local' && state.localIssued) ||
          (action === 'revoke_local' && !state.localIssued) ||
          (action === 'disable_lan' && !state.lan)
        )
          return result(state);
        const message = lan
          ? `允许 Agent 通过内网 ${lan.host}:${lan.port} 管理桌宠和全部设置？\n${lan.peer ? '仅允许 ' + lan.peer : '允许持有专用地址的内网设备'}。${state.transport === 'http' ? 'HTTP 未加密，仅用于可信专网或加密 VPN。' : '使用 HTTPS。'}确认后请在 MCP 面板复制地址。`
          : action === 'issue_local'
            ? '生成本机 MCP 专用地址？请在接入面板中复制。'
            : action === 'disable_lan'
              ? '关闭局域网 MCP 并撤销此地址？正在使用它的 Agent 会断开。'
              : '撤销本机 MCP 专用地址？正在使用它的 Agent 会断开。';
        await approve(message, extra.signal);
        await access.change({ action, lan, expectedRevision: state.revision }, extra.signal);
        return result(access.snapshot());
      },
    );
  };
