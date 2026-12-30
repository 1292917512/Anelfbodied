import {
  incompleteMcpCredential,
  redactMcpCredentials,
  mcpConfiguration,
  type LocalControlConnection,
} from '../../shared/mcp-configuration';
import { defaultSkillName, resolveSkillName } from './skill';

const skillSource =
  'https://github.com/1292917512/Anelfbodied/tree/main/skills/anelfbodied-control';
const skillEntry =
  'https://raw.githubusercontent.com/1292917512/Anelfbodied/main/skills/anelfbodied-control/SKILL.md';

const heading = '请帮我完成 AnelfBodied 桌宠的频道接入，当前选择的技能名称是 ';
export const maskedToken = '〈已隐藏〉';

export function guideForDisplay(text: string, controlToken?: string): string {
  text = redactMcpCredentials(text, maskedToken);
  if (controlToken) text = text.replaceAll(controlToken, maskedToken);
  return text.startsWith(heading)
    ? text.replace(/"Authorization":\s*"Bearer [^"]*"/g, `"Authorization": "Bearer ${maskedToken}"`)
    : text;
}

/** Hold only the suffix that could still become a credential in the next SSE fragment. */
export function displayDelta(chunk: string, controlToken?: string) {
  const safe = redactMcpCredentials(chunk, maskedToken);
  const text = controlToken ? safe.replaceAll(controlToken, maskedToken) : safe;
  let end = text.length - incompleteMcpCredential(text);
  if (controlToken) {
    let start = Math.max(0, text.length - controlToken.length + 1);
    while ((start = text.indexOf(controlToken[0]!, start)) !== -1 && start < end) {
      if (controlToken.startsWith(text.slice(start))) {
        end = start;
        break;
      }
      start++;
    }
  }
  return { text: text.slice(0, end), held: text.slice(end) };
}

/** The control credential is omitted unless the user opted in for this request. */
export function channelGuide(
  selectedSkill: string | undefined,
  local: LocalControlConnection,
): string {
  const skillName = resolveSkillName(selectedSkill);
  const configuration = mcpConfiguration(local);
  const endpoint = new URL('/mcp', local.url).href;
  return `${heading}${skillName}。

先用 get_skill 检查该技能。${
    skillName === defaultSkillName
      ? `缺失时，请读取官方入口 ${skillEntry}，用现有技能或文件工具安装完整技能目录（包括 references 和 agents），来源：${skillSource}。已有技能请保留，不重复安装或覆盖。`
      : '这是自定义技能名称。若缺失，请说明需要对应技能的来源，不要用其他技能冒充或覆盖它。'
  }

${
  local.token
    ? '以下是本实例的 MCP 配置。只将控制凭据用于该地址，不要在回复、技能和日志中复述。\n' +
      JSON.stringify(configuration, null, 2)
    : '本机 MCP 地址为 ' +
      endpoint +
      '。本次没有附带控制 Token。可复用已验证的连接。缺少配置时请提示用户在桌宠“连接 → MCP 接入”中复制适用的专用地址并填入可信的 MCP 客户端。请勿让用户在聊天中发送专用地址或 Token。'
}

以上回环地址仅适用于桌宠所在电脑。另一台电脑需使用桌宠“连接 → MCP 接入 → 另一台电脑”生成的可达专用地址。专用地址保留完整路径，无需另填控制 Token。请勿将频道 API Token 用作控制凭据。

用 list_mcp_servers 和 get_mcp_server_config(server_name=实际服务名) 核对目标。只有缺失、地址可达且已取得凭据时才调用 add_mcp_server，参数为 name、transport="streamable_http"、url、headers 和 call_timeout=330。本机手动配置的 headers 使用请求头对象编码成的 JSON 字符串。专用地址无需认证头。不要覆盖同名的其他服务或整份文件。

先读 get_skill 返回的 mcp_servers 和 mcp_status。只有缺少关联时，才用 set_skill_mcp_servers(name="${skillName}", server_names=原有关联与实际服务名去重后的完整数组) 绑定。不要误删其他关联。停用的服务或本会话明确停用的分组要先征得用户同意。无法确定目标或缺少权限时，请说明缺少什么。

按需要用 connect_mcp_server(server_name=实际服务名) 和 activate_tool_group(group="mcp:实际服务名") 准备工具。调用该组内的 pet_capabilities 验证接入，重名时使用实际注册的带前缀工具名。确认 protocol 为 desktop-pet/1，并报告 model.status。检查期间不执行动作。日常动作通过 MCP 执行，执行回执及 ask 的真实回答由工具结果返回。频道正文只回复话语，不发送动作 JSON，不重传回执或技能标签。

请完成后明确回复安装结果。只有核实技能已存在、Skill 与目标 MCP 已绑定且 pet_capabilities 调用成功后，才回复“安装完成”，并简短说明技能名称和连接状态；已有技能核对通过也可以这样回复。若任一步未完成，回复“安装未完成”并说明原因及仍需的条件。保持普通话语，不输出动作 JSON，不复述 Token，不把收到本消息当作安装成功。`;
}
