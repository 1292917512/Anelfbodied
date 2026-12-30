# 控制协议

协议版本：`desktop-pet/1`。字段规范以 `src/protocol/schema.ts` 为唯一声明源，HTTP 控制端与 MCP 使用同一份校验。Anelf 频道只传话语，不从回复解析控制命令；Agent 通过关联 MCP 执行动作。

## 动作

| 动作      | 参数                                                                | 默认时长 |
| --------- | ------------------------------------------------------------------- | -------- |
| `say`     | `text`：1–4000 字；`durationMs`：300–60000                          | 6000 ms  |
| `emote`   | `name`：neutral、happy、thinking、sleepy、surprised；时长 100–30000 | 2000 ms  |
| `move`    | `x/y`：当前工作区可用范围中的 0–1 坐标；时长 100–10000              | 1000 ms  |
| `ask`     | `question`：最多 1000 字；`options`：最多 5 项；时长 1000–120000    | 60000 ms |
| `perform` | `name` 与当前 `revision`，可选 `caption` 1–4000 字，时长 100–120000 | 2000 ms  |

`say` 和 `ask` 可在同一步附带 `emotion`，取值同 `emote.name`。表情随对话结束。`perform` 的字幕随模型动作结束或取消。

`ask` 完成时 `results` 含用户的真实 `answer`。超时为失败，不生成虚构回答。动作不支持执行代码、任意系统输入或文件操作。

HTTP 必须提供 `protocol`、`id`、`session`、`expiresAt` 和 `commands`。MCP 的 `pet_execute` 也可只传 `id` 和 `commands`。此时客户端按当前协议补齐字段，默认 `session=id`，首次受理后五分钟截止。在回执保留期内原样重试会使用首次截止时间。若需跨协议重试，首次提交时就使用完整批次。ID 允许字母、数字、点、下划线、冒号、连字符，最长 100。有效期在接收后的五分钟以内，每批最多 16 步，全局最多 32 个待执行批次，顺序执行。

## 端点

| 方法                | 路径               | 返回                                          |
| ------------------- | ------------------ | --------------------------------------------- |
| GET                 | `/v1/capabilities` | 能力和动作 JSON Schema                        |
| POST                | `/v1/commands`     | 202 与当前回执；受理不代表完成                |
| GET                 | `/v1/receipts/:id` | 指定回执                                      |
| GET                 | `/v1/receipts`     | 最近最多 100 条，可按任务筛选和精简           |
| POST                | `/v1/cancel`       | `{id}` 或 `{session}`；等待实际停止后返回回执 |
| POST / GET / DELETE | `/mcp`             | MCP 会话与工具协议                            |

本机手动入口、本机专用地址和局域网专用地址分别维护 MCP 会话。每个入口最多保留 16 个会话，每会话最多 32 个并发请求。空闲 15 分钟后释放，容量不足时优先回收最久未活动的空闲会话。桌面与频道的配置工具详见 [MCP 接入与管理](mcp-connection.md)。正常退出的调用方应终止 MCP 会话。HTTP 和 MCP 使用相同命令身份。频道回复的本地气泡展示单独隔离，不属于外部控制命令。

## 回执与取消

知道批次号时，直接用 `pet_state({"id":"q-7b42a"})` 或 `GET /v1/receipts/q-7b42a` 读取完整回执。只需要巡查进度时，MCP 可用 `pet_state({"session":"work","limit":5,"compact":true})`，HTTP 可用 `GET /v1/receipts?session=work&limit=5&compact=true`。

这三个列表参数独立可选，与单条查询的 `id` 和 `waitMs` 分开使用。先在保留的记录中精确匹配 `session`，再按受理时间从新到旧取 `limit` 条（1–100，默认 100）。`compact=true` 保留批次、进度、更新时间和每步 `outcome`，省略回答与详情。不带参数时仍返回最近的完整回执。

回执包含 `status`、`completed`、`total`、逐步 `results` 和更新时间。状态为 `accepted`、`running`、`completed`、`cancelled`、`failed`、`unknown`。

- 受理先落盘，随后才能执行。每一步的结果在下一步开始前保存，最后一步与终态一起保存。相同来源、相同 ID 和相同规范化内容返回已有结果。同 ID 不同内容返回 409。
- 取消保留已完成步骤，排队任务立即取消，运行任务等待渲染器确认。只传 `session` 时，取消整个会话并阻止该会话五分钟内的迟到指令。同时传入 `id` 和 `session` 时只取消两者都匹配的批次，后续批次仍可使用该会话。
- 排队任务到期即释放位置。MCP 的 `pet_execute` 默认等到终态。若传入顶层 `waitMs`（整数 0–30000），则最多等待指定毫秒数，0 表示立即返回当前回执。对 `accepted` 或 `running` 用 `pet_state` 传原 `id` 继续查询，可选同范围的 `waitMs`。取消状态查询不会中止执行。此等待参数不进入批次身份或 HTTP 请求体。
- 渲染器一秒内未确认取消时，主进程重置它并返回 `unknown`。崩溃、重启或持久化失败不会伪装成成功，也不会自动重播。
- 用户拖动会接管当前本机动作。普通触碰反馈与 AI 动作独立。
- 回执不是“用户已经阅读”的证明；它记录客户端执行与确认的事实。

回执文件上限 2000 条 / 8 MB，完成记录在命令到期 24 小时后回收。达到容量时拒绝新任务，继续保留有效的去重记录。重启时，中断的批次会标为 `unknown` 并保留已记录的步骤。文件已满、无法附加重启说明时，仍使用最后一次写入的时间。去重保障有明确时间窗口，不能用新 ID 盲目重试 `unknown` 的操作。

Anelf SSE 重连只补显示历史。完整终止帧缺失时客户端保留不确定状态，点击停止与服务端同步。动作回执通过 MCP 工具结果返回或 HTTP 查询，不另外发送聊天事件。`skills` 字段由 Anelf 转译为内部标签，客户端不在 `message` 中注入操作指令。

## 动态模型动作

pet_capabilities 与 GET /v1/capabilities 同时返回通用行为 schemas 和当前 model：skinId、name、type、revision、status、actions、bindings、behaviors。behaviors 是注册预设的 ID、名称与说明，bindings 是当前皮肤应用用户覆盖后的有效映射；空字符串表示该行为不播放专属反馈。模型动作通过同一个批次接口执行：

```json
{
  "action": "perform",
  "name": "查询到的动作名",
  "revision": "查询到的激活版本",
  "durationMs": 2000
}
```

名称由当前皮肤注册，没有固定枚举。只在 ready 时接受执行，状态和版本在入队及开始每一步前分别检查。模型切换不重放旧动作；相同 ID 的原批次重试返回已有回执。详细约束见 [模型动作 Skill](../skills/anelfbodied-control/references/control/model-actions.md)。

只修改行为映射不改变模型 revision，不中断 perform。按行为选择动作前查询最新 bindings；只能将非空且存在于 actions 的名称用于 perform。通用控制接口不依赖 Anelf；频道管理工具由业务模块作为 MCP 扩展注册。
