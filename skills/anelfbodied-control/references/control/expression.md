# 文字与表情

## 显示文字：say

将短信息显示在角色旁的气泡中。适合报告任务进展、提醒和结束语。以下对象放入批次的 `commands`：

```json
{ "action": "say", "text": "文件已整理完成。", "emotion": "happy", "durationMs": 4000 }
```

`text` 长度 1–4000；`durationMs` 为整数，范围 300–60000，默认 6000 毫秒。长内容优先简短概述，不把日志或凭据塞进气泡。动作完成表示展示时长结束，不表示用户已阅读，也不负责执行文本中描述的任务。

## 表达情绪：emote

```json
{ "action": "emote", "name": "happy", "durationMs": 1500 }
```

这是通用情绪反馈，`name` 的可选值以能力响应中的 JSON Schema 为准。`durationMs` 范围 100–30000，默认 2000 毫秒。皮肤缺少专用帧时使用通用反馈；需要播放模型自身的动作或表情时，按[模型动作](model-actions.md)查询并使用 `perform`。

`say` 和 `ask` 可在同一步附带 `emotion`，取值与 `emote.name` 一致，随气泡结束恢复。单独提交 `emote` 再提交 `say` 会顺序播放。`thinking` 只表达状态，`say` 不做语音合成。需要模型自带的声音和同步字幕时，使用[模型动作](model-actions.md)的 `perform` 和 `caption`。

需要用户回答时使用[交互](interaction.md)中的 `ask`，而不是显示问句后自行推断答案。
