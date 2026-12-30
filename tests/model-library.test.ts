import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ModelArchive } from '../src/components/live2d/library/archive';
import { live2dLibrary } from '../src/components/live2d/library/provider';
import { SkinCatalog } from '../src/skins/catalog';
import { ModelLibrary } from '../src/skins/library';
import { skinLoaders } from '../src/composition/skin-loaders';
import { waveDuration } from '../src/components/live2d/sound-info';

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
function wave() {
  const bytes = Buffer.alloc(44 + 16000);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(8000, 24);
  bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(16000, 40);
  return bytes;
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'embodied-library-'));
  const model = {
    Version: 3,
    FileReferences: {
      Moc: 'pet.bin3',
      Textures: ['texture.bin3'],
      Motions: {
        Idle: [{ File: 'rest.bin3' }],
        Greet: [{ Sound: 'voice.bin3', Text: '你好' }],
        Unsupported: [{ Command: 'open.exe' }],
      },
    },
  };
  const bytes = zipSync({
    'config.mlve': json({
      type: 'STM_1_0',
      id: 'library-test',
      encrypt: 'false',
      name: 'Test',
      list: [{ costume: [{ path: 'model.bin3' }] }],
    }),
    'model.bin3': json(model),
    'pet.bin3': Buffer.from('MOC3'),
    'texture.bin3': readFileSync('src/renderer/public/skins/anelf/idle.png'),
    'rest.bin3': json({ Meta: { Duration: 0.2 } }),
    'voice.bin3': wave(),
  });
  const file = join(root, 'test.wpk');
  writeFileSync(
    file,
    zipSync({
      'test/model.lpk': bytes,
      'test/config.json': json({ title: 'Library fixture', lpkFile: 'model.lpk' }),
    }),
  );
  const catalog = () =>
    new SkinCatalog(
      resolve('src/renderer/public/skins'),
      root,
      (buffer) => ({ width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }),
      skinLoaders,
      () => {},
      [live2dLibrary],
    );
  return { root, file, catalog };
}

describe('read-only model libraries', () => {
  it('links WPK without extracting assets, restores references and removes only the reference', async () => {
    const f = fixture(),
      original = readFileSync(f.file);
    const candidate = (await live2dLibrary.scan(f.file))[0]!;
    const catalog = f.catalog(),
      id = catalog.link(candidate.reference);
    expect(candidate.skinId).toBe(id);
    catalog.select({ skinId: id, scale: 1 });
    const skin = catalog.current().skin;
    expect(skin.linked).toBe(true);
    expect(skin.actions).toMatchObject([
      { name: 'motion/Idle/0', kind: 'motion' },
      { name: 'motion/Greet/0', kind: 'sound', durationMs: 1000 },
    ]);
    expect(skin.notices).toHaveLength(1);
    expect(readdirSync(join(f.root, 'skins', id))).toEqual(['source.json']);
    expect(catalog.link(candidate.reference)).toBe(id);
    expect(catalog.snapshot().skins).toHaveLength(2);
    const restored = f.catalog();
    expect(restored.current().skin.actions).toEqual(skin.actions);
    restored.remove(id);
    expect(restored.current().skin.id).toBe('anelf');
    expect(readFileSync(f.file)).toEqual(original);
  });
  it('recovers a moved reference without duplicating the skin and fails closed on missing resources', async () => {
    const f = fixture(),
      candidate = (await live2dLibrary.scan(f.file))[0]!,
      catalog = f.catalog();
    const id = catalog.link(candidate.reference);
    renameSync(f.file, join(f.root, 'moved.wpk'));
    const restored = f.catalog();
    expect(restored.snapshot().skins).toHaveLength(1);
    const moved = (await live2dLibrary.scan(join(f.root, 'moved.wpk')))[0]!;
    expect(restored.link(moved.reference)).toBe(id);
    expect(restored.snapshot().skins).toHaveLength(2);
    expect(() => restored.link(candidate.reference)).toThrow();
    expect(restored.snapshot().skins).toHaveLength(2);
  });
  it('deduplicates package entries across locations and records unavailable libraries', async () => {
    const f = fixture();
    const library = new ModelLibrary(join(f.root, 'library.json'), [live2dLibrary]);
    await library.add({ provider: 'live2d', path: f.file });
    writeFileSync(join(f.root, 'copy.wpk'), readFileSync(f.file));
    const state = await library.add({ provider: 'live2d', path: join(f.root, 'copy.wpk') });
    expect(state.models).toHaveLength(1);
    expect(state.roots).toHaveLength(2);
    rmSync(f.file);
    const refreshed = await library.refresh();
    expect(refreshed.issues).toHaveLength(1);
    expect(refreshed.models).toHaveLength(1);
    const restored = new ModelLibrary(join(f.root, 'library.json'), [live2dLibrary]);
    expect(restored.snapshot()).toMatchObject({ configured: true, roots: state.roots });
    await restored.remove(state.roots[0]);
    await restored.remove(state.roots[1]);
    expect(
      new ModelLibrary(join(f.root, 'library.json'), [live2dLibrary]).snapshot(),
    ).toMatchObject({ configured: true, roots: [] });
  });
  it('shares pending scans, reuses empty results and still honors a manual refresh', async () => {
    const f = fixture();
    const root = join(f.root, 'models');
    let discoveries = 0,
      scans = 0;
    const library = new ModelLibrary(join(f.root, 'library.json'), [
      {
        ...live2dLibrary,
        async discover() {
          discoveries++;
          return [root];
        },
        async scan() {
          scans++;
          return [];
        },
      },
    ]);
    const [one, two] = await Promise.all([library.browse(), library.browse()]);
    expect(one).toEqual(two);
    expect(scans).toBe(1);
    expect(discoveries).toBe(1);
    one.roots.length = 0;
    expect((await library.browse()).roots).toHaveLength(1);
    expect(scans).toBe(1);
    await library.refresh();
    expect(scans).toBe(2);
    expect(discoveries).toBe(1);
    await library.remove({ provider: 'live2d', path: root });
    expect((await library.browse()).roots).toEqual([]);
  });

  it('keeps roots and results consistent when panel and MCP changes wait behind the same scan', async () => {
    const f = fixture();
    const file = join(f.root, 'model-library.json');
    const root = (name: string) => ({ provider: 'live2d', path: join(f.root, name) });
    const old = root('old'),
      first = root('next'),
      second = root('second');
    const library = new ModelLibrary(file, [
      {
        ...live2dLibrary,
        async scan(path) {
          return [
            {
              id: path,
              name: path,
              format: 'test',
              reference: { provider: 'live2d', path, entry: '' },
            },
          ];
        },
        async discover() {
          return [second.path];
        },
      },
    ]);
    await library.add(old);
    const scan = library.refresh();
    const adding = library.add(first);
    const removing = library.remove(old);
    const [, added, removed] = await Promise.all([scan, adding, removing]);
    expect(added.roots).toEqual([old, first]);
    expect(removed.roots).toEqual([first]);
    expect(removed.models.map((model) => model.id)).toEqual([first.path]);
    expect(() => library.reference(old.path)).toThrow();
    const [, discovered] = await Promise.all([library.refresh(), library.refresh(true)]);
    expect(discovered.roots).toEqual([first, second]);
    expect(discovered.models.map((model) => model.id)).toEqual([first.path, second.path]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(discovered.roots);
    const abort = new AbortController();
    const current = library.refresh();
    const cancelled = library.remove(first, abort.signal);
    const subsequent = library.add(old);
    abort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    await current;
    expect((await subsequent).roots).toEqual([first, second, old]);
  });

  it('leaves damaged sources in place until the user chooses a new source', async () => {
    const f = fixture(),
      file = join(f.root, 'library.json');
    writeFileSync(file, '{invalid');
    const library = new ModelLibrary(file, [live2dLibrary]);
    expect((await library.browse()).issues).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).toBe('{invalid');
    expect((await library.add({ provider: 'live2d', path: f.file })).models).toHaveLength(1);
  });

  it('rejects traversal and case-colliding ZIP entries without writing them', () => {
    expect(
      () => new ModelArchive(Buffer.from(zipSync({ '../outside': Buffer.from('no') }))),
    ).toThrow();
    expect(
      () =>
        new ModelArchive(Buffer.from(zipSync({ one: Buffer.from('a'), ONE: Buffer.from('b') }))),
    ).toThrow('重复');
    expect(() => new ModelArchive(Buffer.from('not a zip'))).toThrow();
  });
  it('reads only selected bounded archive entries and validates WAV timing', () => {
    const archive = new ModelArchive(
      Buffer.from(zipSync({ a: Buffer.alloc(20), b: Buffer.from('ok') })),
    );
    expect(archive.read('b').toString()).toBe('ok');
    expect(() => archive.read('a', 10)).toThrow('大小');
    expect(() => archive.read('missing')).toThrow('缺少');
    expect(waveDuration(wave())).toBe(1000);
    expect(waveDuration(wave().subarray(0, 50))).toBeUndefined();
  });
});
