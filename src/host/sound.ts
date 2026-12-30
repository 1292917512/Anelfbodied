import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { soundSchema, volumeSchema, type SoundSettings } from '../contracts/desktop';

/** Keep the last audible level when muting. A damaged file must not unexpectedly enable sound. */
export class SoundPreferences {
  private current: SoundSettings = { muted: false, volume: 100 };
  constructor(private readonly file: string) {
    if (!existsSync(file)) return;
    try {
      this.current = soundSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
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
    this.replace({ muted: value === 0, volume: value || this.current.volume });
  }
  replace(input: SoundSettings) {
    const next = soundSchema.parse(input);
    if (next.muted === this.current.muted && next.volume === this.current.volume) return;
    try {
      writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
      renameSync(this.file + '.tmp', this.file);
    } catch {
      throw new Error('无法保存桌宠音量，请检查数据目录的写入权限');
    }
    this.current = next;
  }
}
