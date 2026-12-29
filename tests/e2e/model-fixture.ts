import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { assetPath } from '../../src/model/schema';

export function meterSignal() {
  // A short, non-musical PCM test signal in a disposable copy. All Electron tests run muted.
  const rate = 16000,
    bytes = 2 * rate * 4;
  const wav = Buffer.alloc(bytes + 44);
  wav.write('RIFF');
  wav.writeUInt32LE(bytes + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(bytes, 40);
  for (let i = 0; i < bytes / 2; i++) wav.writeInt16LE(i % 19 === 0 ? 12000 : 0, 44 + 2 * i);
  return wav;
}

/** A plain, disposable WPK with duplicate source entries, no Steam install required. */
export async function voiceFixture(runtime: string) {
  const source = await mkdtemp(join(tmpdir(), 'pet-voice-wpk-'));
  const descriptor = (await readdir(runtime)).find((file) =>
    file.toLowerCase().endsWith('.model3.json'),
  );
  if (!descriptor) throw new Error('No Cubism descriptor in the configured runtime');
  const model = JSON.parse(await readFile(join(runtime, descriptor), 'utf8'));
  const refs = model.FileReferences;
  const title = '本地语音测试样本';
  const resources: Record<string, Uint8Array> = {};
  for (const resource of [refs.Moc, ...refs.Textures]) {
    const path = assetPath.parse(resource);
    resources[path] = await readFile(join(runtime, path));
  }
  const pack = zipSync(
    {
      ...resources,
      'config.mlve': Buffer.from(
        JSON.stringify({
          type: 'STM_1_0',
          id: 'local-voice-test',
          encrypt: false,
          name: title,
          list: [{ costume: [{ path: 'sample.bin3' }] }],
        }),
      ),
      'sample.bin3': Buffer.from(
        JSON.stringify({
          Version: 3,
          Groups: model.Groups,
          Layout: model.Layout,
          FileReferences: {
            Moc: refs.Moc,
            Textures: refs.Textures,
            Motions: { VoiceCheck: [{ Sound: 'meter.wav', Text: '语音测试' }] },
          },
        }),
      ),
      'meter.wav': meterSignal(),
    },
    { level: 0 },
  );
  const path = join(source, 'pet-voice.wpk');
  await writeFile(path, zipSync({ 'a/sample.lpk': pack, 'b/copy.lpk': pack }, { level: 0 }));
  return { path, title, voice: 'motion/VoiceCheck/0', actions: 1 };
}
