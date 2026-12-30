import { z } from 'zod';
import { validChannelAddress } from './address';
import { userPattern, skillPattern, validToken, tokenHint } from './fields';
import { containsMcpCredential } from '../../shared/mcp-configuration';

const conversationField = (value: string) => !containsMcpCredential(value);
const credentialHint = '请将专用地址填入 Agent 的 MCP 设置';

export const connectionSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .refine(validChannelAddress, '请使用完整的 HTTP(S) 频道地址，去掉凭据、查询参数和片段')
    .transform((value) => new URL(value).href.replace(/\/$/, '')),
  token: z
    .string()
    .max(4096)
    .refine(validToken, tokenHint)
    .refine(conversationField, credentialHint)
    .default(''),
  userId: z
    .string()
    .min(1)
    .max(128)
    .regex(userPattern)
    .refine(conversationField, credentialHint)
    .default('desktop_pet'),
  sessionId: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine(conversationField, credentialHint)
    .default('companion'),
  autoConnect: z.boolean().default(true),
  shareContext: z.boolean().default(false),
  skillName: z
    .string()
    .trim()
    .max(64)
    .regex(skillPattern, '请输入有效的 Anelf 技能名称')
    .refine(conversationField, credentialHint)
    .default(''),
});
export type ConnectionConfig = z.infer<typeof connectionSchema>;
