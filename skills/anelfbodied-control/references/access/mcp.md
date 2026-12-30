# MCP 接入

## 首次连接

AnelfBodied 运行时，在“连接设置 → MCP 接入”选择 Agent 所在位置。服务使用 Streamable HTTP。用户已配置可用 MCP 工具时，直接使用当前服务。

- 本机选“复制本机接入地址”。另一台电脑选“另一台电脑”，在桌宠上选择双方可达的内网或 VPN 地址和端口，按需限制访问方 IPv4，确认后开启并复制。HTTP 只用于可信专网或加密 VPN。
- 将整个专用地址作为 MCP URL，保留原路径，无需额外请求头。它含控制凭据，切勿粘贴到聊天、日志或版本库。连接被撤销时重新获取授权，禁止自行猜测地址或替换 IP。
- 本机手动配置仍支持 `http://127.0.0.1:实际端口/mcp` 和配套 `Authorization: Bearer <控制 Token>`。此配置仅供本机客户端使用。频道 API Token 只用于对话服务。
- 仅支持 stdio 时，用 Node.js 运行源码构建的 `dist/host/stdio.js`，从客户端的安全环境传入 `EMBODIED_MCP_URL`。原本机配置可用 `EMBODIED_URL` 和 `EMBODIED_TOKEN`。安装包不提供独立的 Node 命令行运行时或外置脚本。

## 工具选择

| 工具                       | 输入                                                     | 结果                                                   |
| -------------------------- | -------------------------------------------------------- | ------------------------------------------------------ |
| `pet_capabilities`         | 可选 `compact` 或搜索分页条件                            | 协议、通用动作 Schema、限制及当前模型动作与状态        |
| `pet_execute`              | `id` 和 `commands` 或完整 `desktop-pet/1` 批次           | 等待批次结束，返回回执                                 |
| `pet_state`                | `{}` 或 `{"id":"command-id"}`                            | `{receipts:[...]}`，只查询，不执行                     |
| `pet_cancel`               | `{"id":"command-id"}` 或 `{"session":"task-session-id"}` | 等待本机动作停止，返回 `{receipts:[...]}`              |
| `pet_connection_state`     | 无参数                                                   | 脱敏频道设置、修订号与连接状态                         |
| `pet_connection_check`     | 无参数                                                   | 用户要求排查时，核对技能、工具组激活状态和当前桌宠模型 |
| `pet_configure_connection` | 部分频道配置                                             | 保存并默认连接，返回实际状态                           |
| `pet_connection_control`   | `connect`、`disconnect`、`stop`、`retry_context`         | 管理对话频道                                           |
| `pet_desktop_state`        | 无参数                                                   | 桌面偏好、窗口、模型和更新状态                         |
| `pet_configure_desktop`    | 待修改字段及可选 `expectedRevision`                      | 保存并返回桌宠设置                                     |
| `pet_desktop_control`      | `action` 及对应参数                                      | 显隐、面板、位置、模型和停止                           |
| `pet_model_library`        | `action` 及查询或选择条件                                | 模型和来源编号                                         |
| `pet_update`               | `action`                                                 | 应用更新状态                                           |
| `pet_mcp_access`           | `action` 及可选网络设置                                  | 专用地址授权状态，不含密钥                             |

管理应用配置时读[桌面设置](../control/desktop.md)。普通动作按工具参数直接提交即可。传 `compact:true` 或任一筛选条件可精简能力响应，见[动作发现](../control/model-actions.md)。需要固定截止时间时，`pet_capabilities` 返回桌宠时钟 `serverTimeMs` 和本次可用的 `batchTemplate`。将模板四个字段复制到 `pet_execute` 顶层，补上 `commands` 即可。不要将模板嵌套到同名字段。结果不确定时先用原始编号查 `pet_state`，严禁另取新模板重播同一操作。批次构造见[执行与恢复](../control/execution.md)，频道配置见[频道管理](../control/connection.md)。

MCP 初始化会返回简短的服务使用说明，stdio 网关透传同一份说明。每个工具也提供独立用途与参数定义。宿主可能不展示初始化说明，因此以实际工具 Schema 和本技能共同判断调用方式。服务说明不携带地址或 Token，不会安装 Skill 或自动建立 Anelf 关联。

成功工具结果同时提供 `structuredContent` 与 JSON 文本内容。优先读取 `structuredContent`。先检查 MCP 的 `isError`，工具调用失败不等于动作回执为 `failed`，也不证明此前动作没有发生。

## 等待与重连

为 `pet_execute` 设置覆盖排队和动作时长的客户端超时，避免宿主默认的短超时中断 `ask`。整个批次最多有效五分钟。长流程拆成多个有回执的短批次，不以并发提交绕过队列。

MCP SDK 的取消信号会触发本机动作取消。调用方取消或网络中断后仍应通过 `pet_state` 查询最终状态。关闭传输连接本身不是停止所有动作的可靠证明。

MCP 各入口最多保留 16 个会话。空闲会话在十五分钟后或容量不足时回收。服务报告会话不存在时重新初始化，再查询原命令 ID。MCP 的传输会话 ID 与命令中的 `session` 是两种标识，不能互相替换。HTTP 与 MCP 共用外部命令身份，同一批任务跨这两个入口重试时仍保持原始批次不变。
