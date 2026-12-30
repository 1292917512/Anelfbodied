import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { mkdtemp, readFile, writeFile, copyFile, readdir, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PROTOCOL } from '../../src/protocol/schema';
import type { AccessReport, ConnectionOverview } from '../../src/integrations/anelf/contracts';
import type { ModelCapabilities } from '../../src/protocol/model';
import type { HitRegion, PointerUpdate } from '../../src/shared/hit-region';
import { regionBounds } from '../../src/shared/hit-region';
import { meterSignal, voiceFixture } from './model-fixture';
import { loopbackAdapter } from './mcp-network-fixture';

const require = createRequire(import.meta.url);
let app: ElectronApplication, panel: Page, pet: Page;
let connection: { url: string; token: string };
let data: string;
const errors: string[] = [];

interface PointerProbe {
  x: number;
  y: number;
  ignored?: boolean;
  captured?: boolean;
  regions: HitRegion[];
}
async function probePointer() {
  await app.evaluate(({ BrowserWindow, screen, ipcMain }) => {
    const window = BrowserWindow.getAllWindows().find((item) =>
      item.webContents.getURL().includes('view=pet'),
    )!;
    const state = globalThis as unknown as {
      observedRegions: HitRegion[];
      regionUpdates: number;
      maskBytes: number;
      transforms: number;
    };
    const contents = window.webContents;
    const probe: PointerProbe = {
      x: 0,
      y: 0,
      get regions() {
        return state.observedRegions;
      },
    };
    (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe = probe;
    screen.getCursorScreenPoint = () => ({
      x: probe.x + window.getBounds().x,
      y: probe.y + window.getBounds().y,
    });
    const original = window.setIgnoreMouseEvents.bind(window);
    window.setIgnoreMouseEvents = (ignored, options) => {
      probe.ignored = ignored;
      original(ignored, options);
    };
    // A visibility cycle publishes a full mask. Wait for the hide acknowledgement
    // so in-flight transform-only messages cannot use a mask from before this probe.
    let waitingForHide = true;
    state.observedRegions = [];
    state.regionUpdates = 0;
    state.maskBytes = 0;
    state.transforms = 0;
    ipcMain.on('pet:regions', (event, regions: PointerUpdate[]) => {
      if (event.sender !== contents) return;
      if (waitingForHide) {
        if (regions.length) return;
        waitingForHide = false;
        window.showInactive();
      }
      state.observedRegions = regions.map((region, i): HitRegion => {
        if (region.kind === 'model') state.maskBytes += region.mask.bits.byteLength;
        if (region.kind !== 'transform') return region;
        const previous = state.observedRegions[i];
        if (previous?.kind !== 'model') throw new Error('Transform without a model mask');
        state.transforms++;
        return { ...region, kind: 'model', mask: previous.mask };
      });
      state.regionUpdates++;
    });
    window.hide();
    ipcMain.on('pet:capture', (event, captured: boolean) => {
      if (event.sender === contents) probe.captured = captured;
    });
  });
  await expect
    .poll(() =>
      app.evaluate(() =>
        (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe.regions.some(
          (item) => item.kind === 'model',
        ),
      ),
    )
    .toBe(true);
}
async function expectPointerAt(x: number, y: number, ignored: boolean) {
  await app.evaluate(
    (_electron, point) => {
      Object.assign((globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe, point);
    },
    { x, y },
  );
  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe.ignored,
      ),
    )
    .toBe(ignored);
}
async function expectCaptured(captured: boolean) {
  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe.captured,
      ),
    )
    .toBe(captured);
}

async function visiblePetBounds() {
  const region = await app.evaluate(() =>
    (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe.regions.find(
      (item) => item.kind === 'model',
    ),
  );
  return region && regionBounds(region);
}

async function modelHitPoint() {
  return app.evaluate(() => {
    const region = (
      globalThis as unknown as { pointerProbe: PointerProbe }
    ).pointerProbe.regions.find((item) => item.kind === 'model');
    if (region?.kind !== 'model') throw new Error('Missing model mask');
    const { mask, origin, horizontal, vertical } = region;
    let hit: { x: number; y: number; distance: number } | undefined;
    for (let y = 1; y < mask.height - 1; y++)
      for (let x = 1; x < mask.width - 1; x++) {
        const index = y * mask.width + x;
        if (!(mask.bits[index >> 3]! & (1 << (index & 7)))) continue;
        const distance = Math.hypot(x - mask.width / 2, y - mask.height / 2);
        if (!hit || distance < hit.distance) hit = { x, y, distance };
      }
    if (!hit) throw new Error('Empty model mask');
    const u = (hit.x + 0.5) / mask.width,
      v = (hit.y + 0.5) / mask.height;
    return {
      x: origin.x + horizontal.x * u + vertical.x * v,
      y: origin.y + horizontal.y * u + vertical.y * v,
    };
  });
}

async function steadyModel() {
  await pet.emulateMedia({ reducedMotion: 'reduce' });
  await pet.addStyleTag({
    content:
      '.skin-look, .skin-grip, .skin-frame { transform: none !important; rotate: none !important; scale: none !important; animation: none !important; }',
  });
}

test('transparent model pixels pass through without clicks, chat or drag takeover', async () => {
  await probePointer();
  const body = pet.locator('.pet-body');
  const box = (await body.boundingBox())!;
  const start = await pet.locator('.pet-anchor').getAttribute('style');
  await expectPointerAt(box.x + box.width / 2, box.y + box.height / 2, false);
  await expectPointerAt(box.x + 2, box.y + 2, true);
  await body.click({ position: { x: 2, y: 2 }, force: true });
  await pet.waitForTimeout(350);
  await expect(pet.locator('.pet-wheel')).not.toBeVisible();
  await body.dblclick({ position: { x: 2, y: 2 }, force: true });
  await expect(pet.getByRole('textbox', { name: '发送消息' })).not.toBeVisible();
  await body.click({ button: 'right', position: { x: 2, y: 2 }, force: true });
  await expect(pet.locator('.pet-wheel')).not.toBeVisible();
  await pet.mouse.move(box.x + 2, box.y + 2);
  await pet.mouse.down();
  await pet.mouse.move(box.x - 80, box.y - 80, { steps: 8 });
  await pet.mouse.up();
  await expect(body).not.toHaveClass(/pressed/);
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('style', start!);
  await expect(pet.locator('.pet-anchor')).not.toHaveAttribute('data-behavior', 'touch');
  await body.click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  const wheel = (await pet.locator('.pet-wheel').boundingBox())!;
  await expectPointerAt(wheel.x + wheel.width / 2, wheel.y + wheel.height / 2, false);
  await pet.getByRole('button', { name: '收起轮盘' }).click();
});

test('PNG hit masks follow sprite frames and exclude aspect-ratio padding', async () => {
  const source = await mkdtemp(join(tmpdir(), 'embodied-alpha-'));
  const image = await pet.evaluate(() => {
    const read = CanvasRenderingContext2D.prototype.getImageData;
    let reads = 0;
    CanvasRenderingContext2D.prototype.getImageData = function (...args) {
      if (this.canvas.width === 256 && this.canvas.height === 256)
        Reflect.set(window, 'opacityReads', ++reads);
      return read.apply(this, args);
    };
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 100;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#4466cc';
    context.fillRect(8, 20, 24, 60);
    context.fillRect(128, 20, 24, 60);
    return canvas.toDataURL().split(',')[1]!;
  });
  await writeFile(join(source, 'sprite.png'), Buffer.from(image, 'base64'));
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      version: 2,
      id: 'alpha-frames',
      name: '透明帧测试',
      type: 'png',
      model: { animations: { idle: { file: 'sprite.png', columns: 2, frames: 2, fps: 2 } } },
      bindings: { idle: 'idle' },
    }),
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect(pet.locator('.model-view')).toHaveAttribute('data-model-status', 'ready');
  await probePointer();
  const samples = () =>
    app.evaluate(() => {
      const region = (
        globalThis as unknown as { pointerProbe: PointerProbe }
      ).pointerProbe.regions.find((item) => item.kind === 'model');
      if (region?.kind !== 'model') return [];
      const { mask } = region;
      return [0.03, 0.3, 0.7, 0.97].map((x) => {
        const index = Math.floor(mask.height / 2) * mask.width + Math.floor(mask.width * x);
        return !!(mask.bits[index >> 3]! & (1 << (index & 7)));
      });
    });
  await expect.poll(samples, { intervals: [60] }).toEqual([false, true, false, false]);
  await expect.poll(samples, { intervals: [60] }).toEqual([false, false, true, false]);
  await expect.poll(samples, { intervals: [60] }).toEqual([false, true, false, false]);
  await panel.getByRole('button', { name: '设为 500%' }).click();
  await expect.poll(samples, { intervals: [60] }).toEqual([false, false, true, false]);
  expect(await pet.evaluate(() => Reflect.get(window, 'opacityReads'))).toBe(2);
  expect((await (await request('/v1/capabilities')).json()).model.status).toBe('ready');
});

test('invalid Live2D keeps failure and retry visible without announcing readiness', async () => {
  const source = await mkdtemp(join(tmpdir(), 'embodied-invalid-model-'));
  await copyFile('src/renderer/public/skins/anelf/idle.png', join(source, 'pet.png'));
  await writeFile(join(source, 'pet.moc3'), 'invalid-model');
  await writeFile(
    join(source, 'pet.model3.json'),
    JSON.stringify({ Version: 3, FileReferences: { Moc: 'pet.moc3', Textures: ['pet.png'] } }),
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect(panel.getByRole('button', { name: '重新加载' })).toBeVisible();
  const before = (await (await request('/v1/capabilities')).json()).model;
  expect(before.status).toBe('error');
  await panel.getByRole('button', { name: '重新加载' }).click();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model)
    .toMatchObject({ status: 'error' });
  const after = (await (await request('/v1/capabilities')).json()).model;
  expect(after.revision).not.toBe(before.revision);
  await panel.getByText('查看原因', { exact: true }).click();
  await panel.screenshot({ path: 'test-results/model-load-error.png' });
  await panel.getByRole('button', { name: 'Anelf · 银蓝猫耳 内置' }).click();
  await expect(pet.getByAltText('Anelf · 银蓝猫耳')).toBeVisible();
});

test('padded PNG characters reach visible edges and skin changes discard old bounds', async () => {
  await steadyModel();
  const install = async (id: string, padded: boolean) => {
    const source = await mkdtemp(join(tmpdir(), 'embodied-visible-edge-'));
    const image = await pet.evaluate((padding) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#4466cc';
      if (padding) context.fillRect(96, 16, 64, 224);
      else context.fillRect(0, 0, 256, 256);
      return canvas.toDataURL().split(',')[1]!;
    }, padded);
    await writeFile(join(source, 'pet.png'), Buffer.from(image, 'base64'));
    await writeFile(
      join(source, 'manifest.json'),
      JSON.stringify({
        version: 2,
        id,
        name: id,
        type: 'png',
        model: { animations: { idle: { file: 'pet.png', frames: 1, columns: 1, fps: 1 } } },
        bindings: { idle: 'idle' },
      }),
    );
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, source);
    await panel.evaluate(() => window.embodied.importSkin());
    await expect(pet.locator('.model-view')).toHaveAttribute('data-model-status', 'ready');
    await expect(pet.getByAltText(id)).toBeVisible();
  };
  await install('narrow-edge', true);
  await panel.evaluate(() => window.embodied.setAppearance({ skinId: 'narrow-edge', scale: 3 }));
  await probePointer();
  const viewport = await pet.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const original = await pet.locator('.pet-anchor').boundingBox();
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  await pet.locator('.pet-wheel').evaluate(async (element) => {
    await Promise.all(element.getAnimations().map((animation) => animation.finished));
  });
  const silhouette = (await visiblePetBounds())!;
  const wheel = (await pet.locator('.pet-wheel').boundingBox())!;
  const gap = Math.max(
    wheel.x - silhouette.x - silhouette.width,
    silhouette.x - wheel.x - wheel.width,
  );
  expect(gap).toBeGreaterThanOrEqual(10);
  expect(gap).toBeLessThanOrEqual(14);
  expect(await pet.locator('.pet-anchor').boundingBox()).toEqual(original);
  const updates = () =>
    app.evaluate(() => (globalThis as unknown as { regionUpdates: number }).regionUpdates);
  const before = await updates();
  await pet.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));
  expect((await updates()) - before).toBeLessThanOrEqual(1);
  await pet.screenshot({ path: 'test-results/narrow-model-wheel.png' });
  await pet.getByRole('menuitem', { name: '和桌宠聊天' }).click();
  await expect(pet.getByRole('textbox', { name: '发送消息' })).toBeVisible();
  await pet.getByRole('button', { name: '连接你的 AI ↗' }).click();
  await expect(panel.getByLabel('频道地址')).toBeVisible();
  const panelGap = await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    const bounds = windows
      .find((window) => !window.webContents.getURL().includes('view=pet'))!
      .getBounds();
    const area = windows
      .find((window) => window.webContents.getURL().includes('view=pet'))!
      .getBounds();
    return { x: bounds.x - area.x, width: bounds.width };
  });
  const windowGap = Math.max(
    panelGap.x - silhouette.x - silhouette.width,
    silhouette.x - panelGap.x - panelGap.width,
  );
  expect(windowGap).toBeGreaterThanOrEqual(16);
  expect(windowGap).toBeLessThanOrEqual(20);
  await panel.getByRole('button', { name: '收起浮层' }).click();
  await pet.keyboard.press('Escape');
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    const id = `visible-${x}-${y}`;
    await request(
      '/v1/commands',
      command(id, [
        { action: 'move', x, y, durationMs: 100 },
        { action: 'say', text: id, durationMs: 30000 },
      ]),
    );
    await expect(pet.getByText(id, { exact: true })).toBeVisible();
    await expect
      .poll(async () => {
        const r = await visiblePetBounds();
        return (
          !!r &&
          Math.abs(x ? r.x + r.width - viewport.width : r.x) < 1 &&
          Math.abs(y ? r.y + r.height - viewport.height : r.y) < 1
        );
      })
      .toBe(true);
    expect(
      await pet.locator('.pet-body').evaluate(
        (element, target) => {
          const r = element.getBoundingClientRect();
          return target.x ? r.right > innerWidth + 100 : r.left < -100;
        },
        { x, y },
      ),
    ).toBe(true);
    expect(
      await pet.locator('.pet-bubble').evaluate((element) => {
        const r = element.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      }),
    ).toBe(true);
    await request('/v1/cancel', { id });
  }
  await install('wide-edge', false);
  await expect
    .poll(async () => {
      const r = await visiblePetBounds();
      return (
        !!r &&
        r.x >= -1 &&
        r.y >= -1 &&
        r.x + r.width <= viewport.width + 1 &&
        r.y + r.height <= viewport.height + 1
      );
    })
    .toBe(true);
});

test('Live2D meters only authored model sound and releases the analyser on cancel', async () => {
  const original = process.env.EMBODIED_LIVE2D_FIXTURE;
  test.skip(!original, 'Requires a local model with LipSync support');
  test.setTimeout(60000);
  const source = await mkdtemp(join(tmpdir(), 'voice-sample-'));
  const file = (await readdir(original!)).find((name) => name.endsWith('.model3.json'));
  test.skip(!file, 'No model descriptor');
  const model = JSON.parse(await readFile(join(original!, file!), 'utf8'));
  test.skip(
    !model.Groups?.some(
      (group: { Name: string; Ids?: string[] }) => group.Name === 'LipSync' && group.Ids?.length,
    ),
    'No LipSync parameter',
  );
  await cp(original!, source, { recursive: true });
  await writeFile(join(source, 'meter-test.wav'), meterSignal());
  model.FileReferences.Motions = { Meter: [{ Sound: 'meter-test.wav', Text: '测试音频' }] };
  await writeFile(join(source, file!), JSON.stringify(model));
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.keyboard.press('Control+4');
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model, { timeout: 20000 })
    .toMatchObject({ type: 'live2d', status: 'ready' });
  const descriptor = (await (await request('/v1/capabilities')).json()).model as ModelCapabilities;
  const voice = descriptor.actions.find((action) => action.kind === 'sound')!;
  expect(voice.hasAudio).toBe(true);
  const volume = panel.getByRole('slider', { name: '桌宠音量' });
  await volume.press('Home');
  await expect(volume).toHaveValue('0');
  for (let i = 1; i <= 4; i++) {
    await volume.press('PageUp');
    await expect(volume).toHaveValue(String(i * 10));
  }
  await volume.scrollIntoViewIfNeeded();
  const region = (await volume.boundingBox())!;
  await panel.mouse.move(region.x + region.width * 0.85, region.y + region.height / 2);
  await panel.mouse.down();
  await expect.poll(async () => Number(await volume.inputValue())).toBeGreaterThan(70);
  await panel.keyboard.press('Escape');
  await panel.mouse.up();
  await expect(volume).toHaveValue('40');
  await panel.getByRole('button', { name: '桌宠静音' }).click();
  await expect(volume).toHaveValue('0');
  expect(JSON.parse(await readFile(join(data, 'sound.json'), 'utf8'))).toEqual({
    volume: 40,
    muted: true,
  });
  await pet.evaluate(() => {
    const state = { reads: 0, peak: 0, disconnected: 0 };
    Reflect.set(window, 'meterStats', state);
    const gain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function () {
      const result = gain.call(this);
      Reflect.set(window, 'modelGain', result.gain);
      return result;
    };
    const read = AnalyserNode.prototype.getFloatTimeDomainData;
    AnalyserNode.prototype.getFloatTimeDomainData = function (buffer) {
      read.call(this, buffer);
      state.reads++;
      for (const value of buffer) state.peak = Math.max(state.peak, Math.abs(value));
    };
    const detach = AnalyserNode.prototype.disconnect;
    AnalyserNode.prototype.disconnect = function () {
      state.disconnected++;
      Reflect.apply(detach, this, []);
    };
  });
  const stats = () =>
    pet.evaluate(
      () =>
        Reflect.get(window, 'meterStats') as { reads: number; peak: number; disconnected: number },
    );
  await request(
    '/v1/commands',
    command('meter', [
      { action: 'perform', revision: descriptor.revision, name: voice.name, durationMs: 10000 },
    ]),
  );
  await expect.poll(async () => (await stats()).reads).toBeGreaterThan(2);
  await expect.poll(async () => (await stats()).peak).toBeGreaterThan(0.05);
  const gain = () => pet.evaluate(() => (Reflect.get(window, 'modelGain') as AudioParam).value);
  expect(await gain()).toBe(0);
  await panel.getByRole('button', { name: '恢复桌宠声音' }).click();
  await expect(volume).toHaveValue('40');
  await expect.poll(gain).toBeCloseTo(0.4, 2);
  expect((await stats()).disconnected).toBe(0);
  expect((await (await request('/v1/capabilities')).json()).model.revision).toBe(
    descriptor.revision,
  );
  await request('/v1/cancel', { id: 'meter' });
  await expect.poll(async () => (await stats()).disconnected).toBe(1);
  const count = (await stats()).reads;
  await pet.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  expect((await stats()).reads).toBe(count);
});

test('Live2D discovers actions, renders real Cubism, cancels and fences skin changes through MCP', async () => {
  test.skip(
    !process.env.EMBODIED_LIVE2D_FIXTURE,
    'Set EMBODIED_LIVE2D_FIXTURE to an official runtime model folder',
  );
  test.setTimeout(90000);
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, process.env.EMBODIED_LIVE2D_FIXTURE!);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model, { timeout: 25000 })
    .toMatchObject({ type: 'live2d', status: 'ready' });
  await expect(pet.locator('canvas.live2d-canvas')).toBeVisible();
  const initialRevision = (await (await request('/v1/capabilities')).json()).model.revision;
  await panel.getByRole('button', { name: '设为 500%' }).click();
  await expect(panel.getByRole('spinbutton', { name: '桌宠大小百分比' })).toHaveValue('500');
  await expect
    .poll(() =>
      pet.locator('canvas').evaluate((element) => {
        const canvas = element as HTMLCanvasElement;
        return (
          canvas.width ===
          Math.min(
            2048,
            Math.max(256, Math.ceil((canvas.clientWidth * devicePixelRatio) / 64) * 64),
          )
        );
      }),
    )
    .toBe(true);
  expect((await (await request('/v1/capabilities')).json()).model.revision).toBe(initialRevision);
  await probePointer();
  const silhouette = await app.evaluate(() => {
    const region = (
      globalThis as unknown as { pointerProbe: PointerProbe }
    ).pointerProbe.regions.find((item) => item.kind === 'model');
    if (region?.kind !== 'model') throw new Error('Missing Live2D hit mask');
    const { mask, origin, horizontal, vertical } = region;
    const at = (x: number, y: number) => {
      const i = y * mask.width + x;
      return !!(mask.bits[i >> 3]! & (1 << (i & 7)));
    };
    const candidates: { x: number; y: number; distance: number }[] = [];
    for (let y = 6; y < mask.height - 6; y += 2) {
      for (let x = 6; x < mask.width - 6; x += 2) {
        if (at(x, y) && at(x - 5, y) && at(x + 5, y) && at(x, y - 5) && at(x, y + 5))
          candidates.push({
            x: (x + 0.5) / mask.width,
            y: (y + 0.5) / mask.height,
            distance: Math.hypot(x - mask.width / 2, y - mask.height / 2),
          });
      }
    }
    const hit = candidates.sort((a, b) => a.distance - b.distance)[0];
    if (!hit) throw new Error('Rendered Live2D has no opaque hit area');
    return {
      hit: {
        x: origin.x + horizontal.x * hit.x + vertical.x * hit.y,
        y: origin.y + horizontal.y * hit.x + vertical.y * hit.y,
      },
      miss: {
        x: origin.x + horizontal.x * 0.01 + vertical.x * 0.01,
        y: origin.y + horizontal.y * 0.01 + vertical.y * 0.01,
      },
    };
  });
  await expectPointerAt(silhouette.hit.x, silhouette.hit.y, false);
  await expectPointerAt(silhouette.miss.x, silhouette.miss.y, true);
  await panel.screenshot({ path: 'test-results/appearance-large-model.png' });

  await pet.screenshot({ path: 'test-results/live2d-initial.png' });
  const pixels = await pet.locator('canvas').evaluate(
    (element) =>
      new Promise<number>((resolve) =>
        requestAnimationFrame(() => {
          const canvas = element as HTMLCanvasElement;
          const copy = document.createElement('canvas');
          copy.width = canvas.width;
          copy.height = canvas.height;
          const context = copy.getContext('2d')!;
          context.drawImage(canvas, 0, 0);
          resolve(
            [...context.getImageData(0, 0, copy.width, copy.height).data].filter(
              (value, index) => index % 4 === 3 && value > 0,
            ).length,
          );
        }),
      ),
  );
  expect(pixels).toBeGreaterThan(1000);
  await steadyModel();
  await pet.locator('.pet-body').focus();
  await pet.keyboard.press('Enter');
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  await expect
    .poll(async () => {
      const body = await visiblePetBounds();
      const wheel = await pet.locator('.pet-wheel').boundingBox();
      return (
        !!body &&
        !!wheel &&
        Math.abs(Math.max(wheel.x - body.x - body.width, body.x - wheel.x - wheel.width) - 12) < 24
      );
    })
    .toBe(true);
  await pet.screenshot({ path: 'test-results/live2d-close-wheel.png' });
  await pet.getByRole('button', { name: '收起轮盘' }).click();
  for (const edge of [0, 1]) {
    const id = `live2d-edge-${edge}`;
    await request(
      '/v1/commands',
      command(id, [{ action: 'move', x: edge, y: edge, durationMs: 100 }]),
    );
    await expect
      .poll(async () => (await (await request(`/v1/receipts/${id}`)).json()).status)
      .toBe('completed');
    const viewport = await pet.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await expect
      .poll(async () => {
        const bounds = await visiblePetBounds();
        if (!bounds) return false;
        // Live2D breath and physics continue between opacity samples.
        return edge
          ? Math.abs(bounds.x + bounds.width - viewport.width) < 24 &&
              Math.abs(bounds.y + bounds.height - viewport.height) < 24
          : Math.abs(bounds.x) < 24 && Math.abs(bounds.y) < 24;
      })
      .toBe(true);
    expect(
      await pet.locator('canvas').evaluate((element, end) => {
        const rect = element.getBoundingClientRect();
        return end ? rect.right > innerWidth : rect.left < 0;
      }, edge),
    ).toBe(true);
  }
  await pet.screenshot({ path: 'test-results/live2d-visible-edge.png' });
  const client = await connectMcp();
  try {
    const capabilities = (await client.callTool({ name: 'pet_capabilities' }))
      .structuredContent as unknown as { model: ModelCapabilities };
    const model = capabilities.model;
    expect(model.actions.length).toBeGreaterThan(1);
    const motion = model.actions.find(
      (action) => action.kind === 'motion' && action.name !== model.bindings.idle,
    )!;
    expect(motion).toBeDefined();
    const action = {
      action: 'perform',
      name: motion.name,
      revision: model.revision,
      durationMs: 1800,
    };
    const batch = command('live2d-play', [action]);
    const pending = client.callTool({ name: 'pet_execute', arguments: batch });
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    await panel.evaluate(
      ({ skinId, name }) => window.embodied.setBehaviors({ skinId, patch: { touch: name } }),
      { skinId: model.skinId, name: motion.name },
    );
    const updatedModel = (await (await request('/v1/capabilities')).json()).model;
    expect(updatedModel.bindings.touch).toBe(motion.name);
    expect(updatedModel.revision).toBe(model.revision);
    expect(updatedModel.status).toBe('ready');
    await panel.getByRole('button', { name: '设为 300%' }).click();
    await expect(panel.getByRole('spinbutton', { name: '桌宠大小百分比' })).toHaveValue('300');
    expect((await (await request('/v1/capabilities')).json()).model.revision).toBe(model.revision);
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    await pet.screenshot({ path: 'test-results/live2d-pet.png' });
    await panel.screenshot({ path: 'test-results/live2d-panel.png' });
    expect((await pending).structuredContent).toMatchObject({ status: 'completed', completed: 1 });
    const duplicate = await client.callTool({ name: 'pet_execute', arguments: batch });
    expect(duplicate.structuredContent).toMatchObject({ status: 'completed', completed: 1 });
    const expression = model.actions.find((action) => action.kind === 'expression');
    if (expression) {
      const result = await client.callTool({
        name: 'pet_execute',
        arguments: command('live2d-expression', [
          { ...action, name: expression.name, durationMs: 300 },
        ]),
      });
      expect(result.structuredContent).toMatchObject({ status: 'completed', completed: 1 });
    }
    await request('/v1/commands', command('live2d-cancel', [{ ...action, durationMs: 10000 }]));
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    const cancelled = await client.callTool({
      name: 'pet_cancel',
      arguments: { id: 'live2d-cancel' },
    });
    expect(cancelled.structuredContent).toMatchObject({
      receipts: [{ status: 'cancelled', completed: 0 }],
    });
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', model.bindings.idle!);
    await panel.evaluate(
      ({ skinId, name }) =>
        window.embodied.setBehaviors({
          skinId,
          patch: { drag: name, drop: name },
        }),
      { skinId: model.skinId, name: motion.name },
    );
    await panel.getByRole('button', { name: '收起浮层' }).click();
    const grip = await modelHitPoint();
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().includes('view=pet'))!
        .focus(),
    );
    await expectPointerAt(grip.x, grip.y, false);
    await pet.mouse.move(grip.x, grip.y);
    await pet.mouse.down();
    await pet.mouse.move(grip.x + 12, grip.y);
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    await pet.mouse.up();
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drop');
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle', {
      timeout: 20000,
    });
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', model.bindings.idle!);
    await panel.evaluate(() => window.embodied.showPanel('appearance'));
    if (!(await panel.getByRole('button', { name: 'Anelf · 银蓝猫耳 内置' }).isVisible()))
      await panel.locator('.skin-chooser > summary').click();
    const abort = new AbortController();
    const sdkCall = client
      .callTool(
        {
          name: 'pet_execute',
          arguments: command('live2d-sdk-cancel', [
            { action: 'say', text: '准备动作', durationMs: 300 },
            { ...action, durationMs: 10000 },
          ]),
        },
        undefined,
        { signal: abort.signal },
      )
      .catch(() => undefined);
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    abort.abort();
    await sdkCall;
    await expect
      .poll(async () => await (await request('/v1/receipts/live2d-sdk-cancel')).json())
      .toMatchObject({ status: 'cancelled', completed: 1 });
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', model.bindings.idle!);
    await request('/v1/commands', command('live2d-switch', [{ ...action, durationMs: 10000 }]));
    await expect(pet.locator('canvas')).toHaveAttribute('data-action', motion.name);
    await panel.getByRole('button', { name: 'Anelf · 银蓝猫耳 内置' }).click();
    await expect(pet.getByAltText('Anelf · 银蓝猫耳')).toBeVisible();
    await expect
      .poll(async () => (await (await request('/v1/receipts/live2d-switch')).json()).status)
      .toBe('cancelled');
    const stale = await request('/v1/commands', command('live2d-stale', [action]));
    expect(stale.status).toBe(409);
  } finally {
    await client.close();
  }
});
test('ViewerEX library uses WPK in memory, keeps voice cancellation and deduplicates entries', async () => {
  const wpk = process.env.EMBODIED_WPK_FIXTURE;
  const runtime = process.env.EMBODIED_LIVE2D_FIXTURE;
  test.skip(!wpk && !runtime, 'Set a local ViewerEX WPK or a local Cubism runtime');
  test.setTimeout(90000);
  const fixture = wpk
    ? { path: wpk, title: '丛雨', voice: 'motion/Tapface/0', actions: 19 }
    : await voiceFixture(runtime!);
  test.info().annotations.push({
    type: 'source',
    description: wpk ? 'External WPK' : 'Temporary WPK from local Cubism runtime',
  });
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.locator('.model-library > summary').click();
  await expect(panel.getByRole('button', { name: '添加模型文件' })).toBeEnabled({ timeout: 20000 });
  const discovered = await panel.evaluate(() => window.embodied.modelLibrary({ action: 'list' }));
  for (const root of discovered.roots)
    await panel.evaluate(
      (root) => window.embodied.modelLibrary({ action: 'remove', ...root }),
      root,
    );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, fixture.path);
  await panel.getByRole('button', { name: '添加模型文件' }).click();
  await expect(panel.getByRole('button', { name: '添加模型文件' })).toBeEnabled();
  const state = await panel.evaluate(() => window.embodied.modelLibrary({ action: 'list' }));
  const entry = state.models.find((model) => model.name.includes(fixture.title))!;
  expect(entry).toBeDefined();
  expect(entry.format).toBe('WPK');
  expect(state.models.filter((item) => item.id === entry.id)).toHaveLength(1);
  await panel.getByLabel('搜索模型库').fill(fixture.title);
  await panel.locator('.library-model').getByRole('button', { name: '使用', exact: true }).click();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model, { timeout: 25000 })
    .toMatchObject({ type: 'live2d', status: 'ready' });
  const model = (await (await request('/v1/capabilities')).json()).model as ModelCapabilities;
  expect(model.actions).toHaveLength(fixture.actions);
  expect(model.actions.find((action) => action.name === fixture.voice)?.hasAudio).toBe(true);
  expect(await readdir(join(data, 'skins', model.skinId))).toEqual(['source.json']);
  await panel.screenshot({ path: 'test-results/viewerex-library.png' });
  await pet.screenshot({ path: 'test-results/viewerex-pet.png' });
  await pet.evaluate(() => {
    const original = AudioContext.prototype.createBufferSource;
    const active = new Set<AudioBufferSourceNode>();
    Object.assign(window, { voiceNodes: active });
    AudioContext.prototype.createBufferSource = function () {
      const node = original.call(this),
        start = node.start.bind(node),
        stop = node.stop.bind(node);
      node.start = (...args) => {
        active.add(node);
        return start(...args);
      };
      node.stop = (...args) => {
        active.delete(node);
        return stop(...args);
      };
      node.addEventListener('ended', () => active.delete(node));
      return node;
    };
  });
  const client = await connectMcp();
  const action = {
    action: 'perform',
    name: fixture.voice,
    revision: model.revision,
    durationMs: 10000,
  };
  try {
    await request('/v1/commands', command('viewerex-voice', [action]));
    await expect
      .poll(() =>
        pet.evaluate(() => (window as unknown as { voiceNodes: Set<unknown> }).voiceNodes.size),
      )
      .toBe(1);
    const cancelled = await client.callTool({
      name: 'pet_cancel',
      arguments: { id: 'viewerex-voice' },
    });
    expect(cancelled.structuredContent).toMatchObject({ receipts: [{ status: 'cancelled' }] });
    await expect
      .poll(() =>
        pet.evaluate(() => (window as unknown as { voiceNodes: Set<unknown> }).voiceNodes.size),
      )
      .toBe(0);
    const result = await client.callTool({
      name: 'pet_execute',
      arguments: command('viewerex-complete', [{ ...action, durationMs: 300 }]),
    });
    expect(result.structuredContent).toMatchObject({ status: 'completed', completed: 1 });
    await expect
      .poll(() =>
        pet.evaluate(() => (window as unknown as { voiceNodes: Set<unknown> }).voiceNodes.size),
      )
      .toBe(0);
    await panel.evaluate((id) => window.embodied.modelLibrary({ action: 'use', id }), entry.id);
    const after = await panel.evaluate(() => window.embodied.snapshot());
    expect(after.appearance.skins.filter((skin) => skin.id === model.skinId)).toHaveLength(1);
    await expect
      .poll(async () => (await (await request('/v1/capabilities')).json()).model.status)
      .toBe('ready');
    expect(after.model?.revision).not.toBe(model.revision);
    await request(
      '/v1/commands',
      command('viewerex-switch', [{ ...action, revision: after.model!.revision }]),
    );
    await expect
      .poll(() =>
        pet.evaluate(() => (window as unknown as { voiceNodes: Set<unknown> }).voiceNodes.size),
      )
      .toBe(1);
    await panel.getByRole('button', { name: 'Anelf · 银蓝猫耳 内置' }).click();
    await expect
      .poll(() =>
        pet.evaluate(() => (window as unknown as { voiceNodes: Set<unknown> }).voiceNodes.size),
      )
      .toBe(0);
    await expect
      .poll(async () => (await (await request('/v1/receipts/viewerex-switch')).json()).status)
      .toBe('cancelled');
  } finally {
    await client.close();
  }
});

test('model library filters results, keeps the current scan and refreshes on demand', async () => {
  const source = await mkdtemp(join(tmpdir(), 'pet-library-browser-'));
  for (let i = 0; i < 23; i++) await writeFile(join(source, '练习形象' + i + '.model3.json'), '{}');
  await writeFile(join(source, '损坏文件.wpk'), 'broken');
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.evaluate(() =>
    window.embodied.modelLibrary({ action: 'add-folder', provider: 'live2d' }),
  );
  await panel.keyboard.press('Control+4');
  const heading = panel.locator('.model-library > summary');
  await heading.click();
  const list = panel.locator('.library-model');
  await expect(list).toHaveCount(20);
  await panel.locator('.library-models .show-more').click();
  await expect(list).toHaveCount(24);
  const search = panel.getByLabel('搜索模型库');
  await search.fill('练习形象22');
  await expect(list).toHaveCount(1);
  await list.getByRole('button', { name: '使用' }).click();
  await expect(list.getByRole('alert')).toBeVisible();
  await search.fill('');
  await panel.getByLabel('模型可用性').selectOption('unavailable');
  await expect(list).toHaveCount(1);
  await expect(list.getByRole('button', { name: '使用' })).toBeDisabled();
  await search.fill('没有这一个');
  await expect(panel.getByText('没有匹配的模型')).toBeVisible();
  await panel.getByRole('button', { name: '清空筛选' }).click();
  await expect(list).toHaveCount(20);
  await writeFile(join(source, '新模型.model3.json'), '{}');
  await panel.keyboard.press('Control+2');
  await panel.keyboard.press('Control+4');
  await heading.click();
  await expect(heading).toContainText('23 个可选');
  await panel.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(heading).toContainText('24 个可选');
  await search.fill('新模型');
  await expect(list).toHaveCount(1);
  await panel.locator('.model-library').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await panel.screenshot({ path: 'test-results/library-filter.png' });
  await panel.locator('.library-locations summary').click();
  await panel.getByRole('button', { name: /移除来源/ }).click();
  await expect(list).toHaveCount(0);
  expect((await readdir(source)).length).toBe(25);
});

test('ViewerEX installed library renders every supported local model and switches safely', async () => {
  test.skip(
    !process.env.EMBODIED_VIEWEREX_FIXTURE,
    'Set EMBODIED_VIEWEREX_FIXTURE to a local model library',
  );
  test.setTimeout(120000);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.locator('.model-library > summary').click();
  await expect(panel.getByRole('button', { name: '添加目录' })).toBeEnabled({ timeout: 20000 });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
  }, process.env.EMBODIED_VIEWEREX_FIXTURE!);
  await panel.getByRole('button', { name: '添加目录' }).click();
  await expect(panel.getByRole('button', { name: '添加目录' })).toBeEnabled();
  const library = await panel.evaluate(() => window.embodied.modelLibrary({ action: 'list' }));
  expect(library.models.length).toBeGreaterThan(1);
  for (const item of library.models.filter((item) => !item.detail)) {
    await panel.evaluate((id) => window.embodied.modelLibrary({ action: 'use', id }), item.id);
    await expect(panel.locator('.library-model[data-selected="true"] strong')).toHaveText(
      item.name,
    );
    await expect
      .poll(async () => (await (await request('/v1/capabilities')).json()).model, {
        timeout: 25000,
        message: item.name,
      })
      .toMatchObject({ type: 'live2d', status: 'ready' });
    await pet.screenshot({
      path: `test-results/viewerex-${item.id}.png`,
      clip: (await pet.locator('canvas').boundingBox())!,
    });
    const model = (await (await request('/v1/capabilities')).json()).model as ModelCapabilities;
    const action = model.actions.find((action) => action.name !== model.bindings.idle);
    if (action) {
      await request(
        '/v1/commands',
        command(`model-${item.id}`, [
          { action: 'perform', name: action.name, revision: model.revision, durationMs: 200 },
        ]),
      );
      await expect
        .poll(async () => (await (await request(`/v1/receipts/model-${item.id}`)).json()).status)
        .toBe('completed');
    }
  }
});

test.beforeEach(async () => {
  data = await mkdtemp(join(tmpdir(), 'embodied-e2e-'));
  for (const { type, description } of test.info().annotations) {
    if (type === 'initial-settings' && description)
      await writeFile(join(data, 'settings.json'), description);
    if (type === 'invalid-control-token') await writeFile(join(data, 'control-token'), 'broken');
    if (type === 'long-receipt-list') {
      const now = Date.now();
      const records = Array.from({ length: 100 }, (_, i) => ({
        owner: 'external',
        hash: 'test-only',
        expiresAt: now + 30000,
        steps: ['emote', 'ask'],
        receipt: {
          protocol: PROTOCOL,
          id: 'review-' + String(i).padStart(2, '0'),
          session: 'task-' + i,
          status: 'completed',
          completed: 2,
          total: 2,
          results: [
            { outcome: 'completed' },
            { outcome: 'completed', answer: '测试回答'.repeat(150) + i },
          ],
          updatedAt: now - (99 - i) * 2000,
        },
      }));
      await writeFile(
        join(data, 'receipts.json'),
        JSON.stringify({ version: 1, records, fences: {} }),
      );
    }
    if (type === 'initial-placement' && description)
      await writeFile(join(data, 'placement.json'), description);
  }
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    EMBODIED_DATA_DIR: data,
    EMBODIED_PORT: '0',
    EMBODIED_TEST: '1',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.EMBODIED_MCP_TLS_CERT;
  delete env.EMBODIED_MCP_TLS_KEY;
  if (
    process.env.ANELF_FIXTURE &&
    test.info().annotations.some(({ type }) => type === 'network-adapter')
  ) {
    const directory = dirname(process.env.ANELF_FIXTURE);
    env.EMBODIED_MCP_TLS_CERT = join(directory, 'test-cert.pem');
    env.EMBODIED_MCP_TLS_KEY = join(directory, 'test-key.pem');
  }
  const launchEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  app = await electron.launch({
    executablePath: process.env.EMBODIED_EXECUTABLE ?? (require('electron') as string),
    args: [
      ...(process.env.EMBODIED_EXECUTABLE
        ? []
        : ['.', ...(process.env.CI ? ['--no-sandbox'] : [])]),
      '--mute-audio',
      ...(process.env.EMBODIED_TEST_SCALE
        ? ['--force-device-scale-factor=' + process.env.EMBODIED_TEST_SCALE]
        : []),
    ],
    env: launchEnv,
  });
  // The host publishes this file after both initial loads, the tray and shutdown
  // hooks are ready. Reloading a page during loadFile can interrupt host startup.
  await expect(async () => {
    connection = JSON.parse(
      await readFile(join(data, 'connection.json'), 'utf8'),
    ) as typeof connection;
  }).toPass({ timeout: 15000 });
  await expect
    .poll(() => app.windows().filter((page) => page.url().includes('index.html')).length)
    .toBe(2);
  panel = app.windows().find((page) => !page.url().includes('view=pet'))!;
  pet = app.windows().find((page) => page.url().includes('view=pet'))!;
  await expect(pet.getByAltText('Anelf · 银蓝猫耳')).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const pet = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes('view=pet'),
    )!;
    const contents = pet.webContents;
    let pressed = false;
    // Keep native hover input separate from the simulated pressed mouse button.
    contents.on('before-mouse-event', (event, mouse) => {
      if (mouse.type === 'mouseDown' && mouse.button === 'left') pressed = true;
      if (
        pressed &&
        ['mouseMove', 'mouseEnter', 'mouseLeave'].includes(mouse.type) &&
        mouse.button !== 'left'
      )
        event.preventDefault();
      if (mouse.type === 'mouseUp') pressed = false;
    });
  });
  expect(
    await app.evaluate(({ BrowserWindow, Menu }) => ({
      visible: BrowserWindow.getAllWindows()
        .find((window) => !window.webContents.getURL().includes('view=pet'))
        ?.isVisible(),
      menu: Menu.getApplicationMenu(),
    })),
  ).toEqual({ visible: false, menu: null });
  errors.length = 0;
  for (const page of [panel, pet]) page.on('pageerror', (error) => errors.push(error.message));
});
test.afterEach(async () => {
  await app?.close();
  const log = await readFile(join(data, 'logs/runtime.log'), 'utf8');
  expect(log).not.toMatch(/uncaught-error|shutdown-failed/);
  const receipts = await readFile(join(data, 'receipts.json'), 'utf8').catch(() => '');
  expect(receipts).not.toContain('did not acknowledge cancellation');
  expect(errors).toEqual([]);
});
const request = (path: string, body?: object) =>
  fetch(`${connection.url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${connection.token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const command = (id: string, commands: object[]) => ({
  protocol: PROTOCOL,
  id,
  session: 'e2e',
  expiresAt: Date.now() + 120000,
  commands,
});

const openSettings = async () => {
  if (!(await pet.getByRole('menu', { name: '桌宠操作轮盘' }).isVisible()))
    await pet.locator('.pet-body').click({ force: true });
  await pet.getByRole('menuitem', { name: '连接设置', exact: true }).click();
  await expect(panel.getByLabel('频道地址')).toBeVisible();
};

test(
  'recovers a truncated control token without disclosing its replacement in a notice',
  {
    annotation: { type: 'invalid-control-token' },
  },
  async () => {
    await openSettings();
    const recovery = panel.locator('.connection-recovery');
    await expect(recovery).toContainText('已生成新凭据');
    await recovery.getByRole('button', { name: '查看当前配置' }).click();
    await expect(panel.getByLabel('本机 MCP 地址')).toBeVisible();
    await expect(panel.getByLabel('本机 MCP 地址')).toHaveValue(connection.url + '/mcp');
    expect(connection.token).toMatch(/^[a-f0-9]{64}$/);
    expect((await request('/v1/capabilities')).ok).toBe(true);
    expect(JSON.stringify(await panel.evaluate(() => window.embodied.snapshot()))).not.toContain(
      connection.token,
    );
    expect(await readFile(join(data, 'logs/runtime.log'), 'utf8')).not.toContain(connection.token);
  },
);

test(
  'starts offline and keeps the pet operable when a saved connection is unreadable',
  { annotation: { type: 'initial-settings', description: '{invalid' } },
  async () => {
    await openSettings();
    await expect(panel.locator('.connection-recovery')).toContainText('自动连接已暂停');
    expect((await panel.evaluate(() => window.embodied.snapshot())).connection.status).toBe(
      'offline',
    );
    expect(await readFile(join(data, 'settings.json'), 'utf8')).toBe('{invalid');
    await panel.keyboard.press('Control+4');
    await expect(panel.locator('.appearance-hero .model-status')).toHaveText('已就绪');
    await panel.keyboard.press('Control+3');
    await panel.evaluate(() =>
      window.embodied.configure({ baseUrl: 'http://127.0.0.1:8091', connect: false }),
    );
    await expect(panel.locator('.connection-recovery')).toHaveCount(0);
    const backup = (await readdir(data)).find((file) => file.endsWith('.bak'));
    expect(await readFile(join(data, backup!), 'utf8')).toBe('{invalid');
  },
);

test(
  'requires a fresh decision when the channel token was held in memory only',
  {
    annotation: {
      type: 'initial-settings',
      description: JSON.stringify({
        version: 1,
        requiresToken: true,
        connection: { baseUrl: 'http://127.0.0.1:8091', userId: 'previous', shareContext: true },
      }),
    },
  },
  async () => {
    await openSettings();
    await expect(panel.locator('.connection-recovery')).toContainText('仅在当次运行有效');
    await expect(panel.getByLabel('向 Agent 同步桌宠状态')).not.toBeChecked();
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(panel.getByLabel('API Token', { exact: true })).toBeFocused();
    await expect(panel.getByRole('alert')).toContainText('请重新填写');
    await panel.getByLabel('不使用 Token', { exact: true }).check();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    await panel.getByLabel('API Token', { exact: true }).fill('replacement');
    await expect(panel.getByLabel('不使用 Token', { exact: true })).not.toBeChecked();
    const snapshot = await panel.evaluate(() => window.embodied.snapshot());
    expect(snapshot.settings.userId).toBe('previous');
    expect(snapshot.connection.status).toBe('offline');
    expect(snapshot.settings.hasToken).toBe(false);
  },
);

test(
  'recovers a manual position on the remaining display and leaves it unchanged by agent moves',
  {
    annotation: {
      type: 'initial-placement',
      description: JSON.stringify({
        version: 1,
        displayId: -9999,
        skinId: 'anelf',
        point: { x: 0.19, y: 0.26, bounds: { x: 0.1, y: 0.05, width: 0.8, height: 0.9 } },
      }),
    },
  },
  async () => {
    const original = await readFile(join(data, 'placement.json'), 'utf8');
    const locate = () =>
      pet.locator('.pet-anchor').evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return [
          Math.round(((rect.left + rect.width * 0.1) / (innerWidth - rect.width * 0.8)) * 100),
          Math.round(((rect.top + rect.height * 0.05) / (innerHeight - rect.height * 0.9)) * 100),
        ];
      });
    await expect.poll(locate).toEqual([19, 26]);
    expect(
      await app.evaluate(({ screen, BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes('view=pet'),
        )!;
        return screen.getDisplayMatching(window.getBounds()).id === screen.getPrimaryDisplay().id;
      }),
    ).toBe(true);
    await request(
      '/v1/commands',
      command('temporary-move', [{ action: 'move', x: 0.8, y: 0.8, durationMs: 200 }]),
    );
    await expect
      .poll(async () => (await (await request('/v1/receipts/temporary-move')).json()).status)
      .toBe('completed');
    await expect
      .poll(async () => (await pet.evaluate(() => window.embodied.companion())).placement?.x)
      .toBeCloseTo(0.8);
    expect(await readFile(join(data, 'placement.json'), 'utf8')).toBe(original);
    await pet.reload();
    await expect
      .poll(
        async () =>
          await pet
            .locator('.pet-anchor')
            .evaluate((el) => el.getBoundingClientRect().left > innerWidth * 0.5),
      )
      .toBe(true);
    expect(await readFile(join(data, 'placement.json'), 'utf8')).toBe(original);
  },
);

test('reuses the current PNG opacity mask as the model moves', async () => {
  await probePointer();
  await steadyModel();
  const stats = () =>
    app.evaluate(() => {
      const { maskBytes, transforms } = globalThis as unknown as {
        maskBytes: number;
        transforms: number;
      };
      return { maskBytes, transforms };
    });
  const start = await stats();
  expect(start.maskBytes).toBeGreaterThan(0);
  const from = await modelHitPoint();
  await expectPointerAt(from.x, from.y, false);
  await request(
    '/v1/commands',
    command('no-mask-copy', [{ action: 'move', x: 0.25, y: 0.25, durationMs: 700 }]),
  );
  await expect
    .poll(async () => (await (await request('/v1/receipts/no-mask-copy')).json()).status)
    .toBe('completed');
  await expect.poll(async () => (await stats()).transforms).toBeGreaterThan(start.transforms);
  expect((await stats()).maskBytes).toBe(start.maskBytes);
  await expectPointerAt(from.x, from.y, true);
  const to = await modelHitPoint();
  await expectPointerAt(to.x, to.y, false);
});

test('stops hit testing while hidden and restores the model mask on show', async () => {
  await probePointer();
  const show = (visible: boolean) =>
    app.evaluate(({ BrowserWindow }, visible) => {
      const pet = BrowserWindow.getAllWindows().find((item) =>
        item.webContents.getURL().includes('view=pet'),
      )!;
      if (visible) pet.showInactive();
      else pet.hide();
    }, visible);
  const samples = () =>
    app.evaluate(() => {
      const { observedRegions, maskBytes } = globalThis as unknown as {
        observedRegions: HitRegion[];
        maskBytes: number;
      };
      return { size: observedRegions.length, maskBytes };
    });
  const before = await samples();
  await show(false);
  await expect.poll(async () => (await samples()).size).toBe(0);
  await expect
    .poll(() => pet.locator('.skin-frame').evaluate((element) => element.getAnimations().length))
    .toBe(0);
  await show(true);
  await expect.poll(async () => (await samples()).maskBytes).toBeGreaterThan(before.maskBytes);
  const hit = await modelHitPoint();
  await expectPointerAt(hit.x, hit.y, false);
  await expectPointerAt(1, 1, true);
});

test('single click opens a wheel and double-click opens only a compact input bubble', async () => {
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.getByRole('menu', { name: '桌宠操作轮盘' })).toBeVisible();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'touch');
  await pet.screenshot({ path: 'test-results/pet-wheel.png' });
  await pet.getByRole('button', { name: '收起轮盘' }).click();
  await pet.locator('.pet-body').dblclick({ force: true });
  const input = pet.getByRole('textbox', { name: '发送消息' });
  await expect(input).toBeVisible();
  const bubble = await pet.locator('.pet-bubble').boundingBox();
  expect(bubble!.height).toBeLessThan(180);
  expect(bubble!.width).toBeLessThanOrEqual(280);
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => !window.webContents.getURL().includes('view=pet'))!
        .isVisible(),
    ),
  ).toBe(false);
  await input.fill('未发送的想法');
  await pet.screenshot({ path: 'test-results/pet-input.png' });
  await pet.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
  await pet.locator('.pet-body').dblclick({ force: true });
  await expect(input).toHaveValue('未发送的想法');
  await openSettings();
  await panel.screenshot({ path: 'test-results/desktop-panel.png' });
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((window) => !window.webContents.getURL().includes('view=pet'))
      ?.setSize(360, 540);
  });
  await expect
    .poll(() => panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    .toBe(true);
  await panel.screenshot({ path: 'test-results/compact-panel.png', fullPage: true });
});

test('carries unsent text between the bubble and panel without sharing it outside the editor', async () => {
  const body = pet.locator('.pet-body');
  const bubble = pet.getByRole('textbox', { name: '发送消息' });
  const editor = panel.getByLabel('输入消息');
  const original = '在小气泡里起草\n再到面板检查';
  await body.dblclick({ force: true });
  await bubble.fill(original);
  await pet.getByRole('button', { name: '打开对话面板' }).click();
  await expect(bubble).toHaveCount(0);
  await expect(editor).toHaveValue(original);
  await expect(editor).toBeFocused();
  const text = original + '，继续编辑';
  await editor.fill(text);
  await panel.keyboard.press('Escape');
  await body.dblclick({ force: true });
  await expect(bubble).toHaveValue(text);
  expect(
    await pet.evaluate(async () => JSON.stringify(await window.embodied.companion())),
  ).not.toContain('在小气泡里起草');
  expect(
    await panel.evaluate(async () => JSON.stringify(await window.embodied.snapshot())),
  ).not.toContain('在小气泡里起草');
  await pet.keyboard.press('Escape');
  await panel.reload();
  await expect(panel.locator('.window-actions')).toBeAttached();
  await pet.evaluate(() => window.embodied.showPanel('history'));
  await expect(editor).toHaveValue(text);
  await panel.evaluate(() =>
    window.embodied.configure({ connect: false, sessionId: 'another-session' }),
  );
  await expect(editor).toHaveValue('');
  await panel.keyboard.press('Escape');
  await body.dblclick({ force: true });
  await expect(bubble).toHaveValue('');
});

test('updates only active views and resynchronizes receipts after hiding and reloading', async () => {
  await openSettings();
  await panel.evaluate(() => {
    const seen: string[][] = [];
    Reflect.set(window, 'patchKeys', seen);
    window.embodied.onState((change) => seen.push(Object.keys(change)));
  });
  const keys = () => panel.evaluate(() => Reflect.get(window, 'patchKeys') as string[][]);
  const run = async (id: string) => {
    await request(
      '/v1/commands',
      command(id, [{ action: 'emote', name: 'happy', durationMs: 100 }]),
    );
    await expect
      .poll(async () => (await (await request('/v1/receipts/' + id)).json()).status)
      .toBe('completed');
  };
  await run('closed');
  await expect.poll(async () => (await keys()).flat().includes('agentBusy')).toBe(true);
  expect((await keys()).flat()).not.toContain('receipts');
  await panel.keyboard.press('Control+2');
  await expect(panel.locator('.receipt[data-status=completed]')).toHaveCount(1);
  await run('open');
  await expect(panel.locator('.receipt[data-status=completed]')).toHaveCount(2);
  const events = (await keys()).flat();
  expect(events).toContain('receipts');
  expect(events).not.toContain('appearance');
  expect(events).not.toContain('connection');
  await panel.keyboard.press('Escape');
  await expect
    .poll(() => panel.evaluate(async () => (await window.embodied.snapshot()).visible))
    .toBe(false);
  await expect.poll(async () => (await keys()).flat()).toContain('visible');
  const before = await keys();
  await run('hidden');
  expect(await keys()).toEqual(before);
  await pet.evaluate(() => window.embodied.showPanel('receipts'));
  await expect(panel.locator('.receipt[data-status=completed]')).toHaveCount(3);
  await panel.reload();
  await panel.getByRole('button', { name: '执行回执' }).click();
  await expect(panel.locator('.receipt[data-status=completed]')).toHaveCount(3);
  await run('restored');
  await expect(panel.locator('.receipt[data-status=completed]')).toHaveCount(4);
  await panel.keyboard.press('Control+4');
  await expect(panel.locator('.skin-preview .model-view')).toHaveCount(1);
  await panel.keyboard.press('Escape');
  await expect(panel.locator('.skin-preview .model-view')).toHaveCount(0);
  await pet.evaluate(() => window.embodied.showPanel('appearance'));
  await expect(panel.locator('.skin-preview .model-view')).toHaveAttribute(
    'data-model-status',
    'ready',
  );
  await panel.keyboard.press('Control+3');
  await panel.getByRole('button', { name: 'MCP 接入' }).click();
  await panel.locator('.mcp-details summary').click();
  await panel.getByRole('button', { name: '显示', exact: true }).click();
  const token = panel.getByLabel('控制 Token', { exact: true });
  await expect(token).toHaveAttribute('type', 'text');
  await panel.keyboard.press('Escape');
  await expect(token).toHaveCount(0);
  // An explicit settings route opens the conversation. Only the access route mounts the credential UI.
  await pet.evaluate(() => window.embodied.showPanel('settings'));
  await expect(panel.getByLabel('频道地址')).toBeVisible();
  await expect(token).toHaveCount(0);
  await pet.evaluate(() => window.embodied.showPanel('mcp'));
  await panel.locator('.mcp-details summary').click();
  await expect(token).toHaveAttribute('type', 'password');
  await expect(token).toHaveValue('');
});

test(
  'large receipt lists fetch answers on expansion, search every row and keep the reader anchored',
  {
    annotation: { type: 'long-receipt-list' },
  },
  async () => {
    await openSettings();
    await app.evaluate(({ BrowserWindow, clipboard }) => {
      BrowserWindow.getAllWindows()
        .find((w) => !w.webContents.getURL().includes('view=pet'))!
        .setSize(360, 460);
      clipboard.writeText = async (value) => {
        Reflect.set(globalThis, 'receiptCopy', value);
      };
    });
    const copied = () => app.evaluate(() => Reflect.get(globalThis, 'receiptCopy'));
    await panel.keyboard.press('Control+2');
    const rows = panel.locator('article.receipt');
    await expect(rows).toHaveCount(20);
    await expect(panel.locator('.receipt ol')).toHaveCount(0);
    const data = await panel.evaluate(async () => (await window.embodied.snapshot()).receipts);
    expect(data).toHaveLength(100);
    expect(JSON.stringify(data)).not.toContain('测试回答');
    expect(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await panel.getByRole('button', { name: /再显示/ }).click();
    await expect(rows).toHaveCount(40);
    await panel.keyboard.press('Control+f');
    const search = panel.getByRole('searchbox', { name: '搜索回执' });
    await expect(search).toBeFocused();
    await search.fill('REVIEW-02');
    await expect(rows).toHaveCount(1);
    await search.press('Enter');
    const answer = panel.locator('.receipt-answer p');
    await expect(answer).toHaveText('测试回答'.repeat(150) + '2');
    await expect(panel.getByRole('button', { name: '展开回答' })).toBeVisible();
    await panel.screenshot({ path: 'test-results/receipt-search.png', animations: 'disabled' });
    await panel.getByRole('button', { name: '复制回答' }).click();
    await expect.poll(copied).toBe('测试回答'.repeat(150) + '2');
    await panel.getByRole('button', { name: '复制批次号' }).click();
    await expect.poll(copied).toBe('review-02');
    await panel.getByRole('button', { name: '展开回答' }).click();
    await expect.poll(() => answer.evaluate((p) => p.scrollHeight === p.clientHeight)).toBe(true);
    await panel.getByRole('button', { name: '收起回答' }).click();
    await panel.keyboard.press('Escape');
    await expect(answer).toHaveCount(0);
    await panel.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(rows).toHaveCount(20);
    const target = rows.filter({ hasText: 'review-91' }).locator('summary');
    await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const top = (await target.boundingBox())!.y;
    await panel.evaluate(() => {
      const amounts: number[] = [];
      Reflect.set(window, 'receiptChanges', amounts);
      window.embodied.onState((patch) => {
        if (patch.receipts) amounts.push(patch.receipts.length);
        if (patch.receiptUpdates) amounts.push(patch.receiptUpdates.rows.length);
      });
    });
    await request(
      '/v1/commands',
      command('new-result', [{ action: 'emote', name: 'happy', durationMs: 200 }]),
    );
    await expect(rows.first()).toContainText('new-result');
    await expect(rows.first()).toHaveAttribute('data-status', 'completed');
    expect(Math.abs((await target.boundingBox())!.y - top)).toBeLessThan(2);
    const amounts = await panel.evaluate(() => Reflect.get(window, 'receiptChanges') as number[]);
    expect(amounts.length).toBeGreaterThan(0);
    expect(amounts.every((amount) => amount === 1)).toBe(true);
    expect(
      (await panel.evaluate(async () => (await window.embodied.snapshot()).receipts)).at(-1)?.id,
    ).toBe('review-01');
    const last = rows.last();
    const lastId = await last.locator('.receipt-id').textContent();
    if (!lastId) throw new Error('Missing last row');
    const detail = rows.filter({ hasText: lastId });
    await detail.locator('summary').click();
    const copy = detail.getByRole('button', { name: '复制回答' });
    await copy.focus();
    await expect(copy).toBeInViewport();
    const before = (await copy.boundingBox())!.y;
    await request(
      '/v1/commands',
      command('new-during-read', [{ action: 'emote', name: 'happy', durationMs: 150 }]),
    );
    await expect(rows.first()).toContainText('new-during-read');
    await expect(copy).toBeFocused({ timeout: 1800 });
    expect(Math.abs((await copy.boundingBox())!.y - before)).toBeLessThan(2);
    await copy.press('Enter');
    await expect.poll(copied).toBe('测试回答'.repeat(150) + Number(lastId.slice(-2)));
    await panel.getByRole('button', { name: /再显示/ }).click();
    await expect(rows).toHaveCount(42);
    await expect(detail.locator('details')).toHaveAttribute('open', '');
  },
);

test('receipt filters explain partial progress and stop only the selected batch', async () => {
  await openSettings();
  await panel.keyboard.press('Control+2');
  await expect(panel.getByText('还没有执行记录')).toBeVisible();
  const first = command('progress', [
    { action: 'emote', name: 'happy', durationMs: 100 },
    { action: 'ask', question: '是否继续？', options: ['是'], durationMs: 60000 },
  ]);
  await request('/v1/commands', first);
  await expect(pet.getByText('是否继续？')).toBeVisible();
  await request(
    '/v1/commands',
    command('queued', [{ action: 'say', text: '第二批', durationMs: 30000 }]),
  );
  const current = panel.locator('.receipt[data-status=running]');
  await expect(current).toContainText('表情 → 提问');
  await expect(current).toContainText('1 / 2 步');
  await expect(panel.locator('.receipt[data-status=accepted]')).toHaveCount(1);
  await panel.getByRole('button', { name: /进行中/ }).click();
  await current.locator('summary').click();
  await expect(current.locator('.batch-id code')).toHaveText('progress');
  await current.getByRole('button', { name: '停止这批动作' }).click();
  await expect(pet.getByText('第二批')).toBeVisible();
  await expect(panel.locator('.receipt')).toHaveCount(1);
  await panel.getByRole('button', { name: /已取消/ }).click();
  await expect(panel.locator('.receipt')).toContainText('1 / 2 步');
  expect((await (await request('/v1/receipts/progress')).json()).status).toBe('cancelled');
  expect((await (await request('/v1/receipts/queued')).json()).status).toBe('running');
  await request('/v1/cancel', { id: 'queued' });
  await request(
    '/v1/commands',
    command('timeout', [{ action: 'ask', question: '超时检查', durationMs: 1000 }]),
  );
  await panel.getByRole('button', { name: /需查看/ }).click();
  await expect(panel.locator('.receipt')).toContainText('等待回答超时');
  await panel.getByRole('button', { name: /全部/ }).click();
  await expect(panel.locator('.receipt')).toHaveCount(3);
  await panel.locator('.receipt[data-status=failed] summary').click();
  await panel.screenshot({ path: 'test-results/receipts.png' });
});

test('HTTP drives real bubbles and returns partial cancellation receipts', async () => {
  const input = command('partial', [
    { action: 'emote', name: 'happy', durationMs: 100 },
    { action: 'say', text: '我是一只独立运行的桌面伙伴。', durationMs: 30000 },
  ]);
  expect((await request('/v1/commands', input)).status).toBe(202);
  await expect(pet.getByText('我是一只独立运行的桌面伙伴。')).toBeVisible();
  await pet.screenshot({ path: 'test-results/pet-overlay.png' });
  const result = await (await request('/v1/cancel', { id: 'partial' })).json();
  expect(result.receipts[0]).toMatchObject({ status: 'cancelled', completed: 1, total: 2 });
  await expect(pet.locator('.pet-bubble')).toHaveCount(0);
  const duplicate = await (await request('/v1/commands', input)).json();
  expect(duplicate.status).toBe('cancelled');
  await expect(pet.locator('.pet-bubble')).toHaveCount(0);
});

test('one MCP call pairs mood with speech and an answer, and captions follow model playback', async () => {
  const client = await connectMcp();
  try {
    const pending = client.callTool({
      name: 'pet_execute',
      arguments: {
        id: 'paired',
        commands: [
          { action: 'say', text: '整理好啦', emotion: 'happy', durationMs: 1600 },
          {
            action: 'ask',
            question: '需要看细节吗？',
            emotion: 'thinking',
            options: ['展开', '不用'],
          },
        ],
      },
    });
    await expect(pet.getByText('整理好啦')).toBeVisible();
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'happy');
    await expect(pet.getByText('需要看细节吗？')).toBeVisible();
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'thinking');
    await pet.getByRole('button', { name: '展开', exact: true }).click();
    expect((await pending).structuredContent).toMatchObject({
      session: 'paired',
      completed: 2,
      results: [{ outcome: 'completed' }, { answer: '展开' }],
    });
    const { model } = (await client.callTool({ name: 'pet_capabilities', arguments: { limit: 1 } }))
      .structuredContent as { model: ModelCapabilities };
    const playback = client.callTool({
      name: 'pet_execute',
      arguments: {
        id: 'caption',
        commands: [
          {
            action: 'perform',
            name: model.actions[0]!.name,
            revision: model.revision,
            caption: '这边看',
            durationMs: 30000,
          },
        ],
      },
    });
    await expect(pet.getByText('这边看')).toBeVisible();
    await client.callTool({ name: 'pet_cancel', arguments: { id: 'caption' } });
    expect((await playback).structuredContent).toMatchObject({ status: 'cancelled' });
    await expect(pet.locator('.pet-bubble')).toHaveCount(0);
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  } finally {
    await client.close();
  }
});

test('MCP question resolves from the real pet interface', async () => {
  const client = new Client({ name: 'desktop-e2e', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${connection.url}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
    }),
  );
  try {
    const pending = client.callTool({
      name: 'pet_execute',
      arguments: command('ask', [
        { action: 'ask', question: '现在继续吗？', options: ['继续', '稍后'], durationMs: 30000 },
      ]),
    });
    await pet.getByRole('button', { name: '继续', exact: true }).click();
    const result = await pending;
    expect(result.structuredContent).toMatchObject({
      status: 'completed',
      results: [{ outcome: 'completed', answer: '继续' }],
    });
    await expect(pet.locator('.pet-bubble')).toHaveCount(0);
  } finally {
    await client.close();
  }
});

test('an Agent can release a long ask, reconnect and collect its answer by id', async () => {
  const client = await connectMcp();
  const id = 'ask-reconnect';
  try {
    const initial = await client.callTool({
      name: 'pet_execute',
      arguments: {
        id,
        waitMs: 0,
        commands: [{ action: 'ask', question: '先看哪个？', options: ['连接', '形象'] }],
      },
    });
    expect(initial.structuredContent).toMatchObject({ id, status: 'running', completed: 0 });
  } finally {
    await client.close();
  }
  const reader = await connectMcp();
  try {
    const pending = reader.callTool({ name: 'pet_state', arguments: { id, waitMs: 5000 } });
    await pet.getByRole('button', { name: '形象', exact: true }).click();
    expect((await pending).structuredContent).toMatchObject({
      receipts: [{ id, status: 'completed', results: [{ outcome: 'completed', answer: '形象' }] }],
    });
    await expect(pet.locator('.pet-bubble')).toHaveCount(0);
  } finally {
    await reader.close();
  }
});

test('renderer crash produces uncertainty and recovers for new work', async () => {
  await request(
    '/v1/commands',
    command('crash', [{ action: 'say', text: 'Crash recovery test', durationMs: 30000 }]),
  );
  await expect(pet.getByText('Crash recovery test')).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes('view=pet'))
      ?.webContents.forcefullyCrashRenderer();
  });
  await expect
    .poll(async () => (await (await request('/v1/receipts/crash')).json()).status)
    .toBe('unknown');
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((window) => window.webContents.getURL().includes('view=pet'))
          ?.webContents.isCrashed(),
      ),
    )
    .toBe(false);
  await expect
    .poll(() =>
      app.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows().find((window) =>
          window.webContents.getURL().includes('view=pet'),
        )?.webContents;
        return contents
          ? contents.executeJavaScript('Boolean(document.querySelector(".pet-body"))')
          : false;
      }),
    )
    .toBe(true);
  await request(
    '/v1/commands',
    command('after-crash', [{ action: 'say', text: '恢复了', durationMs: 2000 }]),
  );
  await expect
    .poll(() =>
      app.evaluate(async ({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows().find((window) =>
          window.webContents.getURL().includes('view=pet'),
        )?.webContents;
        return contents
          ? contents.executeJavaScript('document.querySelector(".pet-bubble")?.textContent')
          : '';
      }),
    )
    .toContain('恢复了');
});

test('stdio MCP shares the running desktop instance', async () => {
  const client = new Client({ name: 'stdio-e2e', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/host/stdio.js'],
    env: { EMBODIED_URL: connection.url, EMBODIED_TOKEN: connection.token },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({
      name: 'pet_execute',
      arguments: command('stdio', [{ action: 'say', text: 'stdio 已接入', durationMs: 1000 }]),
    });
    expect(result.structuredContent).toMatchObject({ status: 'completed' });
    expect((await (await request('/v1/receipts/stdio')).json()).status).toBe('completed');
  } finally {
    await client.close();
  }
});

test('stdio accepts an address-only connection and releases its session on close', async () => {
  await openSettings();
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = async (value) => {
      Reflect.set(globalThis, 'gatewayAddress', value);
    };
  });
  await panel.evaluate(() => window.embodied.mcpAccess({ action: 'copy_local' }));
  const target = await app.evaluate(() => String(Reflect.get(globalThis, 'gatewayAddress')));
  const client = new Client({ name: 'stdio-direct', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['dist/host/stdio.js'],
    env: { EMBODIED_MCP_URL: target },
  });
  await client.connect(transport);
  try {
    expect(client.getInstructions()).toContain('pet_configure_connection');
    const reply = await client.callTool({
      name: 'pet_configure_desktop',
      arguments: { volume: 55 },
    });
    expect(reply.structuredContent).toMatchObject({ settings: { volume: 55 } });
    expect((await panel.evaluate(() => window.embodied.snapshot())).sound.volume).toBe(55);
    expect((await panel.evaluate(() => window.embodied.snapshot())).mcpAccess.localSessions).toBe(
      1,
    );
  } finally {
    await client.close();
  }
  await expect
    .poll(
      async () => (await panel.evaluate(() => window.embodied.snapshot())).mcpAccess.localSessions,
    )
    .toBe(0);
});

test('answers consecutive Agent questions in a compact panel while the pet stays hidden', async () => {
  await openSettings();
  await panel.keyboard.press('Control+1');
  const message = panel.getByLabel('输入消息');
  await message.fill('独立的聊天草稿');
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents.getURL().includes('view=pet')) win.hide();
      else win.setSize(360, 460);
    }
  });
  const client = await connectMcp();
  try {
    const ask = {
      action: 'ask',
      question: '要查看哪个部分？',
      options: ['查看对话', '调整形象', '稍后再说'],
    };
    const pending = client.callTool({
      name: 'pet_execute',
      arguments: { id: 'in-panel', commands: [ask, ask] },
    });
    const show = panel.getByRole('button', { name: '在面板回答提问' });
    const box = panel.getByRole('dialog', { name: '回答提问' });
    const entry = box.getByLabel('回答桌宠');
    await expect(show).toBeInViewport({ ratio: 0.98 });
    await expect(box).toHaveCount(0);
    await expect(message).toBeFocused();
    const first = (await panel.evaluate(() => window.embodied.snapshot())).question!.id;
    await show.click();
    await expect(entry).toBeFocused();
    await expect(entry).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() => box.locator('.pet-bubble').evaluate((el) => getComputedStyle(el).opacity))
      .toBe('1');
    await panel.screenshot({ path: 'test-results/panel-question.png', animations: 'disabled' });
    await entry.fill('留在本地的内容');
    await entry.press('Escape');
    await expect(box).toHaveCount(0);
    await expect(message).toHaveValue('独立的聊天草稿');
    await expect(pet.locator('.bubble-answer textarea')).toHaveValue('留在本地的内容');
    await show.click();
    await expect(entry).toHaveValue('留在本地的内容');
    await box.getByRole('button', { name: '调整形象' }).click();
    await expect
      .poll(async () => {
        const { question } = await panel.evaluate(() => window.embodied.snapshot());
        return !!question && question.id !== first;
      })
      .toBe(true);
    await show.click();
    await expect(entry).toHaveValue('');
    await expect(
      panel.evaluate((id) => window.embodied.respond({ id, answer: '过期' }), first),
    ).rejects.toThrow('这次提问已结束');
    await entry.fill('再回答一次');
    await entry.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(entry).toHaveValue('再回答一次');
    await entry.press('Enter');
    expect((await pending).structuredContent).toMatchObject({
      status: 'completed',
      results: [{ answer: '调整形象' }, { answer: '再回答一次' }],
    });
    await expect(show).toHaveCount(0);
    await expect(message).toHaveValue('独立的聊天草稿');
    expect((await pet.evaluate(() => window.embodied.companion())).visible).toBe(false);
    expect(await readFile(join(data, 'receipts.json'), 'utf8')).not.toContain('留在本地的内容');
  } finally {
    await client.close();
  }
});

test('shares an answer draft across surfaces, closes a cancelled question and clears on expiry', async () => {
  await openSettings();
  await panel.emulateMedia({ colorScheme: 'dark' });
  const ask = {
    action: 'ask',
    question: '我整理了一份清单，请看完再选择。\n'.repeat(38),
    options: ['可以', '稍后'],
  };
  await request('/v1/commands', command('cross-question', [ask]));
  const field = pet.getByLabel('回答桌宠');
  await field.fill('第一版');
  const show = panel.getByRole('button', { name: '在面板回答提问' });
  await show.click();
  const box = panel.getByRole('dialog', { name: '回答提问' });
  const entry = box.getByLabel('回答桌宠');
  await expect(entry).toHaveValue('第一版');
  await expect(box.getByRole('button', { name: '2 个选项' })).toBeVisible();
  await panel.screenshot({ path: 'test-results/panel-question-dark.png', animations: 'disabled' });
  await entry.fill('未提交的第二版');
  await expect(field).toHaveValue('未提交的第二版');
  await box.getByRole('button', { name: '取消提问', exact: true }).click();
  await box.getByRole('button', { name: '确认取消', exact: true }).click();
  await expect(field).toHaveCount(0);
  await expect(show).toHaveCount(0);
  await expect
    .poll(async () => (await (await request('/v1/receipts/cross-question')).json()).status)
    .toBe('cancelled');
  await request('/v1/commands', command('expires-question', [{ ...ask, durationMs: 3000 }]));
  await show.click();
  await expect(entry).toHaveValue('');
  await expect(box).toHaveCount(0);
  await expect(show).toHaveCount(0);
  await expect
    .poll(async () => (await (await request('/v1/receipts/expires-question')).json()).status)
    .toBe('failed');
});

test('declining a question never sends a draft or cancels independent queued work', async () => {
  const client = await connectMcp();
  try {
    const ask = { action: 'ask', question: '继续这组操作吗？', options: ['继续', '稍后'] };
    const pending = client.callTool({
      name: 'pet_execute',
      arguments: { id: 'dismiss-ask', commands: [ask, { action: 'say', text: '不该执行' }] },
    });
    const entry = pet.getByLabel('回答桌宠');
    await entry.fill('尚未提交的回复');
    await request('/v1/commands', command('next-question', [ask]));
    await entry.press('Escape');
    const confirm = pet.getByRole('button', { name: '确认取消', exact: true });
    await expect(confirm).toBeVisible();
    await expect(pet.getByRole('timer')).toBeVisible();
    await pet.screenshot({
      path: 'test-results/question-decline.png',
      clip: (await pet.locator('.pet-bubble').boundingBox())!,
    });
    await pet.getByRole('button', { name: '继续回答' }).click();
    await expect(entry).toBeFocused();
    await expect(entry).toHaveValue('尚未提交的回复');
    await pet.getByRole('button', { name: '取消提问', exact: true }).click();
    await confirm.click();
    const { structuredContent } = await pending;
    expect(structuredContent).toMatchObject({
      status: 'cancelled',
      completed: 0,
      results: [{ outcome: 'cancelled', detail: 'Question dismissed by user' }],
    });
    expect(JSON.stringify(structuredContent)).not.toContain('尚未提交');
    await expect(entry).toHaveValue('');
    await pet.getByRole('button', { name: '继续', exact: true }).click();
    await expect
      .poll(async () => await (await request('/v1/receipts/next-question')).json())
      .toMatchObject({ status: 'completed', results: [{ answer: '继续' }] });
    expect(await readFile(join(data, 'receipts.json'), 'utf8')).not.toContain('尚未提交');
  } finally {
    await client.close();
  }
});

test('questions keep the answer visible, jump to choices, and isolate identical prompts', async () => {
  const client = await connectMcp();
  try {
    const question = '我整理了这些要点，请看完再选择。\n'.repeat(42);
    const prompt = {
      action: 'ask',
      question,
      options: ['就这样', '请稍等', 'A'.repeat(100), '其他', '暂时不用'],
    };
    const pending = client.callTool({
      name: 'pet_execute',
      arguments: { id: 'long-prompt', commands: [prompt, prompt] },
    });
    const entry = pet.getByLabel('回答桌宠');
    const choices = pet.getByRole('button', { name: '5 个选项' });
    await expect(choices).toBeVisible();
    await expect(pet.getByRole('timer')).toContainText('秒');
    const bubble = pet.locator('.pet-bubble');
    expect((await bubble.boundingBox())!.height).toBeLessThan(380);
    await expect(entry).toBeInViewport({ ratio: 0.99 });
    await entry.fill('第一题的草稿');
    await entry.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(entry).toHaveValue('第一题的草稿');
    await choices.click();
    const yes = pet.getByRole('button', { name: '就这样' });
    await expect(yes).toBeFocused();
    await expect(yes).toBeInViewport();
    await yes.press('Enter');
    await expect(choices).toBeVisible();
    await expect(entry).toHaveValue('');
    await pet.locator('.pet-body').dblclick({ force: true });
    await expect(entry).toBeFocused();
    await entry.fill('第一行');
    await entry.press('Shift+Enter');
    await entry.pressSequentially('OK');
    await entry.press('Enter');
    expect((await pending).structuredContent).toMatchObject({
      status: 'completed',
      results: [{ answer: '就这样' }, { answer: '第一行\nOK' }],
    });
    await expect(bubble).toHaveCount(0);
  } finally {
    await client.close();
  }
});

test('wheel is steady during travel, respects keyboard navigation and reduced motion', async () => {
  const body = pet.locator('.pet-body');
  const menu = pet.getByRole('menu');
  const chat = pet.getByRole('menuitem', { name: '和桌宠聊天' });
  await pet.emulateMedia({ reducedMotion: 'no-preference' });
  await body.focus();
  await body.press('Shift+F10');
  await expect(chat).toBeFocused();
  await pet.keyboard.press('Shift+Tab');
  await expect(pet.getByRole('button', { name: '收起轮盘' })).toBeFocused();
  await pet.keyboard.press('Tab');
  await expect(chat).toBeFocused();
  await pet.keyboard.press('ArrowRight');
  await pet.keyboard.press('ArrowRight');
  await pet.keyboard.press('ArrowRight');
  await expect(pet.getByRole('menuitem', { name: '对话记录' })).toBeFocused();
  const point = await menu.boundingBox();
  const anchor = await body.boundingBox();
  await request(
    '/v1/commands',
    command('travel', [{ action: 'move', x: 0.05, y: 0.1, durationMs: 4000 }]),
  );
  await expect.poll(async () => (await body.boundingBox())!.x).toBeLessThan(anchor!.x - 40);
  expect(await menu.boundingBox()).toEqual(point);
  await pet.emulateMedia({ reducedMotion: 'reduce' });
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  expect((await body.boundingBox())!.x).toBeLessThan(anchor!.x * 0.2);
  expect((await (await request('/v1/receipts/travel')).json()).status).toEqual('running');
  await pet.getByRole('menuitem', { name: '停止当前动作' }).click();
  await expect(menu).toHaveCount(0);
  await expect
    .poll(async () => (await (await request('/v1/receipts/travel')).json()).status)
    .toBe('cancelled');
  await body.click({ force: true, button: 'right' });
  await expect(menu).toBeVisible();
  expect(
    await menu.evaluate(
      (node) =>
        node.getAnimations({ subtree: true }).filter((x) => x.playState === 'running').length,
    ),
  ).toBe(0);
  await pet.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('keeps questions within the screen at all movement boundaries', async () => {
  for (const [x, y] of [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ]) {
    await request(
      '/v1/commands',
      command(`edge-${x}-${y}`, [
        { action: 'move', x, y, durationMs: 100 },
        { action: 'ask', question: '边界验证'.repeat(100), options: ['继续'], durationMs: 30000 },
      ]),
    );
    await expect(pet.locator('.pet-bubble')).toBeVisible();
    expect(
      await pet.locator('.pet-bubble').evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return (
          rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
        );
      }),
    ).toBe(true);
    await request('/v1/cancel', { id: `edge-${x}-${y}` });
    await expect(pet.locator('.pet-bubble')).toHaveCount(0);
  }
});

test('touch preserves AI work, dragging takes over, and the utility panel stays on screen', async () => {
  await probePointer();
  await request(
    '/v1/commands',
    command('drag-takeover', [{ action: 'say', text: '拖动接管验证', durationMs: 30000 }]),
  );
  await expect(pet.getByText('拖动接管验证')).toBeVisible();
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'touch');
  expect((await (await request('/v1/receipts/drag-takeover')).json()).status).toBe('running');
  const box = await pet.locator('.pet-body').boundingBox();
  if (!box) throw new Error('Pet is not visible');
  await pet.mouse.move(box.x + 70, box.y + 70);
  await expectPointerAt(box.x + 70, box.y + 70, false);
  await pet.mouse.down();
  await expect(pet.locator('.pet-body')).toHaveClass(/pressed/);
  await expectCaptured(true);
  await pet.mouse.move(box.x - 90, box.y + 20, { steps: 10 });
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drop');
  await expect
    .poll(async () => (await (await request('/v1/receipts/drag-takeover')).json()).status)
    .toBe('cancelled');
  await openSettings();
  expect(
    await app.evaluate(({ BrowserWindow, screen }) => {
      const bounds = BrowserWindow.getAllWindows()
        .find((window) => !window.webContents.getURL().includes('view=pet'))!
        .getBounds();
      const area = screen.getDisplayMatching(bounds).workArea;
      return (
        bounds.x >= area.x &&
        bounds.y >= area.y &&
        bounds.x + bounds.width <= area.x + area.width &&
        bounds.y + bounds.height <= area.y + area.height
      );
    }),
  ).toBe(true);
  await panel.keyboard.press('Escape');
  await expect
    .poll(() =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((window) => !window.webContents.getURL().includes('view=pet'))
          ?.isVisible(),
      ),
    )
    .toBe(false);
});

test('native dragging switches work areas, reaches corners and keeps capture until release', async () => {
  await steadyModel();
  await probePointer();
  await pet.evaluate(() => {
    const trace: string[] = [];
    (window as unknown as { dragTrace: string[] }).dragTrace = trace;
    for (const type of ['blur', 'focus', 'pointercancel', 'lostpointercapture', 'pointerup'])
      window.addEventListener(type, (event) =>
        trace.push(`${type}:${'buttons' in event ? event.buttons : ''}`),
      );
  });
  const areas = await app.evaluate(({ BrowserWindow, screen }) => {
    const display = screen.getPrimaryDisplay();
    const area = display.workArea;
    const width = Math.floor(area.width * 0.45);
    const left = { ...area, width };
    const right = {
      x: area.x + width,
      y: area.y + 40,
      width: area.width - width,
      height: area.height - 40,
    };
    const state = globalThis as unknown as { dragCursor: { x: number; y: number } };
    state.dragCursor = { x: left.x + 100, y: left.y + 100 };
    screen.getCursorScreenPoint = () => state.dragCursor;
    screen.getDisplayNearestPoint = (point) => ({
      ...display,
      workArea: point.x >= right.x ? right : left,
    });
    const pet = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes('view=pet'),
    )!;
    pet.setBounds(left);
    pet.focus();
    return { left, right };
  });
  const tolerance = await pet.evaluate(() => Number(!Number.isInteger(devicePixelRatio)));
  await expect
    .poll(async () => Math.abs((await pet.evaluate(() => innerWidth)) - areas.left.width))
    .toBeLessThanOrEqual(tolerance);
  await expect
    .poll(() =>
      pet.locator('.pet-anchor').evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return Math.abs(rect.left - (innerWidth - rect.width) * 0.78) < 1;
      }),
    )
    .toBe(true);
  const body = pet.locator('.pet-body');
  const box = (await body.boundingBox())!;
  const setCursor = (point: { x: number; y: number }) =>
    app.evaluate((_electron, cursor) => {
      (globalThis as unknown as { dragCursor: { x: number; y: number } }).dragCursor = cursor;
    }, point);
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await setCursor({ x: areas.left.x + start.x, y: areas.left.y + start.y });
  await expect
    .poll(() =>
      app.evaluate(
        () => (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe.ignored,
      ),
    )
    .toBe(false);
  await pet.mouse.move(start.x, start.y);
  await pet.mouse.down();
  await expectCaptured(true);
  await pet.mouse.move(start.x + 10, start.y);
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
  for (const [area, bottomRight] of [
    [areas.right, true],
    [areas.left, false],
  ] as const) {
    await setCursor({
      x: area.x + (bottomRight ? area.width - 1 : 1),
      y: area.y + (bottomRight ? area.height - 1 : 1),
    });
    await expect
      .poll(() =>
        app.evaluate(({ BrowserWindow }, expected) => {
          const actual = BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().includes('view=pet'))!
            .getBounds();
          return Math.max(
            ...(['x', 'y', 'width', 'height'] as const).map((k) =>
              Math.abs(actual[k] - expected[k]),
            ),
          );
        }, area),
      )
      .toBeLessThanOrEqual(tolerance);
    await expect
      .poll(() =>
        (async () => {
          const rect = await visiblePetBounds();
          return (
            !!rect &&
            (bottomRight
              ? Math.abs(rect.x + rect.width - area.width) < 1 + tolerance &&
                Math.abs(rect.y + rect.height - area.height) < 1 + tolerance
              : Math.abs(rect.x) < 1 && Math.abs(rect.y) < 1)
          );
        })(),
      )
      .toBe(true);
    expect(
      await body.evaluate((element, end) => {
        const rect = element.getBoundingClientRect();
        return end
          ? rect.right > innerWidth && rect.bottom > innerHeight
          : rect.left < 0 && rect.top < 0;
      }, bottomRight),
    ).toBe(true);
    await expect(pet.locator('.pet-anchor'))
      .toHaveAttribute('data-behavior', 'drag')
      .catch(async (error) => {
        console.log(
          'Drag event trace:',
          await pet.evaluate(() => (window as unknown as { dragTrace: string[] }).dragTrace),
        );
        console.log(
          'Native focus:',
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().map((window) => ({
              focus: window.isFocused(),
              bounds: window.getBounds(),
            })),
          ),
        );
        throw error;
      });
  }
  await pet.mouse.up();
  await expectCaptured(false);
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drop');
  await expect
    .poll(async () => JSON.parse(await readFile(join(data, 'placement.json'), 'utf8')).point)
    .toMatchObject({ x: 0, y: 0 });
  await request(
    '/v1/commands',
    command('drag-edge-bubble', [{ action: 'say', text: '跨屏后气泡仍可见', durationMs: 2000 }]),
  );
  await expect(pet.getByText('跨屏后气泡仍可见')).toBeVisible();
  expect(
    await pet.locator('.pet-bubble').evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return (
        rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
      );
    }),
  ).toBe(true);
});

test('imports a sprite skin, changes scale and switches back without interrupting a task', async () => {
  const source = await mkdtemp(join(tmpdir(), 'embodied-skin-e2e-'));
  await copyFile('src/renderer/public/skins/anelf/idle.png', join(source, 'pet.png'));
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      version: 1,
      id: 'test-skin',
      name: '测试皮肤',
      animations: { idle: { file: 'pet.png', columns: 2, frames: 4, fps: 8 } },
    }),
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect(pet.getByAltText('测试皮肤')).toBeVisible();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model.status)
    .toBe('ready');
  const model = (await (await request('/v1/capabilities')).json()).model;
  await request(
    '/v1/commands',
    command('png-perform', [
      { action: 'perform', name: 'idle', revision: model.revision, durationMs: 300 },
    ]),
  );
  await expect
    .poll(async () => (await (await request('/v1/receipts/png-perform')).json()).status)
    .toBe('completed');
  await expect
    .poll(() =>
      pet.locator('.sprite-sheet').evaluate((element) => getComputedStyle(element).transform),
    )
    .not.toBe('matrix(1, 0, 0, 1, 0, 0)');
  await request(
    '/v1/commands',
    command('skin-live', [{ action: 'say', text: '换装时继续说话', durationMs: 30000 }]),
  );
  await expect(pet.getByText('换装时继续说话')).toBeVisible();
  await panel.getByRole('spinbutton', { name: '桌宠大小百分比' }).fill('150');
  await panel.getByRole('spinbutton', { name: '桌宠大小百分比' }).press('Enter');
  await expect
    .poll(() => pet.locator('.pet-body').evaluate((element) => element.clientWidth))
    .toBe(210);
  await panel.getByRole('button', { name: '移除皮肤', exact: true }).click();
  await expect(panel.getByRole('group', { name: '确认移除皮肤' })).toBeVisible();
  await panel.keyboard.press('Escape');
  await expect(panel.getByRole('group', { name: '确认移除皮肤' })).not.toBeVisible();
  await panel.getByRole('button', { name: '移除皮肤', exact: true }).click();
  await panel.getByRole('button', { name: '确认移除', exact: true }).click();
  await expect(pet.getByAltText('Anelf · 银蓝猫耳')).toBeVisible();
  expect((await (await request('/v1/receipts/skin-live')).json()).status).toBe('running');
  await request('/v1/cancel', { id: 'skin-live' });
  const saved = JSON.parse(await readFile(join(data, 'appearance.json'), 'utf8'));
  expect(saved).toEqual({ skinId: 'anelf', scale: 1.5 });
  await panel.screenshot({ path: 'test-results/appearance-panel.png' });
  await panel.getByRole('slider', { name: '桌宠大小' }).focus();
  await panel.keyboard.press('Home');
  await request(
    '/v1/commands',
    command('small-edge', [
      { action: 'move', x: 1, y: 1, durationMs: 100 },
      { action: 'emote', name: 'happy', durationMs: 10000 },
    ]),
  );
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'happy');
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  expect(
    await pet.locator('.pet-wheel').evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.right <= innerWidth && bounds.bottom <= innerHeight;
    }),
  ).toBe(true);
});

test('large action lists filter, preview in isolation and yield to agent commands', async () => {
  const source = await mkdtemp(join(tmpdir(), 'pet-library-preview-'));
  const name = '超长名称和动作试播'.repeat(6);
  await copyFile('src/renderer/public/skins/anelf/idle.png', join(source, 'pet.png'));
  const actions = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => [
      'action-' + i,
      {
        source: i % 2 ? 'animation' : 'pose',
        description: i === 59 ? '特别回应' : '试播动作 ' + i,
        durationMs: 15000,
      },
    ]),
  );
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      version: 2,
      id: 'action-preview',
      name,
      type: 'png',
      model: {
        animations: {
          pose: { file: 'pet.png', frames: 1 },
          animation: { file: 'pet.png', columns: 2, frames: 4, fps: 5 },
        },
      },
      actions,
      bindings: { idle: 'action-0' },
    }),
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.keyboard.press('Control+4');
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect(panel.locator('.appearance-hero h2')).toHaveText(name);
  await expect(panel.locator('.appearance-hero .model-status')).toHaveText('已就绪');
  await expect(panel.getByRole('slider', { name: '桌宠大小' })).toHaveCount(1);
  await expect(panel.locator('.behavior-settings')).toHaveCount(1);
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => !w.webContents.getURL().includes('view=pet'))!
      .setSize(360, 460),
  );
  const behavior = panel.locator('.behavior-settings > summary');
  await behavior.click();
  const filter = panel.getByLabel('筛选可选动作');
  const touch = panel.getByLabel('触摸动作', { exact: true });
  await expect(touch.locator('option')).toHaveCount(32);
  await panel.getByRole('button', { name: '下一组', exact: true }).click();
  await expect(touch.locator('option').last()).toHaveText('特别回应');
  await filter.fill('特别');
  await expect(touch.locator('option')).toHaveCount(3);
  await touch.selectOption(JSON.stringify('action-59'));
  await expect(touch).toHaveValue(JSON.stringify('action-59'));
  await filter.fill('不存在的词');
  await expect(touch).toHaveValue(JSON.stringify('action-59'));
  await filter.fill('');
  await expect(touch.locator('option')).toHaveCount(33);
  await touch.focus();
  await touch.evaluate((field) => field.scrollIntoView({ block: 'start' }));
  await panel.keyboard.press('Shift+Tab');
  await expect
    .poll(() =>
      panel.evaluate(() => {
        const field = document.activeElement!;
        const dock = document.querySelector('.preview-dock')!;
        return (
          field.closest('.behavior-settings') !== null &&
          field.getBoundingClientRect().top >= dock.getBoundingClientRect().bottom - 1
        );
      }),
    )
    .toBe(true);
  await panel.screenshot({ path: 'test-results/behavior-mappings.png' });
  await panel.getByRole('button', { name: '试播触摸', exact: true }).click();
  await expect(panel.locator('.appearance-hero')).toHaveAttribute('data-preview', 'touch');
  await expect(panel.locator('.appearance-hero')).toBeInViewport({ ratio: 0.95 });
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  await panel.getByRole('button', { name: '停止试播触摸' }).click();
  await panel.getByRole('button', { name: '恢复触摸默认设置' }).click();
  await expect(touch).toHaveValue('default');
  await behavior.click();
  await panel.locator('.model-actions summary').click();
  const rows = panel.locator('.model-action-list button[aria-pressed]');
  await expect(rows).toHaveCount(20);
  await panel.getByRole('button', { name: /显示更多/ }).click();
  await expect(rows).toHaveCount(40);
  await panel.getByLabel('动作类别').selectOption('animation');
  await panel.getByLabel('搜索动作').fill('特别');
  await expect(rows).toHaveCount(1);
  await panel.getByRole('button', { name: '预览 特别回应' }).click();
  const stop = panel.getByRole('button', { name: '停止预览', exact: true });
  await expect(stop).toBeVisible();
  await expect
    .poll(async () => (await panel.evaluate(() => window.embodied.snapshot())).receipts[0])
    .toMatchObject({ source: 'preview', status: 'running' });
  expect((await (await request('/v1/receipts')).json()).receipts).toEqual([]);
  await stop.click();
  await expect(stop).not.toBeVisible();
  await expect(rows).toBeEnabled();
  await rows.click();
  await expect(stop).toBeVisible();
  await request(
    '/v1/commands',
    command('agent-wins', [{ action: 'say', text: '正式任务优先', durationMs: 30000 }]),
  );
  await expect(pet.getByText('正式任务优先')).toBeVisible({ timeout: 4500 });
  await expect(stop).not.toBeVisible();
  await expect(rows).toBeDisabled();
  await panel.evaluate(() => window.embodied.stopPreview());
  expect((await (await request('/v1/receipts/agent-wins')).json()).status).toBe('running');
  await request('/v1/cancel', { id: 'agent-wins' });
  await expect(rows).toBeEnabled();
  await rows.click();
  await expect(stop).toBeVisible();
  await panel.keyboard.press('Control+2');
  await expect
    .poll(async () => (await panel.evaluate(() => window.embodied.snapshot())).receipts[0])
    .toMatchObject({ source: 'preview', status: 'cancelled' });
});

test('size slider previews on the pet, saves once on release and supports escape', async () => {
  await openSettings();
  await panel.keyboard.press('Control+4');
  await expect(panel.getByRole('slider', { name: '桌宠大小' })).toHaveCount(1);
  await panel.getByRole('button', { name: '设为 200%' }).click();
  const saved = async () => JSON.parse(await readFile(join(data, 'appearance.json'), 'utf8')).scale;
  await expect.poll(saved).toBe(2);
  const slider = panel.getByRole('slider', { name: '桌宠大小' });
  const box = (await slider.boundingBox())!;
  const move = (percent: number, steps = 1) =>
    panel.mouse.move(box.x + percent * box.width, box.y + box.height / 2, { steps });
  const width = () => pet.locator('.pet-body').evaluate((e) => e.clientWidth);
  await expect.poll(width).toBe(280);
  await move(0.2);
  await panel.mouse.down();
  await move(0.6, 18);
  await expect.poll(width).toBeGreaterThan(300);
  expect(await saved()).toBe(2);
  expect((await panel.evaluate(() => window.embodied.snapshot())).appearance.scale).toBe(2);
  const value = Number(await slider.inputValue()) / 100;
  await panel.mouse.up();
  await expect.poll(saved).toBe(value);
  await move(0.6);
  await panel.mouse.down();
  await move(0.1, 9);
  await expect.poll(width).toBeLessThan(250);
  await panel.keyboard.press('Escape');
  await move(0.16, 3);
  await panel.mouse.up();
  await expect(slider).toBeVisible();
  await expect.poll(width).toBeGreaterThan(300);
  await expect(slider).toHaveValue(String(Math.round(value * 100)));
  expect(await saved()).toBe(value);
  await slider.press('Home');
  await expect.poll(saved).toBe(0.25);
});

test('size controls allow precise large models and fit smaller screens without losing settings', async () => {
  await steadyModel();
  await probePointer();
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  const boundsBefore = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => !window.webContents.getURL().includes('view=pet'))!
      .getBounds(),
  );
  const input = panel.getByRole('spinbutton', { name: '桌宠大小百分比' });
  await input.fill('375');
  await input.press('Enter');
  await expect(panel.getByRole('slider', { name: '桌宠大小' })).toHaveValue('375');
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => !window.webContents.getURL().includes('view=pet'))!
        .getBounds(),
    ),
  ).toEqual(boundsBefore);
  await expect
    .poll(() => pet.locator('.pet-body').evaluate((element) => element.clientWidth))
    .toBeGreaterThan(210);
  await input.fill('0');
  await input.press('Enter');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  expect((await panel.evaluate(() => window.embodied.snapshot())).appearance.scale).toBe(3.75);
  await input.fill('1000');
  await input.press('Enter');
  await expect
    .poll(async () => (await panel.evaluate(() => window.embodied.snapshot())).appearance.scale)
    .toBe(10);
  expect(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => !window.webContents.getURL().includes('view=pet'))!
        .getBounds(),
    ),
  ).toEqual(boundsBefore);
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((window) =>
      window.webContents.getURL().includes('view=pet'),
    )!;
    window.setBounds({ width: 800, height: 600 });
  });
  await expect
    .poll(async () => (await panel.evaluate(() => window.embodied.snapshot())).petViewport)
    .toEqual({ width: 800, height: 600 });
  await expect(panel.getByText(/当前屏幕适配为/)).toBeVisible();
  const body = (await pet.locator('.pet-body').boundingBox())!;
  await pet.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
  await pet.mouse.down();
  await pet.mouse.move(body.x + body.width / 2 - 80, body.y + body.height / 2 - 30, { steps: 6 });
  await pet.mouse.up();
  await expect
    .poll(async () => {
      const r = await visiblePetBounds();
      const size = await pet.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      return (
        !!r &&
        r.x >= -1 &&
        r.y >= -1 &&
        r.x + r.width <= size.width + 1 &&
        r.y + r.height <= size.height + 1
      );
    })
    .toBe(true);
  await request(
    '/v1/commands',
    command('large-edge', [
      { action: 'move', x: 1, y: 1, durationMs: 100 },
      { action: 'ask', question: '放大后仍可回答', options: ['确认'], durationMs: 30000 },
    ]),
  );
  await expect(pet.getByRole('button', { name: '确认', exact: true })).toBeVisible();
  const bounds = await pet.evaluate(() =>
    ['.pet-bubble'].map((selector) => {
      const r = document.querySelector(selector)!.getBoundingClientRect();
      return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }),
  );
  expect(bounds).toEqual([true]);
  await expect
    .poll(async () => {
      const r = await visiblePetBounds();
      const size = await pet.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      return (
        !!r &&
        Math.abs(r.x + r.width - size.width) < 1 &&
        Math.abs(r.y + r.height - size.height) < 1
      );
    })
    .toBe(true);
  await pet.getByRole('button', { name: '确认', exact: true }).click();
  await expect
    .poll(async () => (await (await request('/v1/receipts/large-edge')).json()).status)
    .toBe('completed');
  expect(JSON.parse(await readFile(join(data, 'appearance.json'), 'utf8')).scale).toBe(10);
  await panel.getByRole('button', { name: '设为 300%' }).click();
  await expect(input).toHaveValue('300');
  await input.fill('300.1');
  await input.press('Enter');
  await expect(input).toHaveValue('300');
  await input.fill('0');
  await panel.getByRole('button', { name: '设为 300%' }).click();
  await expect(input).toHaveValue('300');
  await panel.locator('.detail-scroll').evaluate((element) => {
    element.scrollTop = 0;
  });
  await panel.screenshot({ path: 'test-results/appearance-size-controls.png' });
  await input.fill('25');
  await input.press('Enter');
  await request(
    '/v1/commands',
    command('minimum-edge', [{ action: 'move', x: 0, y: 0, durationMs: 100 }]),
  );
  await expect
    .poll(async () => (await (await request('/v1/receipts/minimum-edge')).json()).status)
    .toBe('completed');
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  expect(
    await pet.locator('.pet-wheel').evaluate((element) => {
      const r = element.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0;
    }),
  ).toBe(true);
});

test('packaged update interface shows download progress and a verified install action', async () => {
  test.skip(!process.env.EMBODIED_EXECUTABLE, 'Application updates require a packaged app');
  const payload = 'verified UI fixture';
  await app.evaluate(
    (_electron, fixture) => {
      const original = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url.endsWith('/repos/1292917512/Anelfbodied/releases/latest'))
          return new Response(
            JSON.stringify({
              tag_name: 'v9.0.0',
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: 'AnelfBodied-Setup-9.0.0-x64.exe',
                  browser_download_url:
                    'https://github.com/1292917512/Anelfbodied/releases/download/v9.0.0/AnelfBodied-Setup-9.0.0-x64.exe',
                  size: fixture.payload.length,
                  digest: `sha256:${fixture.digest}`,
                },
              ],
            }),
          );
        if (url.endsWith('AnelfBodied-Setup-9.0.0-x64.exe'))
          return new Response(
            new ReadableStream({
              start(controller) {
                const bytes = new TextEncoder().encode(fixture.payload);
                controller.enqueue(bytes.subarray(0, 4));
                Reflect.set(globalThis, 'completeTestDownload', () => {
                  controller.enqueue(bytes.subarray(4));
                  controller.close();
                });
              },
            }),
          );
        return original(input, init);
      };
    },
    { payload, digest: createHash('sha256').update(payload).digest('hex') },
  );
  await openSettings();
  await panel.getByText('应用与更新', { exact: true }).click();
  await panel.getByRole('button', { name: '检查更新', exact: true }).click();
  await panel.getByRole('button', { name: '下载更新', exact: true }).click();
  await expect(panel.getByRole('progressbar', { name: '更新下载进度' })).toBeVisible();
  await expect(panel.getByRole('progressbar', { name: '更新下载进度' })).toHaveAttribute(
    'aria-valuetext',
    /21% · 4 B \/ 19 B/,
  );
  await expect(panel.getByRole('button', { name: '取消下载' })).toBeEnabled();
  await expect(panel.getByRole('button', { name: '取消下载' })).toBeInViewport({ ratio: 1 });
  await panel.screenshot({ path: 'test-results/update-download.png' });
  await app.evaluate(() => Reflect.get(globalThis, 'completeTestDownload')());
  await expect(panel.getByRole('button', { name: '重启并升级', exact: true })).toBeEnabled();
  await expect(panel.getByText('安装包已下载，重启前会再次校验。')).toBeVisible();
  await panel.screenshot({ path: 'test-results/update-panel.png' });
});

for (const [index, scheme] of ['HTTP', 'HTTPS'].entries()) {
  test(`real Anelf ${scheme} translates skills, controls through MCP and replies with speech`, async () => {
    test.skip(
      !process.env.ANELF_FIXTURE,
      'Set ANELF_FIXTURE to an isolated channel fixture ready.json',
    );
    const fixture = JSON.parse(await readFile(process.env.ANELF_FIXTURE!, 'utf8')) as {
      urls: string[];
      token: string;
    };
    const fixtureDirectory = dirname(process.env.ANELF_FIXTURE!);
    await openSettings();
    if (index === 0) {
      await app.evaluate(({ clipboard }) => {
        clipboard.writeText = async (value) => {
          Reflect.set(globalThis, 'fixtureAddress', value);
        };
      });
      await panel.evaluate(() => window.embodied.mcpAccess({ action: 'copy_local' }));
      const directUrl = await app.evaluate(() => String(Reflect.get(globalThis, 'fixtureAddress')));
      await writeFile(join(fixtureDirectory, 'desktop.json'), JSON.stringify({ directUrl }));
      const client = new Client({ name: 'agent-first', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(directUrl)));
      try {
        const configured = await client.callTool({
          name: 'pet_configure_connection',
          arguments: { baseUrl: fixture.urls[index]!, token: fixture.token, connect: false },
        });
        expect(configured.isError).not.toBe(true);
        expect(configured.structuredContent).toMatchObject({ connection: { status: 'offline' } });
        await expect(panel.getByLabel('频道地址')).toHaveValue(fixture.urls[index]!);
      } finally {
        await client.close();
      }
    } else {
      await writeFile(join(fixtureDirectory, 'desktop.json'), JSON.stringify(connection));
      await panel.getByLabel('频道地址').fill(fixture.urls[index]!);
      await panel.getByLabel('API Token', { exact: true }).fill(fixture.token);
    }
    await panel.locator('.connection-advanced').evaluate((element) => {
      (element as HTMLDetailsElement).open = true;
    });
    await panel.getByLabel('技能名称', { exact: true }).fill(index ? '   ' : '');
    await panel.getByLabel('向 Agent 同步桌宠状态').check();
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(panel.locator('.connection')).toContainText('已连接');
    await expect(panel.locator('.context-state')).toHaveText('已同步');
    const settings = JSON.parse(await readFile(join(data, 'settings.json'), 'utf8'));
    expect(settings.connection.skillName).toBe('');
    await panel.screenshot({ path: `test-results/channel-skill-${scheme}.png` });
    await panel.getByRole('button', { name: '收起浮层' }).click();
    await pet.locator('.pet-body').dblclick({ force: true });
    await pet.getByRole('textbox', { name: '发送消息' }).fill('请向我提问');
    await pet.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect(pet.getByText('真实频道已连接，继续吗？')).toBeVisible();
    await pet.getByRole('button', { name: '继续', exact: true }).click();
    await expect(pet.getByText('回执已收到：继续', { exact: true })).toBeVisible();
    const evidence = JSON.parse(
      await readFile(join(fixtureDirectory, `evidence-${scheme.toLowerCase()}.json`), 'utf8'),
    );
    expect(evidence).toMatchObject({
      message: '[skill:anelfbodied-control]\n请向我提问',
      direct: index === 0,
      skill: 'anelfbodied-control',
      mcp: 'fixture-desktop',
      context_status: 'ready',
      receipt: { status: 'completed', results: [{ outcome: 'completed', answer: '继续' }] },
    });
    expect((await panel.evaluate(() => window.embodied.snapshot())).sound).toMatchObject({
      volume: 39,
      muted: true,
    });
  });
}

async function connectMcp() {
  const client = new Client({ name: 'connection-e2e', version: '1' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', connection.url), {
      requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
    }),
  );
  return client;
}

test('channel settings distinguish failure, handshake, synchronization and recovery', async () => {
  let stream: ServerResponse | undefined;
  let history: ServerResponse | undefined;
  const server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    if (path === '/api/chat/stream') stream = res;
    else if (path === '/api/sessions/history') history = res;
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  await new Promise<void>((resolve) => server.close(() => resolve()));
  try {
    await openSettings();
    await panel.getByLabel('频道地址').fill(`http://127.0.0.1:${address.port}`);
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(panel.locator('.connection')).toHaveText('频道连接失败');
    await expect(panel.getByRole('alert')).toContainText('服务未启动或端口不可达');
    await expect(panel.getByText('配置已保存', { exact: true })).toBeVisible();
    await expect(panel.getByRole('button', { name: '重试连接' })).toBeEnabled();
    const status = panel.locator('[aria-label="频道状态"]');
    await expect(status).toBeVisible();
    await panel.screenshot({ path: 'test-results/channel-failure.png' });

    await new Promise<void>((resolve) => server.listen(address.port, '127.0.0.1', resolve));
    await panel.getByRole('button', { name: '重试连接' }).click();
    await expect.poll(() => Boolean(stream)).toBe(true);
    await expect(panel.locator('.connection')).toHaveText('频道连接中');
    await expect(panel.getByRole('button', { name: '正在连接…' })).toBeDisabled();
    await expect(panel.getByRole('button', { name: '取消连接' })).toBeEnabled();
    await expect(panel.getByLabel('频道地址')).toBeDisabled();
    await expect(panel.getByRole('alert')).not.toBeVisible();
    stream!.writeHead(401).end();
    stream = undefined;
    await expect(panel.getByRole('alert')).toContainText('认证失败');
    await expect(panel.getByRole('button', { name: '重试连接' })).toBeEnabled();

    await panel.getByRole('button', { name: '重试连接' }).click();
    await expect.poll(() => Boolean(stream)).toBe(true);
    stream!.writeHead(200, { 'Content-Type': 'text/event-stream' });
    stream!.write(': connected\n\n');
    await expect.poll(() => Boolean(history)).toBe(true);
    await expect(panel.locator('.connection')).toHaveText('频道同步中');
    await expect(panel.getByRole('button', { name: '正在同步…' })).toBeDisabled();
    await expect(panel.locator('.configuration-conflict')).not.toBeVisible();
    await expect(status).toContainText('实时连接已建立');
    await panel.screenshot({ path: 'test-results/channel-syncing.png' });
    history!.setHeader('Content-Type', 'application/json');
    history!.end(JSON.stringify({ messages: [] }));
    await expect(panel.locator('.connection')).toHaveText('频道已连接');
    await expect(panel.getByRole('button', { name: '前往对话', exact: true })).toBeEnabled();
    await panel.getByRole('button', { name: '前往对话' }).click();
    await expect(panel.getByLabel('输入消息')).toBeFocused();
    await panel.keyboard.press('Control+3');
    await expect(panel.getByRole('alert')).not.toBeVisible();

    stream!.end();
    await expect(panel.locator('.connection')).toHaveText('频道重连中');
    await expect(status).toContainText('自动重试');
    await panel.getByRole('button', { name: '停止重连' }).click();
    await expect(panel.locator('.connection')).toHaveText('频道未连接');
    await expect(panel.getByRole('button', { name: '保存并连接' })).toBeEnabled();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('shares only opted-in pet context, follows interaction and clears it when sharing ends', async () => {
  let current = '';
  let enabled = false;
  let interrupted = false;
  let posts = 0;
  let deletes = 0;
  const writes: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/sessions/history') return void res.end('{"messages":[]}');
    if (url.pathname !== '/api/sessions/context') {
      posts++;
      return void res.writeHead(404).end();
    }
    if (interrupted) {
      interrupted = false;
      return void res.writeHead(503).end();
    }
    if (req.method === 'PUT') {
      let body = '';
      for await (const chunk of req) body += String(chunk);
      writes.push(body);
      current = JSON.parse(body).dynamic_context;
    } else if (req.method === 'DELETE') {
      deletes++;
      current = '';
    }
    res.end(
      JSON.stringify({
        status: 'ok',
        enabled,
        scope: 'user_http_api:desktop_pet#companion',
        dynamic_context: current,
        skills: [],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const client = await connectMcp();
  const read = () => JSON.parse(current.split('\n').at(-1) || '{}');
  try {
    await openSettings();
    const input = panel.getByLabel('向 Agent 同步桌宠状态');
    await expect(input).not.toBeChecked();
    const change = await client.callTool({
      name: 'pet_configure_connection',
      arguments: { shareContext: true, connect: false },
    });
    expect(change.isError).not.toBe(true);
    await expect(input).toBeChecked();
    await panel.getByLabel('频道地址').fill('http://127.0.0.1:' + address.port);
    await panel.getByLabel('API Token', { exact: true }).fill('test-channel-only');
    await input.check();
    const addressField = panel.getByLabel('频道地址');
    await addressField.fill('http://127.0.0.1:' + address.port + '/');
    await expect(input).toBeChecked();
    await addressField.fill('http://localhost:' + address.port);
    await expect(input).not.toBeChecked();
    await expect(panel.locator('.context-reset')).toBeVisible();
    await addressField.fill('http://127.0.0.1:' + address.port);
    await panel.getByLabel('API Token', { exact: true }).fill('test-channel-only');
    await input.check();
    await expect(panel.locator('.context-reset')).toHaveCount(0);
    await panel.getByRole('button', { name: '保存并连接' }).click();
    const retry = panel.getByRole('button', { name: '重试同步' });
    await expect(retry).toBeVisible();
    expect(writes).toHaveLength(0);
    enabled = interrupted = true;
    await retry.click();
    await expect(panel.locator('.context-state')).toContainText('正在重试');
    await expect(panel.locator('.context-state')).toHaveText('已同步');
    await expect(retry).toHaveCount(0);
    await expect
      .poll(read)
      .toMatchObject({ visible: true, activity: 'idle', model: { type: 'png', status: 'ready' } });
    const original = read().model.revision;
    await expect(panel.getByRole('button', { name: '断开', exact: true })).toBeInViewport({
      ratio: 1,
    });
    const height = await panel.evaluate(() => innerHeight);
    if (height >= 600)
      await expect(panel.getByRole('button', { name: '检查接入' })).toBeInViewport({ ratio: 1 });
    await panel.screenshot({ path: 'test-results/context-online.png' });
    expect(
      (await client.callTool({ name: 'pet_connection_state' })).structuredContent,
    ).toMatchObject({
      connection: { context: 'synced' },
      settings: { shareContext: true },
    });
    await panel.getByRole('button', { name: '收起浮层' }).click();
    await pet.locator('.pet-body').click({ force: true });
    await pet.getByRole('menuitem', { name: '摸摸桌宠' }).click();
    await expect.poll(read).toMatchObject({ recent: 'touch' });
    const answer = client.callTool({
      name: 'pet_execute',
      arguments: command('context-ask', [
        { action: 'ask', question: '仅在桌宠内显示的问题', options: ['隐私答案'] },
      ]),
    });
    await expect.poll(read).toMatchObject({ activity: 'ask' });
    await pet.getByRole('button', { name: '隐私答案' }).click();
    expect((await answer).structuredContent).toMatchObject({ results: [{ answer: '隐私答案' }] });
    await expect.poll(read).toMatchObject({ activity: 'idle' });
    await pet.reload();
    await expect.poll(() => read().model?.revision).not.toBe(original);
    await expect.poll(read).toMatchObject({ model: { status: 'ready' } });
    expect(read().model.revision).toBe(
      (await (await request('/v1/capabilities')).json()).model.revision,
    );
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('view=pet'))!
        .hide(),
    );
    await expect.poll(read).toMatchObject({ visible: false });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.webContents.getURL().includes('view=pet'))!
        .showInactive(),
    );
    await expect.poll(read).toMatchObject({ visible: true });
    await openSettings();
    await input.uncheck();
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect.poll(() => deletes).toBe(1);
    await expect(panel.locator('.connection')).toHaveText('频道已连接');
    expect(current).toBe('');
    expect(posts).toBe(0);
    expect(writes.join('')).not.toMatch(/隐私答案|仅在桌宠|test-channel-only|skills|context-ask/);
    expect(writes.join('')).not.toContain(connection.token);
  } finally {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('checks the active Anelf skill through the SDK and real local MCP without setup or chat', async () => {
  const client = await connectMcp();
  const calls: string[] = [];
  const payloads: string[] = [];
  let active = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/sessions/history') {
      res.end(JSON.stringify({ messages: [] }));
      return;
    }
    calls.push(url.pathname + url.search);
    if (url.pathname === '/api/sdk/tools') {
      const names =
        url.searchParams.get('group') === 'skills'
          ? ['get_skill']
          : (await client.listTools()).tools.map((item) => item.name);
      res.end(
        JSON.stringify({ status: 'ok', tools: names.map((name) => ({ function: { name } })) }),
      );
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    payloads.push(raw);
    const body = JSON.parse(raw);
    const name = 'Desktop';
    const result =
      url.pathname === '/api/sdk/tools/get_skill'
        ? {
            name: body.arguments.name,
            ok: true,
            state: 'active',
            content: 'PRIVATE SKILL BODY',
            mcp_servers: [name],
            mcp_status: [
              {
                name,
                configured: true,
                enabled: true,
                connected: true,
                activation: active ? 'active' : 'sleeping',
              },
            ],
          }
        : url.pathname === '/api/sdk/tools/pet_capabilities'
          ? (await client.callTool({ name: 'pet_capabilities', arguments: {} })).structuredContent
          : { error: 'unexpected action' };
    res.end(JSON.stringify({ status: 'ok', result, request_id: body.request_id }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  try {
    await openSettings();
    const input = panel.getByLabel('频道地址');
    await input.fill('127.0.0.1:8091');
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByRole('alert')).toContainText('完整的频道地址');
    await input.fill('http://127.0.0.1:' + address.port);
    await panel.getByRole('button', { name: '保存并连接' }).click();
    const inspect = panel.getByRole('button', { name: '检查接入' });
    await expect(inspect).toBeEnabled();
    expect(calls).toEqual([]);
    await inspect.click();
    const result = panel.locator('.access-result');
    await expect(result).toHaveAttribute('data-status', 'inactive');
    await expect(result).toContainText('activate_tool_group');
    active = true;
    await inspect.click();
    await expect(result).toHaveAttribute('data-status', 'ready');
    await expect(result).toContainText('本机模型');
    const time = await result.locator('time').getAttribute('datetime');
    expect(time).toBeTruthy();
    const once = panel.getByLabel('仅本次安装附带桌宠控制 Token');
    await once.check();
    await panel.keyboard.press('Control+2');
    await panel.keyboard.press('Control+3');
    await expect(once).not.toBeChecked();
    await expect(result).toHaveAttribute('data-status', 'ready');
    await expect(result.locator('time')).toHaveAttribute('datetime', time!);
    await expect(result).toBeInViewport();
    expect(calls).toHaveLength(8);
    await panel.screenshot({ path: 'test-results/channel-verified.png' });
    const report = await client.callTool({ name: 'pet_connection_check', arguments: {} });
    expect(report.structuredContent).toMatchObject({
      status: 'ready',
      server: 'Desktop',
      tools: { pet_execute: 'pet_execute' },
    });
    expect(JSON.stringify(report)).not.toContain('PRIVATE SKILL BODY');
    const { tools } = report.structuredContent as AccessReport;
    if (!tools) throw new Error('Missing discovered tool names');
    const capabilities = await client.callTool({ name: tools.pet_capabilities, arguments: {} });
    const { batchTemplate: template } = capabilities.structuredContent as {
      batchTemplate: { id: string };
    };
    const option = '资料/' + 'A'.repeat(86);
    const batch = {
      ...template,
      commands: [{ action: 'ask', question: '请选择下一项', options: [option, '稍后再看'] }],
    };
    const answer = client.callTool({ name: tools.pet_execute, arguments: batch });
    const choice = pet.getByRole('button', { name: option });
    await expect(choice).toBeVisible();
    expect(
      await pet.locator('.pet-bubble').evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    await choice.click();
    expect((await answer).structuredContent).toMatchObject({
      id: template.id,
      status: 'completed',
      results: [{ outcome: 'completed', answer: option }],
    });
    const state = await client.callTool({ name: tools.pet_state, arguments: { id: template.id } });
    expect(state.structuredContent).toMatchObject({
      receipts: [{ id: template.id, status: 'completed' }],
    });
    expect(payloads.join('')).not.toContain(connection.token);
    expect(calls).toEqual(
      Array(3)
        .fill([
          '/api/sdk/tools?group=skills',
          '/api/sdk/tools/get_skill',
          '/api/sdk/tools?group=mcp%3ADesktop',
          '/api/sdk/tools/pet_capabilities',
        ])
        .flat(),
    );
    await input.fill('https://changed.example');
    await expect(inspect).toBeDisabled();
    await expect(result).not.toBeVisible();
  } finally {
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('panel and wheel follow light and dark mode without obscuring the desktop', async () => {
  await openSettings();
  const contrast = (page: Page, selector: string, placeholder = false) =>
    page.locator(selector).evaluate((element, placeholder) => {
      const luminance = (value: string) => {
        const [r, g, b, alpha = 1] = (value.match(/[\d.]+/g) ?? []).map(Number);
        if (alpha !== 1) throw Error('Expected an opaque control');
        const linear = (v: number) => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
        return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
      };
      const a = luminance(getComputedStyle(element, placeholder ? '::placeholder' : null).color);
      const b = luminance(getComputedStyle(element).backgroundColor);
      return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), dark: b < a };
    }, placeholder);
  for (const colorScheme of ['dark', 'light'] as const) {
    await panel.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await expect
      .poll(async () => (await contrast(panel, '[aria-label="频道地址"]')).dark)
      .toBe(colorScheme === 'dark');
    expect((await contrast(panel, '[aria-label="API Token"]', true)).ratio).toBeGreaterThanOrEqual(
      4.5,
    );
    expect((await contrast(panel, '.connection-submit')).ratio).toBeGreaterThanOrEqual(4.5);
  }
  await panel.keyboard.press('Escape');
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  for (const colorScheme of ['dark', 'light'] as const) {
    await pet.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await expect
      .poll(async () => (await contrast(pet, '.wheel-chat')).dark)
      .toBe(colorScheme === 'light');
    expect((await contrast(pet, '.wheel-chat')).ratio).toBeGreaterThanOrEqual(4.5);
    await expect(pet.locator('body')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  }
});

test('the in-app guide restores input focus, respects modal keys and opens pages without losing work', async () => {
  await openSettings();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((w) => !w.webContents.getURL().includes('view=pet'))!
      .setSize(360, 460);
  });
  await panel.keyboard.press('Control+1');
  const draft = panel.getByLabel('输入消息');
  await draft.fill('我想先知道怎么操作');
  await draft.press('F1');
  const guide = panel.getByRole('dialog', { name: '操作指南' });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('button', { name: '关闭操作指南' })).toBeFocused();
  await panel.keyboard.press('Control+f');
  await expect(panel.locator('.conversation-tools input')).toHaveCount(0);
  await panel.keyboard.press('Control+4');
  await expect(guide).toBeVisible();
  await expect(guide.getByText('形象', { exact: true })).toBeInViewport();
  await panel.screenshot({ path: 'test-results/panel-guide.png' });
  await panel.keyboard.press('Escape');
  await expect(guide).not.toBeVisible();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue('我想先知道怎么操作');
  const open = panel.getByRole('button', { name: '操作指南', exact: true });
  await open.click();
  await guide.getByRole('button', { name: /回执/ }).click();
  await expect(guide).not.toBeVisible();
  await expect(panel.getByRole('heading', { name: '执行回执' })).toHaveCount(1);
  await panel.keyboard.press('Control+1');
  await expect(draft).toHaveValue('我想先知道怎么操作');
  await open.click();
  await panel.keyboard.press('F1');
  await expect(guide).not.toBeVisible();
  await expect(open).toBeFocused();
});

test('compact panel keeps edits, switches by shortcut and clears exposed credentials', async () => {
  await openSettings();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => !w.webContents.getURL().includes('view=pet'))!
      .setSize(360, 460),
  );
  await expect(panel.getByRole('button', { name: '保存并连接' })).toBeInViewport({ ratio: 0.99 });
  const advanced = panel.locator('.connection-advanced > summary');
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  await advanced.click();
  await advanced.evaluate((element) => {
    element.closest('.detail-scroll')!.scrollTop = 0;
    element.focus({ preventScroll: true });
  });
  for (const label of ['用户标识', '会话标识']) {
    await panel.keyboard.press('Tab');
    const field = panel.getByLabel(label);
    await expect(field).toBeFocused();
    await expect
      .poll(() =>
        field.evaluate((node) => {
          const { x, y, width, height } = node.getBoundingClientRect();
          return document.elementFromPoint(x + width / 2, y + height - 1) === node;
        }),
      )
      .toBe(true);
  }
  await advanced.click();
  await panel.emulateMedia({ reducedMotion: 'no-preference' });
  await panel.getByLabel('频道地址').fill('http://127.0.0.1:8099');
  await panel.getByLabel('API Token').fill('unsaved-example');
  await panel.keyboard.press('Control+1');
  await expect(panel.locator('nav [aria-current=page]')).toHaveText('对话');
  const editor = panel.getByLabel('输入消息');
  await editor.fill('切到另一个页面也不要丢');
  await editor.press('Shift+Enter');
  await expect(editor).toHaveValue('切到另一个页面也不要丢\n');
  await panel.getByRole('button', { name: '去连接' }).click();
  await expect(panel.getByLabel('频道地址')).toHaveValue('http://127.0.0.1:8099');
  await expect(panel.getByLabel('API Token')).toHaveValue('unsaved-example');
  await panel.getByRole('button', { name: 'MCP 接入' }).click();
  const details = panel.locator('.mcp-details summary');
  await details.click();
  await panel.getByRole('button', { name: '显示', exact: true }).click();
  const token = panel.getByLabel('控制 Token', { exact: true });
  await expect(token).toHaveAttribute('type', 'text');
  expect(
    await token.evaluate((element) => (element as HTMLInputElement).value.length),
  ).toBeGreaterThan(0);
  await details.click();
  await details.click();
  await expect(token).toHaveAttribute('type', 'password');
  await expect(token).toHaveValue('');
  expect(await panel.evaluate(async () => 'apiToken' in (await window.embodied.snapshot()))).toBe(
    false,
  );
  expect(
    await pet.evaluate(async () =>
      window.embodied.revealMcpToken().then(
        () => false,
        () => true,
      ),
    ),
  ).toBe(true);
  await panel.keyboard.press('Control+1');
  await expect(editor).toHaveValue('切到另一个页面也不要丢\n');
  await panel.evaluate(() => window.embodied.configure({ connect: false, skillName: 'pet-x' }));
  await expect(editor).toHaveValue('切到另一个页面也不要丢\n');
  await panel.keyboard.press('Control+3');
  await panel.getByRole('button', { name: 'MCP 接入' }).click();
  await details.click();
  await expect(token).toHaveAttribute('type', 'password');
  await panel.evaluate(() =>
    window.embodied.configure({ connect: false, sessionId: 'new-target' }),
  );
  await panel.keyboard.press('Control+1');
  await expect(editor).toHaveValue('');
  await panel.emulateMedia({ reducedMotion: 'reduce' });
  await panel.keyboard.press('Control+4');
  await expect(panel.locator('.appearance-view')).toBeVisible();
  await expect
    .poll(() =>
      panel.evaluate(
        () => document.getAnimations().filter((a) => a.playState === 'running').length,
      ),
    )
    .toBe(0);
});

test('keeps drafts on preflight cancellation and edits during delayed acceptance', async () => {
  let streams = 0;
  let stream: ServerResponse | undefined;
  const posts: ServerResponse[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      if (url.searchParams.has('message_id')) {
        stream = res;
        if (++streams === 1) return;
        res.setHeader('X-Anelf-Stream-Scope', 'message');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':connected\n\n');
    } else if (url.pathname === '/api/chat') {
      req.resume();
      posts.push(res);
    } else res.end('{"messages":[]}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing port');
    await openSettings();
    await panel.evaluate(
      (baseUrl) => window.embodied.configure({ baseUrl }),
      'http://127.0.0.1:' + address.port,
    );
    await panel.keyboard.press('Control+1');
    const editor = panel.getByLabel('输入消息');
    const text = '这是特意重复的同一句';
    await editor.fill(text);
    await editor.press('Enter');
    await expect.poll(() => streams).toBe(1);
    await panel.getByRole('button', { name: '停止本轮回复' }).click();
    const send = panel.getByRole('button', { name: '发送消息', exact: true });
    await expect(send).toBeEnabled();
    await expect(editor).toHaveValue(text);
    expect(posts).toHaveLength(0);
    await editor.press('Enter');
    await expect.poll(() => posts.length).toBe(1);
    await editor.fill('');
    await editor.fill(text);
    await editor.blur();
    posts[0]!.end('{"status":"accepted"}');
    stream!.write('data: {"type":"turn_end","reason":"completed"}\n\n');
    await expect(send).toBeEnabled();
    await expect(editor).toHaveValue(text);
    await editor.press('Enter');
    await expect.poll(() => posts.length).toBe(2);
    posts[1]!.end('{"status":"accepted"}');
    await expect(editor).toHaveValue('');
    stream!.write('data: {"type":"turn_end","reason":"completed"}\n\n');
    await expect(send).toBeDisabled();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function withChatHistory(
  messages: { role: string; content: string }[],
  testBody: (emit: (data: object) => void) => Promise<void>,
) {
  let stream: ServerResponse | undefined;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':connected\n\n');
    } else if (url.pathname === '/api/sessions/history') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ messages: messages.map((line, i) => ({ ...line, id: i + 1 })) }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Missing port');
    await openSettings();
    await panel.evaluate(
      (baseUrl) => window.embodied.configure({ baseUrl }),
      'http://127.0.0.1:' + addr.port,
    );
    await panel.keyboard.press('Control+1');
    await expect(panel.locator('.history-view .message')).toHaveCount(messages.length);
    await testBody((data) => stream!.write('data: ' + JSON.stringify(data) + '\n\n'));
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('renders text-only replies, searches source markup and copies an exact code block', async () => {
  const code =
    'const names = ["小满", "星河"]\r\nfor (const name of names) {\r\n  console.log(name)\r\n}';
  const reply = [
    '## 打个招呼',
    '先用 **循环** 遍历 `names`，再输出名字。',
    '```js',
    code,
    '```',
    '一行一个，缩进会保留。',
  ].join('\r\n');
  await withChatHistory(
    [
      { role: 'user', content: '**示例**里的代码能单独复制吗？' },
      {
        role: 'assistant',
        content:
          '<img src="bad"> [图像](https://example.invalid)\n~~~\n' + 'x'.repeat(430) + '\n~~~',
      },
      { role: 'assistant', content: reply },
    ],
    async () => {
      await app.evaluate(({ BrowserWindow, clipboard }) => {
        BrowserWindow.getAllWindows()
          .find((w) => !w.webContents.getURL().includes('view=pet'))!
          .setSize(360, 540);
        clipboard.writeText = async (value) => {
          Reflect.set(globalThis, 'replyCopy', value);
        };
      });
      const copied = () => app.evaluate(() => Reflect.get(globalThis, 'replyCopy'));
      await expect(panel.locator('.message.user p')).toContainText('**示例**');
      await expect(panel.locator('.message img,.message a')).toHaveCount(0);
      await expect
        .poll(() => panel.locator('.history-scroll').evaluate((e) => e.scrollWidth - e.clientWidth))
        .toBeLessThan(2);
      const answer = panel.locator('.message.assistant').last();
      await expect(answer.locator('pre code')).toHaveText(code);
      await expect(answer.locator('strong').last()).toHaveText('循环');
      await panel.screenshot({ path: 'test-results/chat-code.png' });
      await answer.getByRole('button', { name: '复制代码' }).click();
      await expect.poll(copied).toBe(code);
      await answer.getByRole('button', { name: '复制消息' }).click();
      await expect.poll(copied).toBe(reply);
      await answer.getByRole('button', { name: '查看原文' }).click();
      await expect(answer.locator('p')).toHaveText(reply);
      await answer.getByRole('button', { name: '恢复排版' }).click();
      await panel.keyboard.press('Control+f');
      const find = panel.getByLabel('搜索当前对话');
      await find.fill('NAMES');
      await expect(answer.locator('mark')).toHaveCount(3);
      await expect(answer.locator('pre mark')).toHaveCount(2);
      await find.fill('```js');
      await expect(answer.locator('p mark')).toHaveText('```js');
      await find.fill('log(');
      await find.press('Enter');
      await expect(answer.locator('pre mark')).toBeInViewport();
      await expect(answer.locator('pre mark')).toHaveText('log(');
    },
  );
});

test('history keeps a reading anchor and the selected search hit as older messages roll off', async () => {
  const messages = Array.from({ length: 100 }, (_, i) => ({
    role: 'assistant',
    content: '摘录第 ' + i + ' 条\n' + '和桌宠一起整理聊天记录。'.repeat((i % 6) + 1),
  }));
  await withChatHistory(messages, async (emit) => {
    const row = panel.locator('.message p').filter({ hasText: '摘录第 30 条' });
    const position = () =>
      row.evaluate(
        (e) =>
          e.getBoundingClientRect().top - e.closest('.history-scroll')!.getBoundingClientRect().top,
      );
    await row.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    const latest = panel.getByRole('button', { name: '回到最新' });
    await expect(latest).toBeVisible();
    const top = await position();
    const reply = async (id: number) => {
      const content = '追加第 ' + id + ' 条';
      emit({ type: 'reply', turn_id: 'incoming-' + id, content });
      await expect
        .poll(() =>
          panel.evaluate(
            async () => (await window.embodied.snapshot()).connection.messages.at(-1)?.text,
          ),
        )
        .toBe(content);
    };
    await panel.keyboard.press('Control+2');
    await reply(100);
    await panel.keyboard.press('Control+1');
    await expect(panel.getByText('追加第 100 条', { exact: true })).toHaveCount(1);
    const atAnchor = () =>
      expect.poll(async () => Math.abs((await position()) - top)).toBeLessThanOrEqual(1);
    await atAnchor();
    await reply(101);
    await expect(panel.getByText('追加第 101 条', { exact: true })).toHaveCount(1);
    await atAnchor();
    await panel.keyboard.press('Control+f');
    const find = panel.getByLabel('搜索当前对话');
    await find.fill('摘录');
    await find.press('ArrowDown');
    const current = panel.locator('.message[aria-current] p');
    await expect(current).toContainText('摘录第 3 条');
    await reply(102);
    await expect(panel.locator('.message')).toHaveCount(97);
    await expect(current).toContainText('摘录第 3 条');
    await find.press('Escape');
    await atAnchor();
    await latest.click();
    await expect(panel.getByText('追加第 102 条', { exact: true })).toBeInViewport();
  });
});

test('short code replies in the pet bubble open their exact source without changing the draft', async () => {
  const rows = [{ role: 'user', content: '写一个小例子' }];
  await withChatHistory(rows, async (emit) => {
    await panel.getByLabel('输入消息').fill('待会再发');
    await panel.getByRole('button', { name: '收起浮层' }).click();
    const sample = 'console.log("你好，桌宠")';
    const content = '**试一下**这行代码。\n```js\n' + sample + '\n```';
    emit({ type: 'reply', turn_id: 'code-sample', content });
    await expect(pet.locator('.bubble-code')).toHaveText(sample);
    await expect(pet.locator('.bubble-text strong')).toHaveText('试一下');
    rows.push({ role: 'assistant', content }, { role: 'user', content: '后续问题' });
    emit({ type: 'resync' });
    await expect
      .poll(() =>
        panel.evaluate(
          async () => (await window.embodied.snapshot()).connection.messages.at(-1)?.id,
        ),
      )
      .toBe('history-3');
    await pet.getByRole('button', { name: '在对话中查看代码' }).click();
    await expect(pet.locator('.bubble-code')).toHaveCount(0);
    await expect(panel.locator('.message[aria-current] pre code')).toHaveText(sample);
    await expect(panel.getByLabel('输入消息')).toHaveValue('待会再发');
    await expect(panel.getByRole('button', { name: '复制代码' })).toBeInViewport();
    await panel.getByRole('button', { name: '收起浮层' }).click();
    emit({ type: 'reply', turn_id: 'same-words', content });
    await expect(pet.locator('.bubble-code')).toHaveText(sample);
    await pet.getByRole('button', { name: '在对话中查看代码' }).click();
    await expect(pet.locator('.bubble-text')).toHaveCount(0);
    await request(
      '/v1/commands',
      command('reply-fake', [{ action: 'say', text: content, durationMs: 5000 }]),
    );
    await expect(pet.locator('.bubble-text')).toHaveText(content);
    await expect(pet.locator('.bubble-code, .bubble-history')).toHaveCount(0);
    await request('/v1/cancel', { id: 'reply-fake' });
  });
});

test('long drafts expand without moving a selection or losing the last line after resize', async () => {
  await openSettings();
  const resize = (height: number) =>
    app.evaluate(({ BrowserWindow }, h) => {
      BrowserWindow.getAllWindows()
        .find((w) => !w.webContents.getURL().includes('view=pet'))!
        .setSize(360, h);
    }, height);
  await resize(650);
  await panel.keyboard.press('Control+1');
  const draft = panel.getByLabel('输入消息');
  const value = Array.from({ length: 24 }, (_, i) => '需要核对的第 ' + (i + 1) + ' 行').join('\n');
  await draft.fill(value);
  await draft.press('Control+End');
  const gap = () =>
    draft.evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
  await expect.poll(gap).toBeLessThan(2);
  const tallHeight = await draft.evaluate((node) => node.clientHeight);
  await resize(460);
  await expect.poll(() => draft.evaluate((node) => node.clientHeight)).toBeLessThan(tallHeight);
  await expect.poll(gap).toBeLessThan(2);
  const initial = (await draft.boundingBox())!.height;
  await draft.evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(5, 12));
  const selected = () =>
    draft.evaluate((node) => {
      const field = node as HTMLTextAreaElement;
      return [field.selectionStart, field.selectionEnd];
    });
  await panel.getByRole('button', { name: '展开编辑' }).click();
  await expect(draft).toBeFocused();
  await expect.poll(selected).toEqual([5, 12]);
  expect((await draft.boundingBox())!.height).toBeGreaterThan(initial * 1.5);
  const collapse = panel.getByRole('button', { name: '收起编辑' });
  await expect(collapse).toBeInViewport({ ratio: 1 });
  await draft.dispatchEvent('keydown', { key: 'Escape', isComposing: true });
  await expect(collapse).toBeVisible();
  await draft.press('Escape');
  await expect(collapse).toHaveCount(0);
  await expect(draft).toHaveValue(value);
  expect(await selected()).toEqual([5, 12]);
  await draft.press('Control+End');
  await draft.evaluate(async (node) => {
    node.scrollTop = 23;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await resize(580);
  await expect.poll(() => draft.evaluate((node) => node.clientHeight)).toBeGreaterThan(initial);
  await expect.poll(() => draft.evaluate((node) => Math.abs(node.scrollTop - 23))).toBeLessThan(1);
  await draft.fill('短消息');
  await expect(panel.getByRole('button', { name: '展开编辑' })).toHaveCount(0);
});

test('panel composes, searches, copies and stops only the current channel reply', async () => {
  let live: ServerResponse | undefined;
  const messages: string[] = [];
  const stops: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      if (url.searchParams.has('message_id')) {
        live = res;
        res.setHeader('X-Anelf-Stream-Scope', 'message');
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(':connected\n\n');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/sessions/history') {
      res.end(
        JSON.stringify({
          messages: Array.from({ length: 30 }, (_, i) => ({
            id: i + 1,
            role: 'assistant',
            content: '旧消息 ' + i,
          })),
        }),
      );
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += String(chunk);
    if (url.pathname === '/api/chat') {
      messages.push(JSON.parse(raw).message);
      res.end('{"status":"accepted"}');
    } else if (url.pathname === '/api/sessions/control') {
      stops.push(JSON.parse(raw));
      res.end('{"status":"idle"}');
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Missing port');
  try {
    await openSettings();
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async (value) => {
        Reflect.set(globalThis, 'copiedLine', value);
      };
    });
    await panel.evaluate(
      (baseUrl) => window.embodied.configure({ baseUrl }),
      'http://127.0.0.1:' + addr.port,
    );
    await panel.keyboard.press('Control+1');
    const input = panel.getByLabel('输入消息');
    const history = panel.locator('.history-scroll');
    await panel.evaluate(() => {
      const counts = { full: 0, additions: 0 };
      Reflect.set(window, 'historyChanges', counts);
      window.embodied.onState(({ connection }) => {
        if (connection?.messages) counts.full++;
        if (connection?.append) counts.additions++;
      });
    });
    const bottom = () => history.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop < 2);
    await expect.poll(bottom).toBe(true);
    const search = panel.getByLabel('搜索当前对话');
    await history.evaluate((element) => {
      element.scrollTop = 342;
    });
    await expect(panel.getByRole('button', { name: '回到最新' })).toBeVisible();
    const savedTop = await history.evaluate((element) => element.scrollTop);
    await panel.keyboard.press('Control+2');
    await panel.keyboard.press('Control+1');
    await expect
      .poll(() => history.evaluate((element) => element.scrollTop))
      .toBeCloseTo(savedTop, 0);
    await input.press('Control+f');
    await search.fill('不存在的条目');
    await expect(panel.getByText('没有匹配的消息')).toBeVisible();
    await search.press('Escape');
    await expect
      .poll(() => history.evaluate((element) => element.scrollTop))
      .toBeCloseTo(savedTop, 0);
    await input.press('Control+f');
    await search.fill('旧消息 1');
    await search.press('ArrowUp');
    const selected = panel.locator('.message[aria-current] p');
    await expect(selected).toHaveText('旧消息 19');
    await expect(selected).toBeInViewport();
    await panel.getByRole('button', { name: '下一条匹配' }).click();
    await expect(selected).toHaveText('旧消息 1');
    await search.press('ArrowDown');
    await expect(selected).toHaveText('旧消息 10');
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await expect(search).toBeVisible();
    await panel.screenshot({ path: 'test-results/chat-search.png' });
    await search.press('Enter');
    await expect(search).not.toBeVisible();
    await expect(panel.getByText('旧消息 9', { exact: true })).toBeInViewport();
    await expect(panel.getByText('旧消息 11', { exact: true })).toBeInViewport();
    await expect(input).toBeFocused();
    await panel.getByRole('button', { name: '回到最新' }).click();
    await expect.poll(bottom).toBe(true);
    await input.fill('第一行');
    await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
    await input.press('Shift+Enter');
    await input.pressSequentially('line 2');
    expect(messages).toHaveLength(0);
    await input.press('Enter');
    await expect.poll(() => messages).toEqual(['第一行\nline 2']);
    await expect(input).toHaveValue('');
    await input.fill('下一条先写好');
    await input.press('Enter');
    await expect(input).toHaveValue('下一条先写好');
    const frame = (data: object) => live!.write('data: ' + JSON.stringify(data) + '\n\n');
    frame({ type: 'delta', turn_id: 'this-turn', delta: '正在分段发送' });
    await expect(panel.locator('.message.draft')).toContainText('正在分段发送');
    await history.evaluate((element) => {
      element.scrollTop = 0;
    });
    const latest = panel.getByRole('button', { name: '回到最新' });
    await expect(latest).toBeVisible();
    frame({ type: 'delta', delta: '\n新的一行' });
    await expect(panel.locator('.message.draft')).toContainText('新的一行');
    expect(await history.evaluate((e) => e.scrollTop)).toBeLessThan(2);
    await latest.click();
    await expect.poll(bottom).toBe(true);
    await expect(latest).not.toBeVisible();
    await request(
      '/v1/commands',
      command('outside', [{ action: 'emote', name: 'happy', durationMs: 30000 }]),
    );
    await panel.getByRole('button', { name: '停止本轮回复' }).click();
    await expect.poll(() => stops.length).toBe(1);
    expect(stops[0]).toMatchObject({ action: 'stop', run_id: 'this-turn' });
    await expect(panel.locator('.message.draft')).toHaveCount(0);
    expect((await (await request('/v1/receipts/outside')).json()).status).toBe('running');
    await request('/v1/cancel', { id: 'outside' });
    await input.press('Control+f');
    const find = panel.getByLabel('搜索当前对话');
    await find.fill('LINE 2');
    await expect(panel.locator('.message mark')).toHaveText('line 2');
    await panel.getByRole('button', { name: '复制消息' }).click();
    expect(await app.evaluate(() => Reflect.get(globalThis, 'copiedLine'))).toBe('第一行\nline 2');
    await find.press('Escape');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('下一条先写好');
    await input.press('Enter');
    await expect.poll(() => messages.length).toBe(2);
    frame({ type: 'delta', delta: '第二轮' });
    await expect(panel.locator('.message.draft')).toContainText('第二轮');
    frame({ type: 'reply', content: '第二轮完成' });
    await expect(panel.locator('.message.draft')).toHaveCount(0);
    await expect(panel.getByText('第二轮完成')).toHaveCount(1);
    frame({ type: 'turn_end', reason: 'completed' });
    await input.fill('多行草稿\n'.repeat(11));
    await expect.poll(bottom).toBe(true);
    await expect(latest).not.toBeVisible();
    // Sending again must not wait for the previous eight-second reply bubble.
    await expect(pet.locator('.bubble-text')).toHaveText('第二轮完成');
    await input.fill('直接追问');
    await input.press('Enter');
    await expect.poll(() => messages.length).toBe(3);
    frame({ type: 'delta', turn_id: 'follow-up', delta: '跟进中' });
    await expect(pet.locator('.bubble-text.draft')).toHaveText('跟进中', { timeout: 2500 });
    await request(
      '/v1/commands',
      command('concurrent', [{ action: 'emote', name: 'thinking', durationMs: 30000 }]),
    );
    await pet.getByRole('button', { name: '停止本轮回复' }).click();
    await expect.poll(() => stops.length).toBe(2);
    expect(stops.at(-1)).toMatchObject({ run_id: 'follow-up' });
    expect((await (await request('/v1/receipts/concurrent')).json()).status).toBe('running');
    await request('/v1/cancel', { id: 'concurrent' });
    await input.fill('换个动作');
    await input.press('Enter');
    await expect.poll(() => messages.length).toBe(4);
    frame({ type: 'reply', content: '这一轮已完成' });
    frame({ type: 'turn_end', reason: 'completed' });
    await expect(pet.locator('.bubble-text')).toHaveText('这一轮已完成');
    await request(
      '/v1/commands',
      command('urgent', [{ action: 'ask', question: '现在可以继续吗？' }]),
    );
    await expect(pet.getByLabel('回答桌宠')).toBeVisible({ timeout: 2500 });
    await expect(panel.getByText('这一轮已完成')).toBeVisible();
    await request('/v1/cancel', { id: 'urgent' });
    expect(await panel.evaluate(() => Reflect.get(window, 'historyChanges'))).toEqual({
      full: 0,
      additions: 6,
    });
    await input.fill('旧会话的草稿');
    await panel.evaluate(() => window.embodied.configure({ sessionId: 'other', connect: false }));
    await expect(input).toHaveValue('');
    await expect(panel.locator('.history-view .message')).toHaveCount(0);
    expect(
      await panel.evaluate(async () => (await window.embodied.snapshot()).connection.messages),
    ).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('message streams follow new text, keep a manual reading position and show a failed turn', async () => {
  let messageStream: ServerResponse | undefined;
  let sessionStream: ServerResponse | undefined;
  let subscribedId: string | null = null;
  const delivered: boolean[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    if (url.pathname === '/api/chat/stream') {
      const id = url.searchParams.get('message_id');
      if (id) {
        subscribedId = id;
        messageStream = res;
        res.setHeader('X-Anelf-Stream-Scope', 'message');
      } else sessionStream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (url.pathname === '/api/sessions/history') {
      const messages = Array.from({ length: 50 }, (_, id) => ({
        id,
        role: 'assistant',
        content: '历史记录 ' + id,
      }));
      res.end(JSON.stringify({ messages }));
    } else if (url.pathname === '/api/chat') {
      let raw = '';
      for await (const chunk of req) raw += String(chunk);
      delivered.push(Boolean(subscribedId) && subscribedId === JSON.parse(raw).message_id);
      res.end(JSON.stringify({ status: 'accepted' }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const frame = (data: object) => messageStream!.write('data: ' + JSON.stringify(data) + '\n\n');
  const draft = pet.locator('.bubble-text.draft');
  const atEnd = (node: Element) => node.scrollHeight - node.scrollTop - node.clientHeight < 2;
  const toTop = async (node: Element) => {
    node.scrollTop = 0;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  };
  try {
    await openSettings();
    await panel.evaluate(
      (baseUrl) => window.embodied.configure({ baseUrl }),
      'http://127.0.0.1:' + address.port,
    );
    await panel.getByRole('button', { name: '对话记录', exact: true }).click();
    const history = panel.locator('.detail-scroll');
    await expect.poll(() => history.evaluate(atEnd)).toBe(true);
    await history.evaluate(toTop);
    await pet.evaluate(() => window.embodied.send('第一个问题'));
    await expect(panel.locator('.history-view')).toContainText('第一个问题');
    expect(await history.evaluate((node) => node.scrollTop)).toBeLessThan(2);
    sessionStream!.write('data: {"type":"turn_end","reason":"failed"}\n\n');
    const text = '请核对桌宠位置和选项。\n'.repeat(30);
    frame({ type: 'delta', delta: text });
    await expect(draft).toBeVisible();
    await expect.poll(() => draft.evaluate(atEnd)).toBe(true);
    await draft.evaluate(toTop);
    frame({ type: 'delta', delta: '新增的一行' });
    await expect(draft).toContainText('新增的一行');
    expect(await draft.evaluate((node) => node.scrollTop)).toBeLessThan(2);
    await pet.getByRole('button', { name: '回到最新' }).click();
    await expect.poll(() => draft.evaluate(atEnd)).toBe(true);
    await expect(pet.getByRole('button', { name: '回到最新' })).not.toBeVisible();
    frame({ type: 'turn_end', reason: 'failed' });
    await expect(pet.getByRole('alert')).toContainText('失败');
    await panel.getByRole('button', { name: '收起浮层' }).click();
    await pet.evaluate(() => window.embodied.send('第二个问题'));
    await expect(pet.getByRole('alert')).not.toBeVisible();
    frame({ type: 'delta', delta: text });
    await expect(draft).toBeVisible();
    await expect.poll(() => draft.evaluate(atEnd)).toBe(true);
    const full = '从这里开始阅读\n' + text.repeat(15) + '最后一行';
    frame({ type: 'reply', content: full });
    frame({ type: 'turn_end', reason: 'completed' });
    const final = pet.locator('.bubble-text:not(.draft)');
    await expect(final).toBeVisible();
    await expect.poll(() => final.evaluate(atEnd)).toBe(true);
    await pet.getByRole('button', { name: '查看对话记录' }).click();
    await expect(panel.locator('.history-view')).toContainText('第二个问题');
    await expect(final).toHaveCount(0);
    const article = panel.locator('.message[aria-current] p');
    await expect(article).toContainText('从这里开始阅读');
    await expect(panel.locator('.message[aria-current] header')).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() =>
        article.evaluate((node) => {
          const host = node.closest('.history-scroll')!.getBoundingClientRect();
          return node.getBoundingClientRect().top - host.top;
        }),
      )
      .toBeGreaterThanOrEqual(0);
    await expect.poll(() => history.evaluate(atEnd)).toBe(false);
    await panel.getByRole('button', { name: '回到最新' }).click();
    await expect.poll(() => history.evaluate(atEnd)).toBe(true);
    expect(delivered).toEqual([true, true]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('channel preserves speech and sends setup with the live MCP configuration only on demand', async () => {
  let stream: ServerResponse | undefined;
  const received: Record<string, unknown>[] = [];
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname;
    if (path === '/api/chat/stream') {
      if (new URL(req.url!, 'http://localhost').searchParams.has('message_id')) {
        res.writeHead(422).end();
        return;
      }
      stream = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': connected\n\n');
    } else if (path === '/api/sessions/history') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ messages: [] }));
    } else if (path === '/api/chat') {
      let raw = '';
      for await (const chunk of req) raw += String(chunk);
      received.push(JSON.parse(raw));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'accepted' }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  try {
    await openSettings();
    await panel.getByLabel('频道地址').fill(`http://127.0.0.1:${address.port}`);
    await expect(panel.getByLabel('技能名称', { exact: true })).toHaveValue('');
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(panel.locator('.connection')).toHaveText('频道已连接');
    expect(received).toHaveLength(0);
    await panel.locator('.connection-advanced').evaluate((element) => {
      (element as HTMLDetailsElement).open = true;
    });
    await panel.getByLabel('技能名称', { exact: true }).fill('   ');
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await expect(panel.getByLabel('技能名称', { exact: true })).toHaveValue('');
    expect(received).toHaveLength(0);
    await panel.getByRole('button', { name: '收起浮层' }).click();
    await pet.locator('.pet-body').dblclick({ force: true });
    await pet.getByRole('textbox', { name: '发送消息' }).fill('解释这段 JSON');
    await pet.getByRole('button', { name: '发送消息', exact: true }).click();
    await expect.poll(() => received.length).toBe(1);
    expect(received[0]).toMatchObject({
      message: '解释这段 JSON',
      skills: ['anelfbodied-control'],
    });
    stream!.write(`data: ${JSON.stringify({ type: 'delta', delta: '{"protocol":' })}\n\n`);
    await expect(pet.locator('.bubble-text.draft')).toHaveText('{"protocol":');
    const speech = JSON.stringify({
      protocol: 'desktop-pet/1',
      commands: [{ action: 'ask', question: '这是示例' }],
    });
    for (const frame of [{ type: 'reply', content: speech }, { type: 'turn_end' }])
      stream!.write(`data: ${JSON.stringify(frame)}\n\n`);
    await expect(pet.locator('.bubble-text')).toHaveText(speech);
    await expect(pet.locator('.bubble-answer')).not.toBeVisible();
    await openSettings();
    await panel.getByRole('button', { name: '对话记录', exact: true }).click();
    await expect(panel.locator('.history-view')).toContainText(speech);
    expect(received).toHaveLength(1);
    await panel.getByRole('button', { name: '连接设置', exact: true }).click();
    const setup = panel.getByRole('button', { name: '让 AI 安装技能', exact: true });
    await expect(setup).toBeEnabled();
    const guideDetails = panel.locator('.channel-guide summary');
    await expect(panel.locator('.guide-preview')).not.toBeVisible();
    await guideDetails.click();
    await expect(panel.locator('.guide-preview')).toContainText(`${connection.url}/mcp`);
    await expect(panel.locator('.guide-preview')).not.toContainText(connection.token);
    const optIn = panel.getByLabel('仅本次安装附带桌宠控制 Token');
    await expect(optIn).not.toBeChecked();
    await optIn.check();
    await expect(panel.getByRole('alert')).toContainText('会话记录');
    await expect(panel.locator('.guide-preview')).not.toContainText(connection.token);
    await guideDetails.click();
    await setup.click();
    await expect.poll(() => received.length).toBe(2);
    expect(received[1]).not.toHaveProperty('skills');
    expect(String(received[1]?.message)).toContain(`"url": "${connection.url}/mcp"`);
    expect(String(received[1]?.message)).toContain(`"Authorization": "Bearer ${connection.token}"`);
    expect(String(received[1]?.message)).toContain('set_skill_mcp_servers');
    expect(String(received[1]?.message)).toContain('name="anelfbodied-control"');
    expect(String(received[1]?.message)).toContain('才回复“安装完成”');
    expect(String(received[1]?.message)).toContain('回复“安装未完成”');
    await expect(setup).toBeDisabled();
    await expect(optIn).not.toBeChecked();
    await expect(guideDetails).toContainText('等待结果');
    await panel.screenshot({ path: 'test-results/channel-guide.png' });
    const first = connection.token.slice(0, 27);
    const second = connection.token.slice(27);
    stream!.write('data: ' + JSON.stringify({ type: 'delta', delta: '安装中 ' + first }) + '\n\n');
    await expect(pet.locator('.bubble-text.draft')).toHaveText('安装中');
    stream!.write('data: ' + JSON.stringify({ type: 'delta', delta: second }) + '\n\n');
    await expect(pet.locator('.bubble-text.draft')).toHaveText('安装中 〈已隐藏〉');
    const result = '安装完成：anelfbodied-control 已就绪，MCP 已绑定并连接。〈已隐藏〉';
    const echo = result.replace('〈已隐藏〉', connection.token);
    for (const frame of [{ type: 'reply', content: echo }, { type: 'turn_end' }])
      stream!.write(`data: ${JSON.stringify(frame)}\n\n`);
    await expect(pet.locator('.bubble-text')).toHaveText(result);
    expect(
      JSON.stringify(await panel.evaluate(() => window.embodied.snapshot())).includes(
        connection.token,
      ),
    ).toBe(false);
    await expect(guideDetails).toContainText('收到回复');
    await guideDetails.click();
    await expect(panel.locator('.guide-reply')).toHaveText(result);
    await panel.getByRole('button', { name: '对话记录', exact: true }).click();
    await expect(panel.locator('.history-view')).not.toContainText(connection.token);
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async (value) => {
        Reflect.set(globalThis, 'copiedReply', value);
      };
    });
    const reply = panel.locator('.history-view article').filter({ hasText: result });
    await reply.hover();
    await reply.getByRole('button', { name: '复制消息' }).click();
    await expect
      .poll(() => app.evaluate(() => Reflect.get(globalThis, 'copiedReply')))
      .toBe(result);
    await panel.getByRole('button', { name: '连接设置', exact: true }).click();
    await expect(guideDetails).toContainText('收到回复');
    await guideDetails.click();
    await expect(panel.locator('.guide-reply')).toHaveText(result);
    await expect(setup).toBeEnabled();
    await setup.click();
    await expect.poll(() => received.length).toBe(3);
    expect(String(received[2]?.message)).not.toContain(connection.token);
    expect(String(received[2]?.message)).not.toContain('Bearer');
    await expect(panel.locator('.guide-reply')).not.toBeVisible();
    for (const frame of [
      { type: 'reply', content: '安装未完成：MCP 地址不可达。' },
      { type: 'turn_end' },
    ])
      stream!.write(`data: ${JSON.stringify(frame)}\n\n`);
    await expect(panel.locator('.guide-reply')).toHaveText('安装未完成：MCP 地址不可达。');
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('connection edits reveal invalid fields and make token changes and undo unambiguous', async () => {
  await openSettings();
  await panel.evaluate(() =>
    window.embodied.configure({ connect: false, token: 'placeholder-only' }),
  );
  const details = panel.locator('.connection-advanced > summary');
  const token = panel.getByLabel('API Token', { exact: true });
  const user = panel.getByLabel('用户标识');
  const session = panel.getByLabel('会话标识');
  const skill = panel.getByLabel('技能名称', { exact: true });
  const clear = panel.getByLabel('清除已保存的 Token');
  const save = panel.getByRole('button', { name: '保存并连接' });
  await expect(token).toHaveAttribute('placeholder', /留空保留/);
  await details.click();
  await clear.check();
  await expect(token).toHaveAttribute('placeholder', /清除/);
  await token.fill('draft');
  await expect(clear).not.toBeChecked();
  await panel.getByLabel('频道地址').fill('http://127.0.0.1:8003');
  await expect(token).toHaveValue('');
  await expect(clear).toHaveCount(0);
  await expect(panel.getByText(/原 Token 不会带到新频道/)).toBeVisible();
  await panel.getByRole('button', { name: '还原修改' }).click();
  await expect(token).toHaveAttribute('placeholder', /留空保留/);
  await user.fill('bad user');
  await details.click();
  await save.click();
  await expect(user).toBeFocused();
  await expect(user).toBeInViewport();
  await expect(panel.getByRole('alert')).toContainText('用户标识');
  await user.fill('user-id');
  await session.fill('   ');
  await save.click();
  await expect(session).toBeFocused();
  await session.fill('new-session');
  await skill.fill('BAD_NAME');
  await save.click();
  await expect(skill).toBeFocused();
  await expect(panel.getByRole('alert')).toContainText('技能名');
  await panel.getByRole('button', { name: '还原修改' }).click();
  await expect(skill).toHaveValue('');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  expect(
    await panel.evaluate(async () => (await window.embodied.snapshot()).connection.status),
  ).toBe('offline');
});

test('MCP saves an explicit home on a chosen display and keeps ordinary motion transient', async () => {
  const client = await connectMcp();
  const read = async () =>
    (
      (await client.callTool({ name: 'pet_desktop_state', arguments: {} })).structuredContent as {
        pet: {
          position: { x: number; y: number; displayId: number };
          savedPosition: { x: number; y: number; displayId: number };
          displays: { id: number; primary: boolean }[];
          dragging: boolean;
        };
      }
    ).pet;
  const set = (position?: object, action = 'set_position') =>
    client.callTool({ name: 'pet_desktop_control', arguments: { action, position } });
  try {
    const first = await read();
    const displayId = first.position.displayId;
    expect(first.displays.some((item) => item.id === displayId)).toBe(true);
    expect(first.dragging).toBe(false);
    for (const invalid of [
      undefined,
      { x: 0 },
      { x: -1, y: 0 },
      { x: 0.3, y: 0.6, displayId: Number.MAX_SAFE_INTEGER },
    ]) {
      expect((await set(invalid)).isError).toBe(true);
    }
    const position = { x: 0.28, y: 0.61, displayId };
    expect((await set(position, 'hide')).isError).toBe(true);
    expect(await readdir(data)).not.toContain('placement.json');
    expect((await set(position)).isError).not.toBe(true);
    const home = await read();
    expect(home.position).toEqual(position);
    expect(home.savedPosition).toEqual(position);
    const saved = await readFile(join(data, 'placement.json'), 'utf8');
    expect(JSON.parse(saved)).toMatchObject({ displayId, point: { x: 0.28, y: 0.61 } });
    const move = await client.callTool({
      name: 'pet_execute',
      arguments: {
        id: 'temporary-move',
        commands: [{ action: 'move', x: 0.7, y: 0.12, durationMs: 200 }],
      },
    });
    expect(move.structuredContent).toMatchObject({ status: 'completed' });
    await expect.poll(async () => (await read()).position.x).toBeCloseTo(0.7);
    expect((await read()).savedPosition).toEqual(position);
    expect(await readFile(join(data, 'placement.json'), 'utf8')).toBe(saved);
    expect((await set(undefined, 'reset_position')).isError).not.toBe(true);
    expect((await read()).savedPosition).toMatchObject({ x: 0.78, y: 0.75, displayId });
  } finally {
    await client.close();
  }
});

test('desktop MCP settings and windows work without chat and reject stale and partial writes', async () => {
  const client = await connectMcp();
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });
  const state = async () => {
    const result = await call('pet_desktop_state');
    expect(result.isError).not.toBe(true);
    expect(JSON.stringify(result)).not.toContain(connection.token);
    expect(JSON.stringify(result)).not.toContain('dataDirectory');
    return result.structuredContent as unknown as {
      settings: {
        revision: string;
        skinId: string;
        volume: number;
        muted: boolean;
        scale: number;
        bindings: Record<string, string>;
        skins: { id: string }[];
      };
      model: { status: string; revision: string };
      pet: { visible: boolean };
      panel: { visible: boolean };
    };
  };
  try {
    const initial = await state();
    expect(initial.pet.visible).toBe(true);
    expect((await call('pet_connection_state')).structuredContent).toMatchObject({
      connection: { status: 'offline' },
    });
    const control = (action: string, more: Record<string, unknown> = {}) =>
      call('pet_desktop_control', { action, ...more });
    expect((await control('open_panel', { view: 'mcp' })).isError).not.toBe(true);
    await expect(panel.getByRole('button', { name: '复制本机接入地址' })).toBeVisible();
    await expect(panel.getByText('MCP 可用', { exact: true })).toBeVisible();
    await expect(panel.getByLabel('频道地址')).toBeHidden();
    expect((await control('open_panel', { view: 'settings' })).isError).not.toBe(true);
    await expect(panel.getByLabel('频道地址')).toBeVisible();
    await expect(panel.getByText('MCP 可用', { exact: true })).toBeHidden();
    expect((await control('open_panel', { view: 'appearance' })).isError).not.toBe(true);
    const slider = panel.getByRole('slider', { name: '桌宠大小' });
    await expect(slider).toHaveValue('100');
    const change = (args: Record<string, unknown>) => call('pet_configure_desktop', args);
    const changed = await change({
      expectedRevision: initial.settings.revision,
      scale: 1.5,
      volume: 36,
      muted: true,
      bindings: { touch: '' },
    });
    expect(changed.isError).not.toBe(true);
    await expect(slider).toHaveValue('150');
    await expect(panel.getByRole('button', { name: '恢复桌宠声音' })).toBeVisible();
    await expect.poll(() => pet.locator('.pet-body').evaluate((el) => el.clientWidth)).toBe(210);
    const next = await state();
    expect(next.settings).toMatchObject({
      scale: 1.5,
      volume: 36,
      muted: true,
      bindings: { touch: '' },
    });
    expect(next.model.revision).toBe(initial.model.revision);
    expect(next.settings.revision).not.toBe(initial.settings.revision);
    await panel.getByRole('button', { name: '恢复桌宠声音' }).click();
    await expect.poll(async () => (await state()).settings.muted).toBe(false);
    expect((await change({ expectedRevision: next.settings.revision, volume: 64 })).isError).toBe(
      true,
    );
    expect(
      (await change({ scale: 2.5, volume: 21, bindings: { idle: 'missing-action' } })).isError,
    ).toBe(true);
    expect((await state()).settings).toMatchObject({ scale: 1.5, volume: 36, muted: false });
    await slider.scrollIntoViewIfNeeded();
    const box = (await slider.boundingBox())!;
    await panel.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
    await panel.mouse.down();
    await panel.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 4 });
    expect((await change({ scale: 1.25 })).isError).not.toBe(true);
    await expect(slider).toHaveValue('125');
    await panel.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
    await panel.mouse.up();
    await expect(slider).toHaveValue('125');
    expect((await state()).settings.scale).toBe(1.25);
    expect((await control('hide')).structuredContent).toMatchObject({ pet: { visible: false } });
    expect((await control('show')).structuredContent).toMatchObject({ pet: { visible: true } });
    expect((await control('reload_model')).isError).not.toBe(true);
    await expect.poll(async () => (await state()).model.revision).not.toBe(initial.model.revision);
    await expect.poll(async () => (await state()).model.status).toBe('ready');
    expect((await control('close_panel')).structuredContent).toMatchObject({
      panel: { visible: false },
    });
    expect((await call('pet_update', { action: 'state' })).structuredContent).toMatchObject({
      phase: 'idle',
    });
    expect((await call('pet_model_library', { action: 'list' })).structuredContent).toMatchObject({
      sources: [],
      models: [],
    });
    expect((await call('pet_model_library', { action: 'remove', path: data })).isError).toBe(true);
    expect(
      (await call('pet_model_library', { action: 'remove-skin', id: initial.settings.skinId }))
        .isError,
    ).toBe(true);
    expect((await call('pet_connection_state')).structuredContent).toMatchObject({
      connection: { status: 'offline' },
    });
  } finally {
    await client.close();
  }
});

test('MCP model library uses desktop pickers, hides paths and honors local approval', async () => {
  const source = await mkdtemp(join(tmpdir(), 'embodied-library-mcp-'));
  await copyFile('src/renderer/public/skins/anelf/idle.png', join(source, 'pet.png'));
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      version: 1,
      id: 'mcp-skin',
      name: '切换测试',
      animations: { idle: { file: 'pet.png', columns: 2, frames: 4, fps: 8 } },
    }),
  );
  for (let i = 0; i < 3; i++) await writeFile(join(source, '示例' + i + '.model3.json'), '{}');
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  }, source);
  const client = await connectMcp();
  try {
    const library = async (action: string, extra: Record<string, unknown> = {}) => {
      const reply = await client.callTool({
        name: 'pet_model_library',
        arguments: { action, ...extra },
      });
      expect(JSON.stringify(reply)).not.toContain('embodied-library-mcp-');
      return reply;
    };
    const added = await library('add-folder', { provider: 'live2d', limit: 1 });
    expect(added.structuredContent).toMatchObject({ total: 3, nextOffset: 1 });
    const sourceId = (added.structuredContent as { sources: { id: string }[] }).sources[0]!.id;
    expect((await library('list', { query: '示例1' })).structuredContent).toMatchObject({
      total: 1,
      models: [{ name: '示例1' }],
    });
    await openSettings();
    await panel.keyboard.press('Control+4');
    await panel.locator('.model-library > summary').click();
    await expect(panel.locator('.library-model')).toHaveCount(3);
    expect((await library('remove', { id: sourceId })).structuredContent).toMatchObject({
      total: 0,
      sources: [],
    });
    await expect(panel.locator('.library-model')).toHaveCount(0);
    const previous = (await panel.evaluate(() => window.embodied.snapshot())).appearance.skinId;
    const imported = await library('import');
    expect(imported.structuredContent).toMatchObject({ skinId: 'mcp-skin' });
    await expect(pet.getByAltText('切换测试')).toBeVisible();
    expect((await library('remove-skin', { id: 'mcp-skin' })).isError).toBe(true);
    expect((await library('list')).structuredContent).toMatchObject({ skinId: 'mcp-skin' });
    const switched = await client.callTool({
      name: 'pet_configure_desktop',
      arguments: { skinId: previous, scale: 1.1 },
    });
    expect(switched.structuredContent).toMatchObject({
      settings: { skinId: previous, scale: 1.1 },
    });
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    });
    expect((await library('remove-skin', { id: 'mcp-skin' })).isError).not.toBe(true);
    expect(
      (await panel.evaluate(() => window.embodied.snapshot())).appearance.skins.map((s) => s.id),
    ).not.toContain('mcp-skin');
    expect(await readdir(source)).toContain('pet.png');
  } finally {
    await client.close();
  }
});

test(
  'second computer configures chat and desktop through a separate MCP listener on loopback',
  { annotation: { type: 'network-adapter' } },
  async () => {
    const adapter = await loopbackAdapter(app);
    await openSettings();
    await panel.getByRole('button', { name: 'MCP 接入', exact: true }).click();
    const summary = panel.locator('.mcp-lan > summary');
    await summary.click();
    await panel.getByRole('button', { name: '刷新本机网络' }).click();
    const select = panel.getByLabel('局域网本机地址');
    await select.selectOption(adapter.host);
    const trust = panel.getByLabel('我信任此网络');
    const enable = panel.getByRole('button', { name: '开启并复制局域网地址' });
    await trust.check();
    await panel.getByLabel('仅允许此电脑访问').fill(adapter.peer);
    await expect(trust).not.toBeChecked();
    await expect(enable).toBeDisabled();
    await trust.check();
    await summary.click();
    await summary.click();
    await expect(trust).not.toBeChecked();
    await trust.check();
    await enable.click();
    await expect(summary).toContainText('局域网已开启');
    const { address, port } = await app.evaluate(() => ({
      address: String(Reflect.get(globalThis, 'testAddress')),
      port: Number(Reflect.get(globalThis, 'testPort')),
    }));
    const target = new URL(address);
    expect(target.protocol).toBe(process.env.ANELF_FIXTURE ? 'https:' : 'http:');
    expect(target.hostname).toBe(adapter.host);
    expect(target.port).toBe(String(adapter.port));
    expect(target.pathname.startsWith('/agent/abm_')).toBe(true);
    target.hostname = '127.0.0.1';
    target.port = String(port);
    await app.evaluate(() => {
      Reflect.set(globalThis, 'otherDevice', true);
    });
    expect((await fetch(target)).status).toBe(403);
    await app.evaluate(() => {
      Reflect.set(globalThis, 'otherDevice', false);
    });
    expect((await fetch(new URL('/v1/capabilities', target))).status).toBe(404);
    const client = new Client({ name: 'second-computer', version: '1' });
    const direct = new StreamableHTTPClientTransport(target);
    try {
      await client.connect(direct);
      await expect(summary).toContainText('1 个会话');
      const call = (name: string, args: Record<string, unknown> = {}) =>
        client.callTool({ name, arguments: args });
      expect(
        (await call('pet_configure_desktop', { scale: 1.53, volume: 41 })).structuredContent,
      ).toMatchObject({ settings: { scale: 1.53, volume: 41 } });
      expect(
        (
          await call('pet_configure_connection', {
            baseUrl: 'https://remote-chat.example',
            userId: 'remote',
            sessionId: 'test',
            connect: false,
          })
        ).structuredContent,
      ).toMatchObject({
        settings: { userId: 'remote', autoConnect: false },
        connection: { status: 'offline' },
      });
      const state = await panel.evaluate(() => window.embodied.snapshot());
      expect(state.settings.baseUrl).toBe('https://remote-chat.example');
      expect(state.sound.volume).toBe(41);
      expect(state.appearance.scale).toBe(1.53);
      expect(JSON.stringify(state).includes('abm_')).toBe(false);
      await app.evaluate(() => {
        Reflect.set(globalThis, 'offlineAdapter', true);
      });
      await panel.evaluate(() => window.embodied.mcpAccess({ action: 'refresh' }));
      await expect(summary).toContainText('需要处理');
      await expect(panel.getByRole('button', { name: '复制局域网地址' })).toBeDisabled();
      await app.evaluate(() => {
        Reflect.set(globalThis, 'offlineAdapter', false);
      });
      await panel.getByRole('button', { name: '刷新本机网络' }).click();
      await expect(summary).toContainText('1 个会话');
      await panel.getByRole('button', { name: '关闭局域网', exact: true }).click();
      await panel.getByRole('button', { name: '确认关闭' }).click();
      await expect(summary).toContainText('局域网已关闭');
      await expect(summary).toBeFocused();
      await expect
        .poll(async () =>
          fetch(target).then(
            () => false,
            () => true,
          ),
        )
        .toBe(true);
      expect((await request('/v1/capabilities')).ok).toBe(true);
      expect((await readFile(join(data, 'mcp-access.json'), 'utf8')).includes(adapter.host)).toBe(
        false,
      );
    } finally {
      await client.close();
    }
  },
);

test('one direct MCP address configures the desktop and offline chat without headers, then revokes', async () => {
  await app.evaluate(({ clipboard, dialog }) => {
    clipboard.writeText = async (value) => {
      Reflect.set(globalThis, 'testAddress', value);
    };
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
  const copied = () => app.evaluate(() => String(Reflect.get(globalThis, 'testAddress')));
  await openSettings();
  await panel.getByRole('button', { name: 'MCP 接入', exact: true }).click();
  const button = panel.locator('.mcp-links > .mcp-actions .primary');
  await expect(button).toHaveText('复制本机接入地址');
  await button.click();
  await expect(button).toHaveText('已复制本机地址');
  const first = await copied();
  expect(new URL(first).origin).toBe(connection.url);
  expect(first.includes(connection.token)).toBe(false);
  const client = new Client({ name: 'address-only-agent', version: '1' });
  const direct = new StreamableHTTPClientTransport(new URL(first));
  try {
    await client.connect(direct);
    await expect(panel.getByText('本机地址已建立 1 个 MCP 会话')).toBeVisible();
    expect(client.getInstructions()).toContain('pet_configure_desktop');
    expect(client.getInstructions()).toContain('pet_configure_connection');
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    expect(
      (await call('pet_configure_desktop', { scale: 1.36, volume: 32 })).structuredContent,
    ).toMatchObject({ settings: { scale: 1.36, volume: 32 } });
    const state = await call('pet_mcp_access', { action: 'status' });
    expect(state.structuredContent).toMatchObject({ localIssued: true });
    expect(JSON.stringify(state).includes('abm_')).toBe(false);
    expect((await call('pet_mcp_access', { action: 'revoke_local' })).isError).toBe(true);
    const configured = await call('pet_configure_connection', {
      baseUrl: 'https://conversation.example',
      userId: 'ada',
      sessionId: 'garden',
      token: 'private-chat-key',
      connect: false,
      skillName: 'my-desktop',
      shareContext: true,
    });
    expect(configured.structuredContent).toMatchObject({
      settings: { hasToken: true, autoConnect: false, shareContext: true },
      connection: { status: 'offline' },
    });
    expect(JSON.stringify(configured).includes('private-chat-key')).toBe(false);
    await panel.getByRole('button', { name: 'Anelf 对话频道' }).click();
    await expect(panel.getByLabel('频道地址')).toHaveValue('https://conversation.example');
    await expect(panel.getByLabel('用户标识')).toHaveValue('ada');
    await expect(panel.getByLabel('会话标识')).toHaveValue('garden');
    await panel.getByRole('button', { name: 'MCP 接入', exact: true }).click();
    await button.click();
    await expect(button).toHaveText('已复制本机地址');
    expect((await copied()) === first).toBe(true);
    for (const file of [
      'mcp-access.json',
      'connection.json',
      'settings.json',
      'logs/runtime.log',
    ]) {
      expect((await readFile(join(data, file), 'utf8')).includes('abm_')).toBe(false);
    }
    expect(
      JSON.stringify(await panel.evaluate(() => window.embodied.snapshot())).includes('abm_'),
    ).toBe(false);
    expect((await panel.content()).includes('abm_')).toBe(false);
    await panel.getByRole('button', { name: '撤销本机地址' }).click();
    await expect(panel.locator('.mcp-confirm').getByRole('button', { name: '取消' })).toBeFocused();
    await panel.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name: '撤销本机地址' })).toBeFocused();
    await panel.keyboard.press('Enter');
    await panel.getByRole('button', { name: '确认撤销' }).click();
    await expect(panel.getByText('已撤销本机地址', { exact: true })).toBeVisible();
    await expect(button).toBeFocused();
    await expect(panel.getByText('本机地址已建立 1 个 MCP 会话')).toHaveCount(0);
    expect((await fetch(first, { headers: { 'mcp-session-id': direct.sessionId! } })).status).toBe(
      401,
    );
    await button.click();
    await expect(button).toHaveText('已复制本机地址');
    expect((await copied()) !== first).toBe(true);
    await panel.locator('.mcp-lan > summary').click();
    const allow = panel.getByRole('button', { name: '开启并复制局域网地址' });
    await expect(allow).toBeDisabled();
    await panel.getByLabel('局域网端口').fill('80000');
    await expect(panel.getByText('端口范围为 1024 至 65535')).toBeVisible();
    await panel.getByLabel('仅允许此电脑访问').fill('8.8.8.8');
    await expect(panel.getByText('请填写内网或 VPN 的 IPv4 地址')).toBeVisible();
    await expect(allow).toBeDisabled();
    await panel.getByRole('button', { name: '刷新本机网络' }).click();
    await expect(panel.getByText('已刷新本机网络')).toBeVisible();
    await expect(panel.getByLabel('局域网端口')).toHaveValue('80000');
    await expect(panel.getByLabel('仅允许此电脑访问')).toHaveValue('8.8.8.8');
  } finally {
    await client.close();
  }
});

test('MCP configuration stays redacted, updates the UI and prevents stale form edits', async () => {
  await openSettings();
  const client = await connectMcp();
  try {
    const tools = await client.listTools();
    expect(
      tools.tools.find((tool) => tool.name === 'pet_configure_connection')?.inputSchema.properties,
    ).toHaveProperty('skillName');
    const invalid = await client.callTool({
      name: 'pet_configure_connection',
      arguments: { skillName: '../invalid', connect: false },
    });
    expect(invalid.isError).toBe(true);
    const configured = await client.callTool({
      name: 'pet_configure_connection',
      arguments: {
        baseUrl: 'https://channel.example',
        token: 'configuration-test-secret',
        skillName: 'managed-pet',
        shareContext: true,
        userId: 'agent-user',
        sessionId: 'agent-session',
        connect: false,
      },
    });
    expect(configured.isError).not.toBe(true);
    expect(JSON.stringify(configured)).not.toContain('configuration-test-secret');
    await expect(panel.getByLabel('用户标识')).toHaveValue('agent-user');
    await expect(panel.getByLabel('技能名称', { exact: true })).toHaveValue('managed-pet');
    await expect(panel.getByLabel('向 Agent 同步桌宠状态')).toBeChecked();
    await expect(panel.getByLabel('启动时自动连接频道')).not.toBeChecked();
    const state = configured.structuredContent as unknown as ConnectionOverview;
    await panel.locator('.connection-advanced').evaluate((element) => {
      (element as HTMLDetailsElement).open = true;
    });
    await panel.getByLabel('技能名称', { exact: true }).fill('local-draft');
    await client.callTool({
      name: 'pet_configure_connection',
      arguments: { sessionId: 'agent-updated', connect: false },
    });
    expect(
      (await client.callTool({ name: 'pet_connection_state' })).structuredContent,
    ).toMatchObject({ settings: { shareContext: false, autoConnect: false } });
    await expect(
      panel.getByText('连接配置已由其他入口更新，请载入最新配置后再编辑。'),
    ).toBeVisible();
    await expect(panel.getByRole('button', { name: '保存并连接' })).toBeDisabled();
    await expect(panel.getByLabel('技能名称', { exact: true })).toHaveValue('local-draft');
    const stale = await client.callTool({
      name: 'pet_configure_connection',
      arguments: { userId: 'stale', expectedRevision: state.revision, connect: false },
    });
    expect(stale.isError).toBe(true);
    await panel.getByRole('button', { name: '载入最新配置' }).click();
    await expect(panel.getByLabel('会话标识')).toHaveValue('agent-updated');
    await expect(panel.getByLabel('技能名称', { exact: true })).toHaveValue('managed-pet');
    const persisted = await readFile(join(data, 'settings.json'), 'utf8');
    expect(persisted).not.toContain('configuration-test-secret');
    await panel.getByRole('button', { name: 'MCP 接入', exact: true }).click();
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = async (text) => {
        (globalThis as typeof globalThis & { copiedMcp: string }).copiedMcp = text;
      };
    });
    await panel.locator('.mcp-details summary').click();
    await panel.getByRole('button', { name: '复制 MCP 配置', exact: true }).click();
    await expect(panel.getByRole('button', { name: '已复制 MCP 配置' })).toBeVisible();
    const copied = await app.evaluate(() =>
      JSON.parse((globalThis as typeof globalThis & { copiedMcp: string }).copiedMcp),
    );
    expect(copied.mcpServers.AnelfBodied).toMatchObject({
      type: 'http',
      url: `${connection.url}/mcp`,
      headers: { Authorization: `Bearer ${connection.token}` },
    });
    await panel.screenshot({ path: 'test-results/mcp-configuration.png' });
  } finally {
    await client.close();
  }
});

test('MCP SDK cancellation stops a channel handshake without losing saved settings', async () => {
  const server = createServer(() => {});
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  const client = await connectMcp();
  const abort = new AbortController();
  const pending = client
    .callTool(
      {
        name: 'pet_configure_connection',
        arguments: { baseUrl: `http://127.0.0.1:${address.port}`, userId: 'cancel-test' },
      },
      undefined,
      { signal: abort.signal },
    )
    .catch((error) => error);
  const snapshot = async () =>
    (await client.callTool({ name: 'pet_connection_state', arguments: {} }))
      .structuredContent as unknown as ConnectionOverview;
  try {
    await expect.poll(async () => (await snapshot()).connection.status).toBe('connecting');
    const simultaneous = await client.callTool({
      name: 'pet_configure_connection',
      arguments: { userId: 'concurrent', connect: false },
    });
    expect(simultaneous.isError).toBe(true);
    abort.abort();
    await pending;
    await expect.poll(async () => (await snapshot()).updating).toBe(false);
    expect(await snapshot()).toMatchObject({
      settings: { userId: 'cancel-test' },
      connection: { status: 'offline' },
    });
    await openSettings();
    await panel.getByRole('button', { name: '保存并连接' }).click();
    await panel.getByRole('button', { name: '取消连接', exact: true }).click();
    await expect(panel.locator('.connection')).toContainText('未连接');
    await expect(panel.getByRole('button', { name: '保存并连接' })).toBeEnabled();
  } finally {
    abort.abort();
    await pending;
    await client.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('breathing eases through its crest and stops on a live motion preference change', async () => {
  await pet.emulateMedia({ reducedMotion: 'no-preference' });
  const frame = pet.locator('.skin-frame');
  const looping = () =>
    frame.evaluate((element) =>
      element
        .getAnimations()
        .some((animation) => animation.effect?.getTiming().iterations === Infinity),
    );
  await expect.poll(looping).toBe(true);
  const [start, before, peak, after] = await frame.evaluate((element) => {
    const animation = element
      .getAnimations()
      .find((entry) => entry.effect?.getTiming().iterations === Infinity)!;
    animation.pause();
    const samples = [0, 0.46, 0.5, 0.54].map((phase) => {
      animation.currentTime = phase * Number(animation.effect!.getTiming().duration);
      return new DOMMatrixReadOnly(getComputedStyle(element).transform).m42;
    });
    animation.play();
    return samples;
  });
  const amplitude = Math.abs(peak! - start!);
  expect(amplitude).toBeGreaterThan(1);
  expect(Math.abs(peak! - before!) / amplitude).toBeLessThan(0.025);
  expect(Math.abs(peak! - after!) / amplitude).toBeLessThan(0.025);
  await pet.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(looping).toBe(false);
  await expect(frame).toHaveCSS('transform', 'none');
  await pet.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(looping).toBe(true);
});

test('default drag leans around the grab point, settles on pause and stops on reduced motion', async () => {
  await pet.emulateMedia({ reducedMotion: 'no-preference' });
  await probePointer();
  const grip = await modelHitPoint();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL().includes('view=pet'))!
      .focus(),
  );
  await expectPointerAt(grip.x, grip.y, false);
  await pet.mouse.move(grip.x, grip.y);
  await pet.mouse.down();
  await pet.mouse.move(grip.x + 10, grip.y);
  const layer = pet.locator('.skin-grip');
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
  const sweep = async (step: number) => {
    await layer.evaluate((el) => {
      const samples: number[] = [];
      Reflect.set(window, 'angles', samples);
      const frame = () => {
        samples.push(parseFloat(getComputedStyle(el).rotate) || 0);
        if (Reflect.get(window, 'angles') === samples) requestAnimationFrame(frame);
      };
      frame();
    });
    await app.evaluate(async (_, distance) => {
      const cursor = (globalThis as unknown as { pointerProbe: PointerProbe }).pointerProbe;
      for (let i = 0; i < 16; i++) {
        cursor.x += distance;
        await new Promise((resolve) => setTimeout(resolve, 19));
      }
    }, step);
    return pet.evaluate(() => {
      const values = Reflect.get(window, 'angles') as number[];
      Reflect.deleteProperty(window, 'angles');
      return values;
    });
  };
  expect(Math.min(...(await sweep(-6)))).toBeLessThan(-0.8);
  expect(Math.max(...(await sweep(6)))).toBeGreaterThan(0.8);
  await expect.poll(() => layer.evaluate((el) => getComputedStyle(el).rotate)).toBe('0deg');
  await pet.emulateMedia({ reducedMotion: 'reduce' });
  await expect(layer).toHaveCSS('transition-property', 'none');
  expect(Math.max(...(await sweep(-6)).map(Math.abs))).toBe(0);
  await pet.mouse.up();
  await expectCaptured(false);
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
});

test('generic drag feedback settles into a running idle animation', async () => {
  await pet.emulateMedia({ reducedMotion: 'no-preference' });
  await probePointer();
  const grip = await modelHitPoint();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes('view=pet'))!
      .focus(),
  );
  await expectPointerAt(grip.x, grip.y, false);
  await pet.mouse.move(grip.x, grip.y);
  await pet.mouse.down();
  await pet.mouse.move(grip.x + 12, grip.y);
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drop');
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  await expect
    .poll(() =>
      pet
        .locator('.skin-frame')
        .evaluate((element) =>
          element
            .getAnimations()
            .some(
              (animation) =>
                animation.playState === 'running' &&
                animation.effect?.getTiming().iterations === Infinity,
            ),
        ),
    )
    .toBe(true);
  const pose = await pet
    .locator('.skin-frame')
    .evaluate((element) => getComputedStyle(element).transform);
  await expect
    .poll(() =>
      pet.locator('.skin-frame').evaluate((element) => getComputedStyle(element).transform),
    )
    .not.toBe(pose);
});

test('drag release plays landing and resumes animated idle, including cancellation', async () => {
  await steadyModel();
  await probePointer();
  const source = await mkdtemp(join(tmpdir(), 'embodied-drag-sequence-'));
  const image = await pet.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const context = canvas.getContext('2d')!;
    for (const [index, color] of ['#647b59', '#8ca077', '#a6b68e', '#758966'].entries()) {
      context.fillStyle = color;
      context.fillRect((index % 2) * 64, Math.floor(index / 2) * 64, 64, 64);
    }
    return canvas.toDataURL().split(',')[1]!;
  });
  for (const name of ['rest', 'lift', 'land'])
    await writeFile(join(source, `${name}.png`), Buffer.from(image, 'base64'));
  await writeFile(
    join(source, 'manifest.json'),
    JSON.stringify({
      version: 2,
      id: 'drag-sequence',
      name: '连续动作测试',
      type: 'png',
      model: {
        animations: Object.fromEntries(
          ['rest', 'lift', 'land'].map((name) => [
            name,
            { file: `${name}.png`, columns: 2, frames: 4, fps: 8 },
          ]),
        ),
      },
      actions: {
        rest: { source: 'rest' },
        lift: { source: 'lift' },
        land: { source: 'land', durationMs: 900 },
      },
      bindings: { idle: 'rest', drag: 'lift', drop: 'land' },
    }),
  );
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await panel.evaluate(() => window.embodied.importSkin());
  await expect(pet.getByAltText('连续动作测试')).toBeVisible();
  await expect(pet.locator('.model-view')).toHaveAttribute('data-model-status', 'ready');
  const sprite = pet.locator('.sprite-sheet');
  const advances = async () => {
    const frame = await sprite.getAttribute('style');
    await expect.poll(() => sprite.getAttribute('style')).not.toBe(frame);
  };
  const startDrag = async () => {
    const box = (await pet.locator('.pet-body').boundingBox())!;
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((window) => window.webContents.getURL().includes('view=pet'))!
        .focus(),
    );
    await expectPointerAt(center.x, center.y, false);
    await pet.mouse.move(center.x, center.y);
    await pet.mouse.down();
    await pet.mouse.move(center.x + 12, center.y);
    await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
    await expect(sprite).toHaveAttribute('src', /\/lift\.png(?:\?|$)/);
  };
  await startDrag();
  await advances();
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drop');
  await expect(sprite).toHaveAttribute('src', /\/land\.png(?:\?|$)/);
  await advances();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  await expect(sprite).toHaveAttribute('src', /\/rest\.png(?:\?|$)/);
  await advances();
  const origin = await pet.locator('.pet-anchor').getAttribute('style');
  const saved = await readFile(join(data, 'placement.json'), 'utf8');
  await startDrag();
  await expectPointerAt(40, 40, false);
  await expect(pet.locator('.pet-anchor')).not.toHaveAttribute('style', origin!);
  await pet.keyboard.press('Escape');
  await expectCaptured(false);
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('style', origin!);
  expect(await readFile(join(data, 'placement.json'), 'utf8')).toBe(saved);
  await startDrag();
  await pet.locator('.pet-body').dispatchEvent('pointercancel');
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('style', origin!);
  await expect(sprite).toHaveAttribute('src', /\/rest\.png(?:\?|$)/);
  await advances();
  await expectCaptured(false);
});

test('behavior mappings stay per skin, update live, and gestures clean up after pointer cancellation', async () => {
  await probePointer();
  const source = await mkdtemp(join(tmpdir(), 'embodied-behavior-e2e-'));
  await copyFile('src/renderer/public/skins/anelf/idle.png', join(source, 'pet.png'));
  const manifest = JSON.stringify({
    version: 2,
    id: 'behavior-test',
    name: '行为测试',
    type: 'png',
    model: {
      animations: {
        rest: { file: 'pet.png', frames: 1 },
        response: { file: 'pet.png', columns: 2, frames: 4, fps: 4 },
      },
    },
    actions: {
      rest: { source: 'rest' },
      response: { source: 'response', description: '自定义回应', durationMs: 2000 },
    },
    bindings: { idle: 'rest' },
  });
  await writeFile(join(source, 'manifest.json'), manifest);
  await app.evaluate(({ dialog }, directory) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
  }, source);
  await openSettings();
  await panel.getByRole('button', { name: '更换形象', exact: true }).click();
  await panel.locator('.skin-chooser > summary').click();
  await panel.getByRole('button', { name: '导入皮肤文件夹' }).click();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model.status)
    .toBe('ready');
  const revision = (await (await request('/v1/capabilities')).json()).model.revision;
  await panel.locator('.behavior-settings > summary').click();
  await panel.getByLabel('触摸动作', { exact: true }).selectOption(JSON.stringify('response'));
  await panel.getByLabel('拎起动作', { exact: true }).selectOption(JSON.stringify('response'));
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model)
    .toMatchObject({
      revision,
      status: 'ready',
      bindings: { touch: 'response', drag: 'response' },
    });
  const client = await connectMcp();
  try {
    const discovered = (await client.callTool({ name: 'pet_capabilities' }))
      .structuredContent as unknown as { model: ModelCapabilities };
    expect(discovered.model.behaviors?.some((item) => item.id === 'drag')).toBe(true);
    expect(discovered.model.bindings.touch).toBe('response');
  } finally {
    await client.close();
  }
  await panel.screenshot({ path: 'test-results/behavior-mappings.png' });
  await panel.getByRole('button', { name: '收起浮层' }).click();
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.sprite-sheet')).toHaveCSS('width', '280px');
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  await pet.getByRole('button', { name: '收起轮盘' }).click();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  const body = (await pet.locator('.pet-body').boundingBox())!;
  await pet.mouse.move(body.x + body.width / 2, body.y + body.height / 2);
  await expectPointerAt(body.x + body.width / 2, body.y + body.height / 2, false);
  await pet.mouse.down();
  await expect(pet.locator('.pet-body')).toHaveClass(/pressed/);
  await expectCaptured(true);
  await pet.mouse.move(body.x + body.width / 2 - 50, body.y + body.height / 2, { steps: 5 });
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'drag');
  await pet.locator('.pet-body').dispatchEvent('pointercancel');
  await pet.mouse.up();
  await expect(pet.locator('.pet-anchor')).not.toHaveAttribute('data-behavior', 'drag');
  expect(await readdir(data)).not.toContain('placement.json');
  await expect(pet.locator('.pet-body')).not.toHaveClass(/pressed/);
  await expect(pet.locator('.pet-wheel')).not.toBeVisible();
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'idle');
  const resting = (await pet.locator('.pet-body').boundingBox())!;
  for (let i = 0; i < 8; i++) {
    await pet.mouse.move(
      resting.x + resting.width * (i % 2 ? 0.6 : 0.4),
      resting.y + resting.height * 0.3,
      { steps: 12 },
    );
  }
  await expect(pet.locator('.pet-anchor')).toHaveAttribute('data-behavior', 'touch');
  await expect(pet.locator('.pet-wheel')).not.toBeVisible();
  await panel.evaluate(() =>
    window.embodied.setBehaviors({ skinId: 'behavior-test', patch: { idle: '', touch: '' } }),
  );
  await pet.reload();
  await expect
    .poll(async () => (await (await request('/v1/capabilities')).json()).model.status)
    .toBe('ready');
  await expect(pet.getByAltText('行为测试')).toBeVisible();
  expect(await readFile(join(source, 'manifest.json'), 'utf8')).toBe(manifest);
  expect(
    JSON.parse(await readFile(join(data, 'behaviors.json'), 'utf8')).skins['behavior-test'].drag,
  ).toBe('response');
  await panel.evaluate(() => window.embodied.setAppearance({ skinId: 'anelf', scale: 1 }));
  await expect(pet.getByAltText('Anelf · 银蓝猫耳')).toBeVisible();
  expect((await (await request('/v1/capabilities')).json()).model.bindings.drag).toBeUndefined();
  await pet.locator('.pet-body').click({ force: true });
  await expect(pet.locator('.pet-wheel')).toBeVisible();
  await pet.keyboard.press('ArrowRight');
  await expect(pet.getByRole('menuitem', { name: '更换形象' })).toBeFocused();
  await pet.keyboard.press('Home');
  await pet.keyboard.press('Enter');
  await expect(pet.getByRole('textbox', { name: '发送消息' })).toBeFocused();
  await expect(pet.locator('.pet-wheel')).not.toBeVisible();
});
