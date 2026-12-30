# 用 MCP 接入和配置桌宠

运行 AnelfBodied 后，Agent 可以直接连接桌宠提供的 Streamable HTTP 服务。首次启动无需配置频道。想在桌宠里聊天时，再由 Agent 配置对话窗口，或在面板手动填写频道。

## 取得一条专用地址

在托盘菜单点击「MCP 接入」，或打开面板的「连接 → MCP 接入」。将复制结果填进可信 Agent 客户端的 MCP 服务 URL，保留完整路径，选择 Streamable HTTP，无需另填请求头。

| Agent 所在位置     | 桌宠端操作                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| 同一台电脑         | 点击「复制本机接入地址」。重复复制会得到同一条地址。                                                                            |
| 另一台电脑         | 展开「另一台电脑」，选择双方可互通的内网或 VPN 地址及端口。可填写对方 IPv4 限制来源。信任该网络后点击「开启并复制局域网地址」。 |
| 本机已有请求头配置 | 展开「本机手动配置」，沿用 `/mcp` 和配套 Bearer 请求头。原有 HTTP 消息协议仍使用这份凭据。                                      |

**专用地址本身含控制权限。** 只填在客户端的服务配置中。请勿贴到对话、截图、公开仓库或工单。客户端、代理或剪贴板历史可能保存地址。怀疑泄露时在面板撤销对应地址，再重新生成。撤销会关闭该入口的 MCP 会话，其他入口仍有效。已经保存的设置保留，已受理的动作应按原编号查询。撤销时如果写入失败，地址在当前运行期间立即失效。重启前请修复写入权限，点击「重新保存撤销操作」。

### 网络范围

- 本机固定监听回环地址，默认端口 `46187`。若默认端口被占用，应用会提示临时改用空闲端口，请重新复制。手动指定 `EMBODIED_PORT` 时按指定端口启动。
- 局域网默认关闭，独立端口默认 `46188`，可选 1024–65535。只绑定所选内网 IPv4，包含 `10/8`、`172.16/12`、`192.168/16` 和 VPN 常用的 `100.64/10`。此入口仅接受持有专用地址的内网来源，可进一步限制为一台电脑。它不提供 `/v1` 接口和手动认证入口。
- **HTTP 会以明文传输地址和内容。** 只在可信专网或加密 VPN 使用。需要 HTTPS 时，在启动桌宠前将 `EMBODIED_MCP_TLS_CERT` 和 `EMBODIED_MCP_TLS_KEY` 设为本机 PEM 证书链和私钥文件的路径。证书应覆盖所选 IP，并由对端信任。重启后在面板确认 HTTPS。证书配置不完整、文件不可用或已保存的 HTTPS 配置缺失时保持关闭。
- 显式开启的局域网设置会在下次启动恢复。网络变化后，刷新网卡列表并重新选择。应用不会切到任意网卡或自动修改防火墙。连接失败时核对两端路由、端口、允许来源和证书。避免把端口公开到互联网。
- 只支持 stdio 的客户端见 [stdio 网关](channels.md#stdio-网关)。传输和认证机制可参考 [MCP Streamable HTTP 规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) 和 [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)。专用地址是本应用的接入方式。

## 第一次调用

先用 `pet_desktop_state` 读取桌宠设置，再用 `pet_connection_state` 查看对话目标。此时 `connection.status` 可以是 `offline`。这表示频道未连接，桌宠管理工具仍可用。MCP 面板显示各专用地址保留的会话数。会话按入口隔离，每个入口最多保留 16 个会话，空闲时可被回收。会话不存在时重新初始化。

| 要做的事                                     | 工具                                                         | 变更前读取                                       |
| -------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| 形象、大小、声音、行为                       | `pet_configure_desktop`                                      | `pet_desktop_state` 的 `settings.revision`       |
| 频道地址、凭据、用户、会话、技能、启动与同步 | `pet_configure_connection`                                   | `pet_connection_state` 的 `revision`             |
| MCP 本机授权和网络接入                       | `pet_mcp_access`                                             | `{"action":"status"}` 返回的 `revision`          |
| 窗口、位置、预览和停止动作                   | `pet_desktop_control`                                        | `pet_desktop_state` 的 `pet`、`panel` 和 `model` |
| 模型库与来源                                 | `pet_model_library`                                          | `{"action":"list"}`，首次浏览用 `browse`         |
| 检查、下载、取消、安装更新                   | `pet_update`                                                 | `{"action":"state"}` 的 `supported` 和 `phase`   |
| 发现动作、执行、查询回执、取消               | `pet_capabilities`、`pet_execute`、`pet_state`、`pet_cancel` | [动作与回执协议](protocol.md)                    |

修改设置只传需要变更的字段，建议附上对应的 `expectedRevision`。三个领域的修订号独立。若面板或其他 Agent 已经修改同一组配置，重新读取后按用户意图合并。模型动作使用独立的 `model.revision`。超时后先核对实际状态或原回执。

## 由 Agent 设置对话窗口

用 `pet_configure_connection` 填写从**桌宠所在电脑**可达的 HTTP API 频道地址。示例先保存并保持离线。若频道要求认证，另通过可信的工具参数传入该频道的 `token`。

```json
{
  "baseUrl": "https://agent.example.com",
  "userId": "desktop_pet",
  "sessionId": "companion",
  "skillName": "anelfbodied-control",
  "shareContext": false,
  "autoConnect": false,
  "connect": false
}
```

- `connect` 默认开启，保存后立即连接。设为 `false` 会断开并只保存，除非显式指定 `autoConnect:true`，否则同时关闭启动自动连接。单次连接或断开不会修改下次启动偏好。
- 地址不变时省略或留空 `token` 可保留原凭据。更换地址会清除原凭据。明确清除用 `clearToken:true`。系统加密不可用时凭据只在本次运行有效。状态查询只提供 `hasToken`。
- `skillName` 留空使用默认技能，实际选择见 `effectiveSkill`。按用户意愿用 `shareContext` 控制桌宠状态同步。更换地址、用户或会话时默认关闭共享。同步结果见 `connection.context`。
- `pet_connection_control` 的 `action` 可用 `connect`、`disconnect`、`stop` 或 `retry_context`。后者要求已在线且启用同步。只有 `connection.status` 为 `online` 才表示对话频道已连接。首次失败检查 `detail`，已保存设置仍可修改。
- 配置写入和连接操作串行执行。连接中可显式断开，取消握手保留已保存的设置。变更会同步到面板，未保存的草稿会提示冲突。频道正在回复时等待 `busy:false`，确需打断才使用 `stop`。断开本地事件流不能证明远端推理已停止。

## 调整桌面

例如调用 `pet_configure_desktop`，将大小设为 150%，声音设为 30%，恢复触摸行为的默认映射。

```json
{ "scale": 1.5, "volume": 30, "bindings": { "touch": null } }
```

`scale` 允许 0.25–10。音量为 0 时静音并保留上次音量，单独开关用 `muted`。从 `settings.skins` 选择 `skinId`。行为映射按皮肤保存，使用已发现的动作名，空字符串关闭行为，`null` 恢复默认。可用 `expectedSkinId` 校验变更前的形象。组合修改先完整校验，再持久化并通知面板。只改声音、大小或行为时保持模型版本。

用 `pet_desktop_control` 的 `open_panel` 打开面板。`view: "mcp"` 直达接入页，`view: "settings"` 直达对话配置。用户明确要求记住位置时，用 `set_position` 指定屏幕和坐标。临时移动使用 `pet_execute` 的 `move`，不会覆盖保存的位置。

窗口、模型、更新和接入管理的具体参数见 [桌面操作说明](../skills/anelfbodied-control/references/control/desktop.md)。模型来源使用编号，添加时由本机选择文件。移除形象、安装更新、退出应用、打开预设目录和变更接入权限都需要本机确认。MCP 不会返回专用地址、控制 Token、原始模型路径或对话全文，也不代替用户回答提问。

## 按需检查 Anelf 技能关联

先查看 `pet_connection_state` 的 `effectiveSkill`、`connection.status` 和 `revision`。只有用户需要排查接入时再调 `pet_connection_check`。检查使用 HTTP API 会话的身份、权限和审批规则，最多等待 15 秒。它读取一次技能，按关联服务分组发现工具，最多调用一次桌宠能力查询。返回值不含技能正文、工具原始响应或频道凭据。无需每轮聊天重复检查。

| 状态                                                           | 下一步                                                                                          |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `ready`                                                        | 本机模型版本已匹配且当前会话已激活工具组。按 `tools` 中的实际工具名调用，确认动作完成要看回执。 |
| `inactive`                                                     | 已匹配本机。查看 `activation`，按需激活 `mcp:<server>`，对 `deactivated` 先确认用户意愿。       |
| `offline` / `unsupported` / `denied` / `unconfirmed`           | 检查频道连接、SDK 可用性与审批。不能据此判断技能缺失。                                          |
| `missing` / `archived` / `unbound`                             | 核对技能名、安装来源、归档状态或已有的 MCP 关联。绑定需提交保留原有关联的完整列表。             |
| `unconfigured` / `disabled` / `disconnected` / `tools_missing` | 核对服务配置、启用状态、连接和四个动作工具。                                                    |
| `ambiguous` / `wrong_instance` / `model_unavailable`           | 多个候选时先核对目标。版本不一致或模型未就绪时确认端口和当前外观，待加载完成后重新检查。        |
