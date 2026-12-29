import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { SoundSettings } from '../contracts/client';

export const volumeSchema = z.number().int().min(0).max(100);
const saved = z.object({ muted: z.boolean(), volume: volumeSchema.min(1) });

/** Keep the last audible level when muting. A damaged file must not unexpectedly enable sound. */
export class SoundPreferences {
  private current: SoundSettings = { muted: false, volume: 100 };
  constructor(private readonly file: string) {
    if (!existsSync(file)) return;
    try {
      this.current = saved.parse(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
      this.current.muted = true;
    }
  }
  snapshot() {
    return { ...this.current };
  }
  get volume() {
    return this.current.muted ? 0 : this.current.volume;
  }
  set(value: number) {
    volumeSchema.parse(value);
    if (value === this.volume) return;
    const next = { muted: value === 0, volume: value || this.current.volume };
    try {
      writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(this.file + '.tmp', this.file);
    } catch {
      throw new Error('无法保存桌宠音量，请检查数据目录的写入权限');
    }
    this.current = next;
  }
}
