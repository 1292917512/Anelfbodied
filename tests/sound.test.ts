import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach } from 'vitest';
import { SoundPreferences } from '../src/host/sound';

const roots: string[] = [];
const path = () => {
  const root = mkdtempSync(join(tmpdir(), 'embodied-volume-'));
  roots.push(root);
  return join(root, 'sound.json');
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('remembers a previous nonzero level independently of mute across restarts', () => {
  const file = path();
  const sound = new SoundPreferences(file);
  expect(sound.volume).toBe(100);
  expect(existsSync(file)).toBe(false);
  sound.set(35);
  sound.set(0);
  const restored = new SoundPreferences(file);
  expect(restored.snapshot()).toEqual({ muted: true, volume: 35 });
  expect(restored.volume).toBe(0);
  restored.set(restored.snapshot().volume);
  expect(new SoundPreferences(file).volume).toBe(35);
});

it('fails quietly on invalid persisted volume and never commits invalid levels', () => {
  const file = path();
  writeFileSync(file, '{"volume":500,"muted":false}');
  const sound = new SoundPreferences(file);
  expect(sound.volume).toBe(0);
  for (const value of [-1, 0.2, 101, NaN]) expect(() => sound.set(value)).toThrow();
  expect(sound.volume).toBe(0);
  sound.set(28);
  expect(new SoundPreferences(file).volume).toBe(28);
});
