import type { Action, Receipt } from '../../protocol/schema';
export const labels: Record<Receipt['status'], string> = {
  accepted: '排队中',
  running: '执行中',
  completed: '已完成',
  cancelled: '已取消',
  failed: '失败',
  unknown: '未确认',
};
export const steps: Record<Action['action'], string> = {
  say: '说话',
  ask: '提问',
  move: '移动',
  emote: '表情',
  perform: '模型动作',
};
export const sources = { agent: 'Agent', preview: '动作预览', channel: '频道' };
const descriptions: Record<string, string> = {
  'Question timed out without an answer': '等待回答超时，没有收到用户输入。',
  'Question dismissed by user': '用户取消了提问，未提交回答。',
  'User moved the pet': '用户拖动了桌宠，已停止当前动作。',
  'Command expired in queue': '等待时间超过了这批动作的有效期。',
  'Command deadline exceeded': '执行时间超过了这批动作的有效期。',
  'Client restarted before execution was confirmed': '应用重启前没有确认结果。请先核对执行情况。',
  'Receipt could not be persisted': '回执保存失败，请先核对执行情况。',
  'Renderer process exited': '桌宠窗口意外退出，请先核对执行情况。',
};
export const explain = (value: string) =>
  Object.hasOwn(descriptions, value) ? descriptions[value] : value;
