import { z } from 'zod';
import { connectionSchema, type ConnectionConfig } from './schema';
import type { ConnectionState } from '../../contracts/channel';

export interface SettingsView extends Omit<ConnectionConfig, 'token'> {
  hasToken: boolean;
  recovery?: 'invalid' | 'locked' | 'temporary';
}
export const configureConnectionSchema = z
  .object({
    baseUrl: connectionSchema.shape.baseUrl.optional(),
    token: connectionSchema.shape.token.removeDefault().optional(),
    userId: connectionSchema.shape.userId.removeDefault().optional(),
    sessionId: connectionSchema.shape.sessionId.removeDefault().optional(),
    skillName: connectionSchema.shape.skillName.removeDefault().optional(),
    autoConnect: connectionSchema.shape.autoConnect.removeDefault().optional(),
    shareContext: connectionSchema.shape.shareContext.removeDefault().optional(),
    clearToken: z.boolean().optional(),
    connect: z.boolean().default(true),
    expectedRevision: z.string().optional(),
  })
  .strict();
export type ConfigureConnection = z.input<typeof configureConnectionSchema>;
export const connectionActionSchema = z.enum(['connect', 'disconnect', 'stop', 'retry_context']);
export type ConnectionAction = z.infer<typeof connectionActionSchema>;
export interface AccessReport {
  skillName: string;
  status:
    | 'offline'
    | 'unsupported'
    | 'denied'
    | 'unconfirmed'
    | 'missing'
    | 'archived'
    | 'unbound'
    | 'unconfigured'
    | 'disabled'
    | 'disconnected'
    | 'ambiguous'
    | 'tools_missing'
    | 'wrong_instance'
    | 'model_unavailable'
    | 'inactive'
    | 'ready';
  message: string;
  server?: string;
  activation?: 'active' | 'sleeping' | 'deactivated' | 'unavailable' | 'on_demand';
  tools?: Record<'pet_capabilities' | 'pet_execute' | 'pet_state' | 'pet_cancel', string>;
}
export interface ConnectionOverview {
  settings: SettingsView;
  effectiveSkill: string;
  revision: string;
  updating: boolean;
  connection: Pick<ConnectionState, 'status' | 'detail' | 'busy' | 'context'>;
}
export interface ConnectionControl {
  snapshot(): ConnectionOverview;
  check(signal?: AbortSignal): Promise<AccessReport>;
  configure(input: ConfigureConnection, signal?: AbortSignal): Promise<ConnectionOverview>;
  control(action: ConnectionAction, signal?: AbortSignal): Promise<ConnectionOverview>;
}
