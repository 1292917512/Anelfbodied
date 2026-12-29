import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { connectionSchema, type ConnectionConfig } from './schema';
import type { SettingsView } from './contracts';

export interface SecretCodec {
  available(): boolean;
  encrypt(text: string): Buffer;
  decrypt(buffer: Buffer): string;
}
const settingsSchema = z.object({
  version: z.literal(1),
  connection: connectionSchema.omit({ token: true }),
  secret: z.string().optional(),
  installation: z.uuid().optional(),
});
export class Settings {
  readonly installation: string = randomUUID();
  private config: ConnectionConfig = {
    baseUrl: 'http://127.0.0.1:8091',
    token: '',
    userId: 'desktop_pet',
    sessionId: 'companion',
    skillName: '',
    shareContext: false,
  };
  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
  ) {
    if (!existsSync(file)) return;
    const saved = settingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (saved.installation) this.installation = saved.installation;
    this.config = {
      ...saved.connection,
      token: saved.secret ? codec.decrypt(Buffer.from(saved.secret, 'base64')) : '',
    };
  }
  get(): ConnectionConfig {
    return { ...this.config };
  }
  view(): SettingsView {
    const { token, ...rest } = this.config;
    return { ...rest, hasToken: Boolean(token) };
  }
  save(input: unknown): void {
    const { clearToken, ...next } = connectionSchema
      .extend({ clearToken: z.boolean().default(false) })
      .parse(input);
    if (clearToken) next.token = '';
    else if (!next.token && next.baseUrl === this.config.baseUrl) next.token = this.config.token;
    const { token, ...connection } = next;
    const secret =
      token && this.codec.available() ? this.codec.encrypt(token).toString('base64') : undefined;
    writeFileSync(
      `${this.file}.tmp`,
      JSON.stringify({ version: 1, connection, secret, installation: this.installation }),
      {
        mode: 0o600,
      },
    );
    renameSync(`${this.file}.tmp`, this.file);
    this.config = next;
  }
}
