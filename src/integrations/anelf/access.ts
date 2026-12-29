import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PROTOCOL } from '../../protocol/schema';
import type { ModelCapabilities } from '../../protocol/model';
import type { AccessReport } from './contracts';
import type { ConnectionConfig } from './schema';
import { resolveSkillName } from './skill';

const serverState = z.object({
  name: z.string(),
  configured: z.boolean().nullable(),
  enabled: z.boolean().optional(),
  connected: z.boolean().optional(),
  activation: z.enum(['active', 'sleeping', 'deactivated', 'unavailable', 'on_demand']).optional(),
});
const skillInfo = z.object({
  ok: z.literal(true),
  name: z.string(),
  state: z.string(),
  mcp_servers: z.array(z.string().min(1).max(256)).max(16),
  mcp_status: z.array(serverState).max(16),
});
const catalog = z.object({
  status: z.literal('ok'),
  tools: z.array(z.object({ function: z.object({ name: z.string() }) })),
});
const toolResult = z.object({
  status: z.string(),
  result: z.record(z.string(), z.unknown()),
  request_id: z.string(),
});
const capabilities = z.object({
  protocol: z.literal(PROTOCOL),
  model: z.object({ revision: z.string().min(1), status: z.string() }),
});

function petTools(server: string, names: string[]): AccessReport['tools'] {
  // Anelf prefixes a colliding tool with the sanitized server name.
  const prefix = server.replace(/[^A-Za-z0-9_-]/gu, '_') + '__';
  const find = (name: string) => {
    const matches = names.filter((item) => item === name || item === prefix + name);
    return matches.length === 1 ? matches[0] : undefined;
  };
  const pet_capabilities = find('pet_capabilities');
  const pet_execute = find('pet_execute');
  const pet_state = find('pet_state');
  const pet_cancel = find('pet_cancel');
  if (pet_capabilities && pet_execute && pet_state && pet_cancel)
    return { pet_capabilities, pet_execute, pet_state, pet_cancel };
}

/** Explicit diagnostic only. No chat, local credential, tool arguments from the caller or setup writes. */
export async function checkAnelfAccess(
  config: ConnectionConfig,
  fetcher: typeof fetch,
  currentModel: () => Pick<ModelCapabilities, 'revision' | 'status'> | undefined,
  signal: AbortSignal,
): Promise<AccessReport> {
  const skillName = resolveSkillName(config.skillName);
  const report = (status: AccessReport['status'], message: string): AccessReport => ({
    skillName,
    status,
    message,
  });
  const timeout = AbortSignal.timeout(15000);
  const requestSignal = AbortSignal.any([signal, timeout]);
  const request = async (path: string, body?: object): Promise<unknown> => {
    requestSignal.throwIfAborted();
    const response = await fetcher(new URL(config.baseUrl + '/api/sdk/tools' + path), {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        ...(config.token ? { Authorization: 'Bearer ' + config.token } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: requestSignal,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SdkError(response.status);
    }
    return response.json();
  };
  const discover = async (group: string) => {
    const data = catalog.parse(await request('?' + new URLSearchParams({ group })));
    return data.tools.map((tool) => tool.function.name);
  };
  const invoke = async (name: string, args: object) => {
    const id = randomUUID();
    const data = toolResult.parse(
      await request('/' + encodeURIComponent(name), {
        user_id: config.userId,
        session_id: config.sessionId,
        request_id: id,
        arguments: args,
      }),
    );
    if (data.request_id !== id) throw new Error('Unexpected request id');
    return data;
  };

  try {
    if (!(await discover('skills')).includes('get_skill'))
      return report('unsupported', '当前频道未提供 get_skill，请让 Agent 手动核对技能和 MCP。');
    const info = await invoke('get_skill', { name: skillName });
    if (info.status === 'error' && info.result.cause === 'not_found')
      return report('missing', '未找到所选技能，请核对名称或安装技能。');
    if (info.status !== 'ok' || info.result.error)
      return report('unconfirmed', '读取技能未成功，请核对 Anelf 工具权限后重试。');
    const skill = skillInfo.parse(info.result);
    if (skill.name !== skillName) return report('unconfirmed', '返回的技能名称不符，请重新检查。');
    if (skill.state === 'archived') return report('archived', '技能已归档，请恢复或选择可用技能。');
    if (!skill.mcp_servers.length)
      return report(
        'unbound',
        '技能尚未绑定 MCP，请用 set_skill_mcp_servers 保留原有关联并加入桌宠服务。',
      );

    const servers = skill.mcp_servers.map((name) => skill.mcp_status.find((s) => s.name === name));
    if (servers.length === 1) {
      const single = servers[0];
      if (single?.configured === false)
        return {
          ...report('unconfigured', '关联的服务不存在，请用 list_mcp_servers 核对配置。'),
          server: single.name,
        };
      if (single?.configured && single.enabled === false)
        return {
          ...report('disabled', '关联的 MCP 已停用，请先确认是否允许启用。'),
          server: single.name,
        };
      if (single?.configured && single.enabled && single.connected === false)
        return {
          ...report(
            'disconnected',
            '关联的 MCP 未连接，请核对地址和凭据，再用 connect_mcp_server 连接。',
          ),
          server: single.name,
        };
    }
    const candidates = [];
    for (const server of servers) {
      if (!server?.configured || !server.enabled || !server.connected) continue;
      const tools = petTools(server.name, await discover('mcp:' + server.name));
      if (tools) candidates.push({ server, tools });
    }
    if (candidates.length > 1)
      return report(
        'ambiguous',
        '技能关联了多个桌宠服务，请核对目标实例及绑定。未调用任何桌宠工具。',
      );
    const match = candidates[0];
    if (!match) {
      if (servers.some((s) => s?.configured == null))
        return report('unconfirmed', 'Anelf 未提供完整的 MCP 状态，请稍后重新检查。');
      return report(
        'tools_missing',
        '未找到包含四个桌宠工具的已连接服务，请核对 MCP 绑定和工具权限。',
      );
    }
    const { server, tools } = match;
    const response = await invoke(tools.pet_capabilities, {});
    const remote = capabilities.safeParse(response.result);
    if (response.status !== 'ok' || response.result.error || !remote.success)
      return report(
        'unconfirmed',
        'pet_capabilities 未返回可核对的模型信息，请检查 MCP 连接与权限。',
      );
    const local = currentModel();
    if (!local || local.status !== 'ready' || remote.data.model.status !== 'ready')
      return report('model_unavailable', '桌宠模型尚未就绪，请等待加载完成或检查外观设置。');
    if (remote.data.model.revision !== local.revision)
      return report(
        'wrong_instance',
        '模型版本与本机不一致，请确认桌宠实例和端口。若刚切换外观，请重试。',
      );
    if (!server.activation || server.activation === 'unavailable')
      return report('unconfirmed', '已核对本机模型，当前会话的工具可用性仍需核实。');
    return {
      ...report(
        server.activation === 'active' ? 'ready' : 'inactive',
        server.activation === 'active'
          ? '已通过 Anelf 核对本机模型，当前会话的桌宠工具已激活。'
          : server.activation === 'deactivated'
            ? '已核对本机模型，本会话已停用该工具组，请先确认是否要重新启用。'
            : '已核对本机模型，需要动作时请让 Agent 用 activate_tool_group 唤醒工具组。',
      ),
      server: server.name,
      activation: server.activation,
      tools,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted)
      return report('unconfirmed', '接入检查超时，请核对 Anelf 授权状态后重试。');
    if (error instanceof SdkError) {
      if ([401, 403].includes(error.status))
        return report('denied', 'Anelf 未授权本次检查，请核对 API Token 与工具审批。');
      if ([404, 405].includes(error.status))
        return report('unsupported', '该频道没有开放所需的 SDK 接口或工具，请让 Agent 手动核对。');
    }
    return report('unconfirmed', '无法核对接入状态，请检查 SDK 响应和网络后重试。');
  }
}

class SdkError extends Error {
  constructor(readonly status: number) {
    super('Anelf SDK request failed');
  }
}
