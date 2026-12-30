import { validChannelAddress } from './address';
import { containsMcpCredential } from '../../shared/mcp-configuration';

export const userPattern = /^[^#\s]+$/;
export const skillPattern = /^$|^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/;
export const validToken = (token: string) =>
  token.trim() === token &&
  [...token].every((char) => {
    const code = char.charCodeAt(0);
    return code >= 32 && code <= 126;
  });
export const tokenHint = '请检查频道 Token，去掉首尾空格、换行和非英文符号。';
export function canonicalAddress(input: string) {
  const address = input.trim();
  return validChannelAddress(address) ? new URL(address).href.replace(/\/$/, '') : undefined;
}

type Fields = Record<'baseUrl' | 'token' | 'userId' | 'sessionId' | 'skillName', string>;
export function fieldError(form: Fields): { field: keyof Fields; message: string } | undefined {
  for (const field of ['baseUrl', 'token', 'userId', 'sessionId', 'skillName'] as const) {
    if (containsMcpCredential(form[field]))
      return { field, message: '这里需要对话频道的配置。请将专用地址填入 Agent 的 MCP 设置。' };
  }
  if (!validChannelAddress(form.baseUrl.trim()))
    return {
      field: 'baseUrl',
      message: '请输入完整的频道地址，例如 http://127.0.0.1:8091。请去掉用户名、密码和查询参数。',
    };
  if (form.token.length > 4096)
    return { field: 'token', message: 'Token 太长，请检查是否误贴了整段配置。' };
  if (!validToken(form.token)) return { field: 'token', message: tokenHint };
  if (!userPattern.test(form.userId) || form.userId.length > 128)
    return { field: 'userId', message: '用户标识需要 1 到 128 个字符，不能包含空格或 #。' };
  if (!form.sessionId.trim() || form.sessionId.length > 128)
    return { field: 'sessionId', message: '请输入 1 到 128 个字符的会话标识。' };
  if (!skillPattern.test(form.skillName.trim()) || form.skillName.trim().length > 64)
    return {
      field: 'skillName',
      message: '技能名可用小写字母、数字和下划线，中间可加短横线。留空使用默认技能。',
    };
}
