import {
  constants,
  copyFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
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
  requiresToken: z.boolean().optional(),
  installation: z.uuid().optional(),
});
export class Settings {
  readonly installation: string = randomUUID();
  private recovery?: SettingsView['recovery'];
  private config: ConnectionConfig = {
    baseUrl: 'http://127.0.0.1:8091',
    token: '',
    userId: 'desktop_pet',
    sessionId: 'companion',
    autoConnect: true,
    skillName: '',
    shareContext: false,
  };
  constructor(
    private readonly file: string,
    private readonly codec: SecretCodec,
  ) {
    if (!existsSync(file)) return;
    let saved: z.infer<typeof settingsSchema>;
    try {
      saved = settingsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      this.recovery = 'invalid';
      return;
    }
    if (saved.installation) this.installation = saved.installation;
    this.config = { ...saved.connection, token: '' };
    if (saved.secret !== undefined) {
      try {
        const token = codec.decrypt(Buffer.from(saved.secret, 'base64'));
        this.config.token = connectionSchema.shape.token.parse(token);
      } catch {
        // A file copied from another OS account may still have a usable endpoint.
      }
      if (!this.config.token) this.recovery = 'locked';
    } else if (saved.requiresToken) {
      this.recovery = 'temporary';
    }
    if (this.recovery) this.config.shareContext = false;
  }
  get(): ConnectionConfig {
    return { ...this.config };
  }
  view(): SettingsView {
    const { token, ...rest } = this.config;
    return { ...rest, hasToken: Boolean(token), ...(this.recovery && { recovery: this.recovery }) };
  }
  save(input: unknown): void {
    const { clearToken, ...next } = connectionSchema
      .extend({ clearToken: z.boolean().default(false) })
      .parse(input);
    if (clearToken) next.token = '';
    else if (!next.token && next.baseUrl === this.config.baseUrl) {
      if (this.recovery === 'locked' || this.recovery === 'temporary')
        throw new Error('请重新输入频道 Token，或明确选择不使用 Token。');
      next.token = this.config.token;
    }
    const { token, ...connection } = next;
    const secret =
      token && this.codec.available() ? this.codec.encrypt(token).toString('base64') : undefined;
    writeFileSync(
      `${this.file}.tmp`,
      JSON.stringify({
        version: 1,
        connection,
        secret,
        requiresToken: token && !secret ? true : undefined,
        installation: this.installation,
      }),
      {
        mode: 0o600,
        flush: true,
      },
    );
    if (this.recovery === 'invalid' && existsSync(this.file)) {
      copyFileSync(this.file, `${this.file}.${randomUUID()}.bak`, constants.COPYFILE_EXCL);
    }
    renameSync(`${this.file}.tmp`, this.file);
    this.config = next;
    this.recovery = undefined;
  }
}
