import { z } from 'zod';
import { validChannelAddress } from './address';

export const connectionSchema = z.object({
  baseUrl: z
    .string()
    .trim()
    .refine(validChannelAddress, '请使用完整的 HTTP(S) 频道地址，去掉凭据、查询参数和片段')
    .transform((value) => new URL(value).href.replace(/\/$/, '')),
  token: z.string().max(4096).default(''),
  userId: z
    .string()
    .min(1)
    .max(128)
    .regex(/^[^#\s]+$/)
    .default('desktop_pet'),
  sessionId: z.string().min(1).max(128).default('companion'),
  shareContext: z.boolean().default(false),
  skillName: z
    .string()
    .trim()
    .max(64)
    .regex(/^$|^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/, '请输入有效的 Anelf 技能名称')
    .default(''),
});
export type ConnectionConfig = z.infer<typeof connectionSchema>;
