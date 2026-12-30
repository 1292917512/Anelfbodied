import { afterEach, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DesktopSettings } from '../src/application/desktop-settings';
import { SkinCatalog } from '../src/skins/catalog';
import { skinLoaders } from '../src/composition/skin-loaders';
import { BehaviorPreferences } from '../src/skins/behavior-settings';
import { behaviors } from '../src/composition/behaviors';
import { SoundPreferences } from '../src/host/sound';

const dirs: string[] = [];
afterEach(() => {
  for (const p of dirs.splice(0)) rmSync(p, { recursive: true, force: true });
});
function fixture(directory?: string) {
  const data = directory ?? mkdtempSync(join(tmpdir(), 'companion-settings-'));
  if (!directory) dirs.push(data);
  const skins = new SkinCatalog(
    resolve('src/renderer/public/skins'),
    data,
    (bytes) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }),
    skinLoaders,
  );
  const sound = new SoundPreferences(join(data, 'sound.json'));
  const changed = vi.fn();
  const settings = new DesktopSettings(
    { skins, sound, behaviors: new BehaviorPreferences(join(data, 'behaviors.json'), behaviors) },
    changed,
  );
  return { settings, changed, data };
}
it('shares one revision and only commits changed values across preferences', () => {
  const { settings, changed, data } = fixture();
  const revision = settings.revision;
  const input = { volume: 31, muted: true, scale: 1.75, bindings: { touch: '' } };
  settings.configure({ ...input, expectedRevision: revision });
  expect(settings.revision).not.toBe(revision);
  const committed = settings.revision;
  expect(changed).toHaveBeenCalledOnce();
  expect(settings.snapshot()).toMatchObject(input);
  expect(readdirSync(data).some((name) => name.endsWith('.tmp'))).toBe(false);
  expect(fixture(data).settings.snapshot()).toMatchObject(input);
  settings.configure(input);
  expect(settings.revision).toBe(committed);
  expect(changed).toHaveBeenCalledOnce();
  expect(() => settings.configure({ expectedRevision: revision, scale: 2 })).toThrow('设置已更新');
  expect(settings.revision).toBe(committed);
  settings.configure({ muted: false, bindings: { touch: null } });
  expect(settings.snapshot()).toMatchObject({ muted: false, volume: 31, overrides: {} });
  expect(settings.snapshot().overrides).not.toHaveProperty('touch');
  settings.configure({ volume: 0 });
  expect(settings.snapshot()).toMatchObject({ muted: true, volume: 31 });
});
it('rejects invalid multi-property patches before changing a single setting', () => {
  const { settings, changed } = fixture();
  const before = settings.snapshot();
  for (const invalid of [
    {},
    { volume: 0, muted: false },
    { expectedSkinId: 'other', scale: 2 },
    { skinId: 'missing', volume: 42 },
    { scale: 2, volume: 30, bindings: { touch: 'missing' } },
    { bindings: { wrong: null } },
    { volume: 10, unknown: 1 },
    { volume: 5, scale: 11 },
  ]) {
    expect(() => settings.configure(invalid)).toThrow();
    expect(settings.snapshot()).toEqual(before);
  }
  expect(changed).not.toHaveBeenCalled();
});
it('rolls back appearance and audio when the final store cannot be written', () => {
  const { settings, changed, data } = fixture();
  const before = settings.snapshot();
  mkdirSync(join(data, 'behaviors.json'));
  expect(() => settings.configure({ scale: 2, volume: 23, bindings: { idle: '' } })).toThrow(
    '无法保存',
  );
  expect(changed).not.toHaveBeenCalled();
  expect(settings.snapshot()).toEqual(before);
  expect(fixture(data).settings.snapshot()).toMatchObject({ scale: 1, volume: 100, muted: false });
});
