import { z } from 'zod';

// A LAN grant is scoped to one explicitly selected private IPv4 or carrier-grade VPN interface.
export const privateAddress = z.ipv4().refine((value) => {
  const [a, b = 0] = value.split('.').map(Number);
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}, '请使用内网或 VPN 的 IPv4 地址');

export const lanSettingsSchema = z
  .object({
    host: privateAddress,
    port: z.number().int().min(1024).max(65535),
    peer: privateAddress.optional(),
  })
  .strict();
export type LanSettings = z.infer<typeof lanSettingsSchema>;

export const accessChangeSchema = z
  .object({
    action: z.enum(['issue_local', 'revoke_local', 'enable_lan', 'disable_lan']),
    lan: lanSettingsSchema.optional(),
    expectedRevision: z.uuid().optional(),
  })
  .strict();
export type AccessChange = z.infer<typeof accessChangeSchema>;
export const accessRequestSchema = z
  .object({
    action: z.enum([
      'refresh',
      'copy_local',
      'copy_lan',
      'revoke_local',
      'enable_lan',
      'disable_lan',
    ]),
    lan: lanSettingsSchema.optional(),
    expectedRevision: z.uuid().optional(),
  })
  .strict();
export type AccessRequest = z.infer<typeof accessRequestSchema>;
export interface AccessState {
  revision: string;
  localIssued: boolean;
  localSessions: number;
  interfaces: string[];
  transport: 'http' | 'https' | 'incomplete';
  lan?: LanSettings & { active: boolean; secure: boolean; issue?: string; sessions: number };
  notice?: string;
}
