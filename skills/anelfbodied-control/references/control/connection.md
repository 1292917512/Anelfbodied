# AI 管理 Anelf 频道

通过桌宠 MCP 设置对话窗口连接的 Anelf HTTP/HTTPS 频道。控制桌宠无需先连频道。频道 API Token 与本机控制 Token 分别使用。

## 读取与修改

先调用 `pet_connection_state`。结果包含 `settings`、`effectiveSkill`、`revision`、`updating` 和 `connection`，凭据信息只返回 `hasToken`。以 `effectiveSkill` 确认实际选择的技能。

按用户要求检查接入时，调用 `pet_connection_check`。状态为 `ready` 时，使用返回的 `tools` 中的真实工具名。状态为 `inactive` 时按需唤醒 `mcp:<server>`，若 `activation` 为 `deactivated` 先确认用户意愿。遇到 `wrong_instance` 或 `ambiguous` 时先核对目标。其余情况按 `message` 提示处理。检查会计一次技能读取，普通对话不必调用。

调用 `pet_configure_connection` 局部更新配置。下例中的频道地址从桌宠所在电脑访问，使用用户指定的服务和 API 凭据。

```json
{
  "baseUrl": "https://agent.example.com",
  "token": "replace-with-channel-api-token",
  "userId": "desktop_pet",
  "sessionId": "companion",
  "skillName": "anelfbodied-control",
  "autoConnect": true,
  "connect": true
}
```

将刚读取的 `revision` 作为 `expectedRevision` 加入请求可以避免覆盖其他入口的编辑。冲突时读取最新配置并按任务意图重新判断，不通过去掉校验强行覆盖。用户明确要覆盖最新配置时，可以省略该参数。

| 字段               | 含义                                                                                           |
| ------------------ | ---------------------------------------------------------------------------------------------- |
| `baseUrl`          | HTTP API 频道基础 URL。允许 HTTP/HTTPS，不带 URL 用户密码、查询参数或片段。不是 WebUI 页面地址 |
| `token`            | 频道 API Token，最多 4096 字符                                                                 |
| `userId`           | 1–128 字符，不含空白或 `#`                                                                     |
| `sessionId`        | 1–128 字符，是 Anelf 会话标识，不是动作批次的 `session`                                        |
| `skillName`        | 指定已有技能。空字符串使用默认的 `anelfbodied-control`                                         |
| `shareContext`     | 仅在用户要求时开启。变更地址、用户或会话时未指定则关闭                                         |
| `autoConnect`      | 启动时是否连接，未指定时沿用原值。`connect:false` 时默认也关闭此项                             |
| `clearToken`       | `true` 明确清除已保存的频道凭据                                                                |
| `connect`          | 默认 `true`。`false` 保存后保持断开                                                            |
| `expectedRevision` | 本次编辑基于的修订标识，可省略                                                                 |

通常只需传改动的字段。空 Token 或省略 Token 仅在地址不变时保留已有凭据。更换地址但不提供 Token 会清除旧凭据，避免向新地址发送它。系统加密不可用时 Token 仅保留在内存。

同一时刻只允许一个配置或连接操作。`updating:true` 时等待当前操作结束，不能高频提交。频道 `busy:true` 时不允许修改配置。如任务确实需要中断当前会话，先停止再确认 `busy:false`。否则等待本轮结束。

## 连接、停止与取消

用 `pet_connection_control` 操作已保存的对话频道。

```json
{ "action": "connect" }
```

`retry_context` 仅重试已开启的在线上下文同步。`connect` 使用已保存配置，不修改下次启动偏好。`disconnect` 关闭本地频道流，也能打断尚未完成的连接。`stop` 请求 Anelf 停止当前会话并取消该频道的本机动作。`disconnect` 不证明远端 Agent 已停止，也不会取消其他入口的桌宠任务。本机 MCP/HTTP 批次使用 `pet_cancel`。

只有返回 `connection.status:"online"` 才确认连接完成。`connecting` 和 `syncing` 分别表示连接服务和同步历史，操作仍在等待。首次失败返回 `error`，检查 `detail`、地址、服务状态和凭据后再重试。`reconnecting` 仅用于恢复曾建立过的连接。保存配置成功不等于已连通。停止请求返回后仍可能收束中，读取 `busy` 确认结果，不把请求已送达写成停止已完成。

MCP SDK 取消或显式断开会中断连接尝试。已保存的设置不会回滚。先查询状态，再决定是否用已保存配置重新连接。配置变化会同步到界面。界面存在未保存草稿时会显示冲突提示。
