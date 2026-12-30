# 桌面设置与操作

## 修改偏好

先用 `pet_desktop_state` 核对目标桌宠。将 `settings.revision` 作为 `expectedRevision`，只提交用户要改的字段。例如用户要放大到 150%、将音量设为 30%，用 `pet_configure_desktop` 提交下面两个字段并附上刚读到的修订号。

```json
{ "scale": 1.5, "volume": 30 }
```

- `scale` 以 1 表示原尺寸，范围看 `settings.scaleRange`。屏幕可用空间会限制实际显示尺寸。
- `volume` 为 0–100 的整数。0 表示静音，保留上次音量。正数默认恢复声音。只切静音用 `muted`。
- 从 `settings.skins` 选 `skinId`。切换后等 `model.status` 为 `ready`，重新发现[动作](model-actions.md)。`model.revision` 只用于模型动作。
- 先从 `settings.behaviors` 确定行为 ID，向 `bindings` 传局部映射。值是当前模型真实动作名，空字符串关闭行为，`null` 恢复默认。例如 `{"bindings":{"touch":null}}`。可附 `expectedSkinId` 防止改错形象。
- 核对返回的 `settings`。遇到冲突先重新读取，尊重用户刚完成的修改。频道配置和接入权限各自有独立的修订号。

## 窗口和模型

`pet_desktop_control` 通过 `action` 执行窗口操作。用 `show`、`hide`、`open_panel`、`close_panel` 控制可见性。打开面板可指定 `view` 为 `mcp`（MCP 接入）、`settings`（对话配置）、`history`、`receipts` 或 `appearance`。还有 `move_to_cursor`、`reset_position`、`reload_model`、`stop_preview`。仅取消自己的动作优先用 `pet_cancel`。`stop` 停止外部动作和预览，频道回复使用 [频道管理](connection.md) 中的停止操作。

用户要更改默认位置时，用 `pet_desktop_control` 传 `{"action":"set_position","position":{"x":0.75,"y":0.65}}`。横纵坐标在 0–1 内，从左到右、从上到下。可在 `position` 中指定 `displayId`，取自 `pet_desktop_state` 的 `pet.displays[].id`。省略时使用当前屏幕。等待拖动或移动动作完成后再设置。核对 `pet.savedPosition` 和实时的 `pet.position`。临时移动使用 `pet_execute` 的 `move`。

`pet_model_library` 使用 `list` 读取缓存，`browse` 按需扫描，`refresh` 刷新现有来源，`discover` 查找支持的本机模型库。按 `query`、`offset`、`limit` 筛选，跟随 `nextOffset` 翻页。

- `use` 传可用模型的 `id`。`remove` 传来源的 `id`，保留来源文件和已引用的形象。
- `import` 导入形象。`add-folder`、`add-file` 还需传 `provider`。这些操作由本机用户选取文件或目录。`remove-skin` 传已安装形象的 `id`，等待本机确认。

## 维护

`pet_update` 的 `action:"state"` 可读更新状态。仅在支持且用户要求时使用 `check`、`download`、`cancel`、`install`。安装会退出应用。`pet_desktop_control` 的 `open_location` 仅接受 `location` 为 `data`、`skins` 或 `skin-guide`。打开目录、退出应用和安装都需本机用户确认。

`pet_mcp_access({"action":"status"})` 检查专用地址与会话。只有接入管理任务才使用 `issue_local`、`revoke_local`、`enable_lan`、`disable_lan`。修改须本机确认，工具不返回地址密钥。撤销当前地址会使本次连接断开。
