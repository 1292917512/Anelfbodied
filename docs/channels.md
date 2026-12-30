# 频道与 AI 接入

桌宠给 Agent 提供 MCP 服务。需要直接管理桌宠或让 Agent 配置对话窗口时，先看[专用地址与配置工具](mcp-connection.md)。只使用 MCP 时对话频道可以保持离线。

## 连接 Anelf

在「连接 → Anelf 对话频道」填写 **HTTP API 频道地址**、频道 `api_token`、用户标识和会话标识。WebUI 地址、WebUI 登录密码不是频道凭据。HTTPS 使用正常的证书校验。

频道设置中的“技能名称”可填写该 Anelf 服务已有的 Skill 名称，例如 `anelfbodied-control`。客户端在用户消息的 `/api/chat` 请求中单独传递 `skills: ["anelfbodied-control"]`，Anelf 将其转为内部技能标签，加载正文及关联 MCP 状态。`message` 只传原始话语，不追加标签或协议提示。未填写、仅含空白或旧配置没有此项时，发送时统一使用默认技能 `anelfbodied-control`；读取旧配置不会改写文件。名称最多 64 字符，仅支持小写字母、数字、下划线及非首尾的连字符；不是路径，也不是文件内容。这个字段也可通过 MCP 的 `pet_configure_connection` 设置，`pet_connection_state` 的 `effectiveSkill` 返回实际选择。

客户端通过 `/api/chat` 发消息、`/api/chat/stream` 接收 SSE、`/api/sessions/history` 同步历史，通过 `/api/sessions/control` 停止会话。频道回复只作为话语显示，JSON 形状的内容也不会执行动作。Agent 通过 Skill 关联的 MCP 控制桌宠，工具执行与最终文字回复可以在同一轮完成。

需要排查技能与动作工具的关联时点击“检查接入”。桌宠使用已保存的频道身份查询 Anelf SDK，调用一次 `get_skill`。该读取计入技能使用次数，可能需要工具审批。找到唯一匹配的已连接工具组后，检查会通过 Anelf 调用该组的 `pet_capabilities`，校验协议、模型就绪状态和本机模型版本。检查不会发聊天、提交动作、启用服务或写入绑定。模型刚切换时可待加载完成后重试。

检查结果显示检查时间，只反映该时刻的状态。同一连接在不同页面间切换会保留检查结果，返回页面时不会自动读取技能。切换模型版本、变更连接或开始新一轮回复后，按需重新检查。未激活时，Agent 可按需唤醒工具组。若服务已明确停用，需先确认用户意愿。旧版未开放 SDK 时仍可聊天，请手动核对技能与绑定。详情见 [MCP 连接配置](mcp-connection.md)。

“让 AI 安装技能”会向当前 Anelf 发送独立的安装请求。展开“说明与安装进度”可查看脱敏预览和回复。默认只提供本机 MCP 地址及安装步骤。一般直接把本机或局域网专用地址填入可信客户端的 MCP 服务配置。若勾选“仅本次安装附带桌宠控制 Token”，真实 Token 将进入目标 Anelf 会话记录，桌宠本地对安装说明的遮盖不会删除服务端记录。发送后或离开当前设置页时，客户端会清除此勾选。安装请求省略 `skills`，后续聊天正常携带技能。启动和自动重连不会触发检查或安装。

「更多选项」中可指定启动自动连接。关闭它后可以只保存，稍后从面板或通过 MCP 主动连接。首次启动无频道配置时保持离线。选择保存并连接后依次显示“连接中 → 同步历史 → 已连接”。固定状态栏显示当前阶段；配置保存成功不代表已连接。首次连接失败会显示原因并停止尝试，可修改配置或手动重试；等待响应超过 15 秒视为超时，连接和同步均可取消。历史暂时不可用但实时连接正常时，保留连接并显示提示。

桌宠保留会话 SSE 以接收主动消息。发送时先用本轮 `message_id` 订阅，确认响应头 `X-Anelf-Stream-Scope: message` 后用同一编号提交消息。此时仅采用对应流的回复。停止时优先使用 `turn_started` 或增量携带的 `run_id`，排队中的精确订阅按 `message_id` 停止。`pending` 表示仍需等待终帧。旧服务首次忽略该参数或返回 422 时使用原会话流，未取得执行编号时旧版停止操作作用于该会话。建议为桌宠分配独立会话。确认支持精确订阅后若确认头意外消失，本轮不会发送。

SSE 中断后会话流退避重连，认证失败、接口错误或证书无效时停止重试。收到 `resync` 后会丢弃不完整草稿，并在终帧到达或订阅中断时核对近期历史。历史仅补充显示，不重播动作。发送结果未确认时不会自动重发，先检查历史和执行回执。`ask` 的回答由 MCP 执行回执返回。

## 让 Agent 了解当前桌宠

在“连接设置 → Anelf 对话频道”中填写目标地址、用户和会话，勾选“向 Agent 同步桌宠状态”，再点“保存并连接”。默认关闭，已有配置不会自动开启。更换地址、用户或会话时会重置共享选择。也可按用户意愿通过 MCP 指定 `shareContext`，在线时用 `retry_context` 重试同步。开启后即便不发送聊天，形象切换、动作、隐藏和触摸也会更新该会话的状态。

- 看到“已同步”表示服务器确认保存了快照，并报告已开启注入。模型调用前由频道提供最新快照，实际能看到多少仍受服务端上下文预算影响。普通消息仍通过 `skills` 选择技能，聊天正文保持原样。
- 快照只含会话专用的来源标记、可见性、正在执行的动作类别、模型类型与版本、可用动作数量、行为映射索引，以及最近约 15 秒内的一次抚摸、拖动、放下、取消拖动或停止。模型名称、动作描述、屏幕内容、位置、路径、用户输入、问答结果和密钥均不在快照中。动作列表按需从 MCP 读取。
- 短时间内的变化会合并，状态没变就不重复写入。发送聊天前会尝试核对快照，最多额外等待 450 毫秒。重连后重新核对。快照服务不可用时，聊天和 MCP 仍可单独使用。
- 每个会话只有一个快照。写入前先读取 `/api/sessions/context`。发现其他来源或已有技能列表时保留原内容，并在界面提示。退出、断开或关闭同步时，仅在再次核对匹配后尝试清除。断网、异常退出时可能残留旧值，后续重连会核对。服务端当前没有原子条件写入，多个应用同时抢写仍有竞争风险，建议使用专用会话。

## HTTP 与 MCP

「连接 → MCP 接入」提供专用地址，可直接连接本机或受信任内网中的桌宠。原本机手动配置默认使用 `http://127.0.0.1:46187/mcp`，控制 Token 见「本机手动配置」。此手动入口和本机 `/v1` 接口使用 `Authorization: Bearer <Token>`。局域网入口独立监听，仅提供专用地址对应的 MCP 服务。

动作工具为 `pet_capabilities`、`pet_execute`、`pet_cancel`、`pet_state`。执行最长持续五分钟，默认等待终态时建议将调用超时设为 330 秒。短超时客户端可在 `pet_execute` 顶层加 `"waitMs":0`，再用 `pet_state` 传原 `id` 和 `"waitMs":15000` 等待结果。取消执行调用会请求停止对应动作，取消查询只结束查询。另提供 `pet_connection_state`、`pet_connection_check`、`pet_configure_connection`、`pet_connection_control`，用于管理频道设置、检查接入和请求停止。桌面设置、模型库、更新和授权工具见 [MCP 接入与管理](mcp-connection.md)。

MCP 普通反馈可以直接调用 `pet_execute`。每次使用全新唯一编号，示例如下。

```json
{
  "id": "review-41d8b26e",
  "commands": [{ "action": "say", "text": "整理好了", "emotion": "happy" }]
}
```

查询模型时，`pet_capabilities` 不带参数返回完整结果。传 `compact:true` 可精简为模型状态、行为绑定、动作统计与前 12 项动作。传 `kind`、`query`、`offset` 或 `limit` 也会启用精简模式。按同一筛选条件用 `model.nextOffset` 翻页。每项的 `index` 对应完整动作表，可与会话状态的 `mapped` 对照。

### stdio 网关

仅支持 stdio 的客户端可用 Node.js 运行本项目构建的网关，将 `EMBODIED_MCP_URL` 设置为整条专用地址。下例为结构示意，实际密钥应放在可信的客户端配置中。

```json
{
  "mcpServers": {
    "AnelfBodied": {
      "command": "node",
      "args": ["E:/ELFProgram/DeskTop_Embodied/dist/host/stdio.js"],
      "env": {
        "EMBODIED_MCP_URL": "替换为 MCP 接入页复制的完整专用地址"
      }
    }
  }
}
```

也可沿用 `EMBODIED_URL` 和 `EMBODIED_TOKEN` 连接本机手动入口。专用地址优先，网关不会向它附加本机控制 Token。

### 本机 HTTP 示例

以下示例使用 Node.js。

```js
const command = {
  protocol: 'desktop-pet/1',
  id: crypto.randomUUID(),
  session: crypto.randomUUID(),
  expiresAt: Date.now() + 60_000,
  commands: [
    { action: 'say', text: '你好，我在。', durationMs: 3000 },
    { action: 'ask', question: '继续吗？', options: ['继续', '稍后'] },
  ],
};
await fetch('http://127.0.0.1:46187/v1/commands', {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify(command),
});
```

动作与可靠性边界见 [控制协议](protocol.md)，模块划分见 [开发说明](development.md)，Unity 等前端的接口边界见 [前端扩展](frontends.md)。

## AI 操作 Skill

项目与安装包均提供 [anelfbodied-control](../skills/anelfbodied-control/SKILL.md)。将整个 `skills/anelfbodied-control/` 文件夹交给 Agent 的 Skill 加载器，保留 `references/` 的目录层级。入口按 MCP、HTTP、Anelf 频道和表达、移动、问答、连接管理、取消恢复分别引导阅读。

Anelf 服务端安装相应 Skill 后，将它绑定到实际桌宠 MCP 服务，再通过 MCP 或桌宠对话频道设置指定技能名称。关联不等于连接或工具激活，Agent 按任务需要唤醒；详见 [频道与技能绑定](../skills/anelfbodied-control/references/access/anelf-channel.md)。客户端不上传或安装服务端技能。服务端需支持 `/api/chat` 的 `skills` 字段；频道已连接不代表技能或 MCP 已就绪。Anelf 只自动加载 `SKILL.md` 正文，关键操作规则已放在入口，分层文档供按需查阅。另一台电脑使用「MCP 接入 → 另一台电脑」中的专用地址。
