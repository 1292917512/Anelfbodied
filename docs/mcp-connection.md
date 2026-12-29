# Agent 管理频道连接

桌宠启动后，“连接设置 → MCP / 消息协议 → 复制 MCP 配置”提供本机 Streamable HTTP MCP 地址和认证头。将这份配置加入运行在本机的 Agent 客户端，Agent 即可控制桌宠及配置 Anelf HTTP/HTTPS 频道。不同客户端的配置文件位置由该客户端决定。

首次接入仍需要把 MCP 地址和控制 Token 提供给 Agent。桌宠不开放匿名配置，也不自动读取其他应用的凭据。本机控制 Token 与 Anelf 频道的 API Token 是两种不同的凭据。

## 工具

| 工具                       | 用途                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------- |
| `pet_connection_state`     | 读取已保存配置、修订标识、更新中状态及实际连接状态。仅返回 `hasToken`，不返回 Token。   |
| `pet_connection_check`     | 无参数。显式检查当前频道、技能关联和本机工具，返回 `skillName`、`status` 和 `message`。 |
| `pet_configure_connection` | 局部修改频道配置，默认保存并连接。省略的配置字段保持原值。                              |
| `pet_connection_control`   | `connect` 连接已保存配置；`disconnect` 断开或取消连接；`stop` 请求 Anelf 停止当前会话。 |

本地用户可选择在指定会话同步桌宠动态上下文。`pet_connection_state` 的 `settings.shareContext` 表示用户选择，`connection.context` 为当前同步结果。可能返回 `syncing`、`synced`、`occupied`、`disabled`、`unsupported` 或 `unavailable`。关闭或离线时不返回该字段。MCP 不能代用户打开同步，变更目标会清除之前的授权。同步与动作回执分别处理。

### 核对桌宠接入

先查看 `pet_connection_state` 的 `effectiveSkill`、`connection.status` 和 `revision`。只有用户需要排查接入时再调 `pet_connection_check`。检查使用 HTTP API 会话的身份、权限和审批规则，最多等待 15 秒。它读取一次技能，按关联服务分组发现工具，最多调用一次桌宠能力查询。返回值不含技能正文、工具原始响应或频道凭据。无需每轮聊天重复检查。

| 状态                                                           | 下一步                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `ready`                                                        | 本机模型版本已匹配且当前会话已激活工具组。按 `tools` 中的实际工具名调用，确认动作完成要看回执。 |
| `inactive`                                                     | 已匹配本机。查看 `activation`，按需激活 `mcp:<server>`，对 `deactivated` 先确认用户意愿。       |
| `offline` / `unsupported` / `denied` / `unconfirmed`           | 检查频道连接、SDK 可用性与审批。不能据此判断技能缺失。                                          |
| `missing` / `archived` / `unbound`                             | 核对技能名、安装来源、归档状态或已有的 MCP 关联。绑定需提交保留原有关联的完整列表。             |
| `unconfigured` / `disabled` / `disconnected` / `tools_missing` | 核对服务配置、启用状态、连接和四个动作工具。                                                    |
| `ambiguous` / `wrong_instance` / `model_unavailable`           | 多个候选时先核对目标。版本不一致或模型未就绪时确认端口和当前外观，待加载完成后重新检查。        |

### 保存连接

```json
{
  "baseUrl": "http://127.0.0.1:8091",
  "token": "频道的 api_token",
  "userId": "desktop_pet",
  "sessionId": "companion"
}
```

先调用 `pet_connection_state`，可把返回的 `revision` 作为 `expectedRevision` 传入修改请求。修订不匹配时拒绝保存，避免覆盖界面或另一个 Agent 的编辑。此参数可省略，允许调用方有意修改最新配置。`connect:false` 表示保存并保持断开。

空 Token 或省略 Token 仅在频道地址未改变时保留现有凭据；更换地址但不提供 Token 会清除旧凭据，避免向新地址发送旧 Token。`clearToken:true` 明确清除凭据。凭据按现有系统加密方式保存，系统加密不可用时只在内存保留。

## 结果与取消

操作返回 `settings`、`revision`、`updating` 和 `connection`。连接依次经过 `connecting`、`syncing`，只有 `online` 才表示连接完成。首次连接失败返回 `error` 和具体原因，不自动重试；保存的配置仍保留，可修正后再次连接。只有已建立过的连接中断才进入 `reconnecting` 并退避恢复；认证、地址或证书错误会停止重试。配置保存成功不等于频道已连接。

配置修改和连接操作串行执行，重叠的修改会被拒绝；读取状态不受影响。显式 `disconnect` 可以打断当前连接操作。MCP SDK 的取消信号和界面“取消连接”都会关闭握手和重连；已经保存的配置不回滚，后续可重试连接。

频道正在回复时，先调用 `pet_connection_control` 的 `stop`，并读取 `busy` 确认收束，再修改配置。`disconnect` 关闭本地事件流，并不等于远端 Agent 已停止。单独停止桌宠动作继续使用 `pet_cancel`。

界面使用同一连接服务，外部修改会同步显示。若界面有未保存编辑，则保留草稿并提示载入最新配置，避免静默覆盖。

## 模块边界

- `integrations/anelf/contracts.ts`：Anelf 配置输入、脱敏状态和连接控制接口。
- `integrations/anelf/connection.ts`：并发、修订校验、连接等待、取消和关闭。
- `integrations/anelf/settings.ts`：配置存储与注入的凭据加密接口；存储格式保持版本 1。
- `integrations/anelf/client.ts`：HTTP/SSE 连接及频道会话控制。
- `integrations/anelf/mcp.ts`：把 MCP 业务工具调用和取消信号交给连接服务。
- `transports/mcp-extension.ts`：通用扩展注册点；传输实现不依赖 Anelf。
- `integrations/anelf/ui/`：Anelf 表单同步与技能说明；`renderer/panel/McpPanel.tsx` 提供通用 MCP 接入配置。
