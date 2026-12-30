import { z } from 'zod';

import { lanPort, privateIpv4 } from '../shared/mcp-network';

export const privateAddress = z.ipv4().refine(privateIpv4, '请使用内网或 VPN 的 IPv4 地址');

export const lanSettingsSchema = z
  .object({
    host: privateAddress,
    port: z.number().int().min(lanPort.min).max(lanPort.max),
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
      'retry_save',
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
  unsaved: boolean;
}
