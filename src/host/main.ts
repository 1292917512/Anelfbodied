import {
  app,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  safeStorage,
  dialog,
  protocol,
  clipboard,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from 'electron';
import { mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bindControl, controlNotice, localCredential, publishConnection } from './local-control';
import { petDragSchema, petPlacementSchema, pointerRegionsSchema } from '../contracts/pointer';
import { z } from 'zod';
import { Controller } from '../runtime/controller';
import type { Receipt } from '../protocol/schema';
import { Journal } from '../runtime/journal';
import { replyParts } from '../shared/reply-text';
import { startServer } from '../transports/http';
import { AnelfClient } from '../integrations/anelf/client';
import { Settings } from '../integrations/anelf/settings';
import { createRendererDriver, PanelQuestions } from './renderer-driver';
import { connectViews } from './view-state';
import { SoundPreferences } from './sound';
import { panelViewSchema, volumeSchema } from '../contracts/desktop';
import { DesktopSettings } from '../application/desktop-settings';
import { messageComposer } from './message-composer';
import { diagnostics } from './diagnostics';
import { createDesktop } from './desktop';
import { skinLoaders } from '../composition/skin-loaders';
import { SkinCatalog } from '../skins/catalog';
import { ModelLibrary } from '../skins/library';
import { modelSources } from '../composition/model-sources';
import { registerDesktopOperations } from './desktop-operations';
import { desktopMcp } from '../integrations/desktop/mcp';
import { accessMcp } from '../integrations/desktop/access';
import { createMcpAccess, panelAccess } from './mcp-access';
import { appearanceSchema } from '../model/schema';
import { PointerBoundary } from './pointer-boundary';
import { PetDrag } from './pet-drag';
import { prepareStorage } from './storage';
import { Updater } from '../updates/updater';
import { GitHubReleases } from '../updates/source';
import { installUpdate } from './install-update';
import { productName } from '../shared/product';
import { ConnectionService } from '../integrations/anelf/connection';
import { applicationIcon } from '../skins/builtin';
import { mcpConfiguration } from '../shared/mcp-configuration';
import { modelStatusSchema } from '../protocol/model';
import { behaviors as behaviorRegistry } from '../composition/behaviors';
import { BehaviorPreferences } from '../skins/behavior-settings';
import { anelfMcp } from '../integrations/anelf/mcp';

const directory = dirname(fileURLToPath(import.meta.url));
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'embodied-skin',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);
app.setName(productName);
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const installation = app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath();
const storage = (() => {
  try {
    const paths = prepareStorage(installation, process.env.EMBODIED_DATA_DIR);
    app.setPath('userData', paths.data);
    app.setPath('sessionData', paths.cache);
    app.setPath('crashDumps', paths.crashes);
    app.setAppLogsPath(paths.logs);
    return paths;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!process.env.EMBODIED_TEST) dialog.showErrorBox(`${productName} 无法启动`, message);
    console.error(message);
    process.exit(1);
  }
})();
app.commandLine.appendSwitch('disk-cache-size', String(64 * 1024 * 1024));
const log = diagnostics(storage.logs);
log('starting', app.getVersion());
process.on('uncaughtExceptionMonitor', (error) =>
  log('uncaught-error', error.stack ?? error.message),
);
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      log('startup-failed', error instanceof Error ? error.message : 'Unknown error');
      console.error(
        `${productName} startup failed:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
      if (!process.env.EMBODIED_TEST)
        dialog.showErrorBox(
          `${productName} 无法启动`,
          error instanceof Error ? error.message : '未知错误',
        );
      app.exit(1);
    });
}

async function start(): Promise<void> {
  const data = app.getPath('userData');
  mkdirSync(data, { recursive: true });
  const skins = new SkinCatalog(
    join(directory, '../renderer/skins'),
    data,
    (buffer) => nativeImage.createFromBuffer(buffer).getSize(),
    skinLoaders,
    (message) => log('skin-warning', message),
    modelSources,
  );
  const library = new ModelLibrary(join(data, 'model-library.json'), modelSources);
  const sound = new SoundPreferences(join(data, 'sound.json'));
  const behaviors = new BehaviorPreferences(
    join(data, 'behaviors.json'),
    behaviorRegistry,
    (message) => log('behavior-warning', message),
  );
  const currentAppearance = () => {
    const { skin, scale } = skins.current();
    return { skin: behaviors.resolve(skin), scale };
  };
  protocol.handle('embodied-skin', (request) => {
    const bytes = skins.asset(request.url);
    return bytes
      ? new Response(new Uint8Array(bytes), {
          headers: {
            'Content-Type': new URL(request.url).pathname.endsWith('.png')
              ? 'image/png'
              : new URL(request.url).pathname.endsWith('.json')
                ? 'application/json'
                : 'application/octet-stream',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-cache',
          },
        })
      : new Response(null, { status: 404 });
  });
  const settings = new Settings(join(data, 'settings.json'), {
    available: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    encrypt: (text) => safeStorage.encryptString(text),
    decrypt: (buffer) => safeStorage.decryptString(buffer),
  });
  const preload = join(directory, 'preload.cjs');
  let quitting = false;
  let pendingInstaller: string | undefined;
  const updater = new Updater(
    join(data, 'updates'),
    app.getVersion(),
    app.isPackaged && process.platform === 'win32' && process.arch === 'x64',
    new GitHubReleases(),
  );
  const desktop = createDesktop(preload, log, () => quitting, {
    file: join(data, 'placement.json'),
    skinId: () => skins.selection().skinId,
  });
  const { pet, panel } = desktop;
  const petContents = pet.webContents,
    panelContents = panel.webContents;
  const pointer = new PointerBoundary(pet);
  const drag = new PetDrag(
    pet,
    () => skins.selection().scale,
    (point) => {
      if (point) desktop.position(point);
      if (!petContents.isDestroyed()) petContents.send('pet:drag-position', point);
    },
    (enabled) => pointer.capture(enabled),
  );
  const questions = new PanelQuestions();
  const driver = createRendererDriver(petContents, questions);
  const journal = new Journal(join(data, 'receipts.json'));
  const controller = new Controller(driver, journal);
  const activateModel = () => {
    const skin = currentAppearance().skin;
    controller.models.activate({
      skinId: skin.id,
      name: skin.name,
      type: skin.type,
      actions: skin.actions,
      bindings: skin.bindings,
      behaviors: behaviorRegistry.list(),
    });
  };
  activateModel();
  petContents.on('render-process-gone', () =>
    controller.models.unavailable('Renderer process exited'),
  );
  petContents.on('did-start-loading', activateModel);
  const { token: apiToken, replaced } = localCredential(data);
  const anelf = new AnelfClient(
    controller,
    fetch,
    {
      installation: settings.installation,
      read: () => ({
        visible: !pet.isDestroyed() && pet.isVisible(),
        model: controller.models.snapshot(),
        activity: controller.presenting,
      }),
    },
    apiToken,
  );
  const syncContext = () => anelf.updateContext();
  controller.models.on('change', syncContext);
  controller.on('receipt', (receipt: Receipt, owner: string) => {
    if (owner === 'external' && receipt.status === 'accepted') void anelf.dismissReply();
    syncContext();
  });
  pet.on('show', syncContext);
  pet.on('hide', syncContext);
  const connection = new ConnectionService(settings, anelf);
  const preferences = new DesktopSettings({ skins, behaviors, sound }, (change) => {
    if (change.scale !== undefined) desktop.scale(change.scale);
    if (change.activation) activateModel();
    else if (change.catalog) views.publishAppearance();
    else if (change.bindings || change.scale !== undefined) {
      const behaviorState = change.bindings ? preferences.behaviorState() : undefined;
      if (behaviorState) controller.models.bindings(behaviorState.bindings);
      views.publishAdjustment(behaviorState);
    }
    if (change.sound) views.publishSound();
  });
  const ensurePanel = (event: IpcMainInvokeEvent) => {
    if (event.sender !== panelContents || event.senderFrame !== panelContents.mainFrame)
      throw new Error('Untrusted renderer');
  };
  const handle = (name: string, action: (input: unknown) => unknown, allowPet = false) =>
    ipcMain.handle(name, (event, input: unknown) => {
      if (quitting) throw new Error('Client is shutting down');
      if (!(
        allowPet &&
        event.sender === petContents &&
        event.senderFrame === petContents.mainFrame
      ))
        ensurePanel(event);
      return action(input);
    });
  const shutdown = new AbortController();
  const { operations, stopActions } = registerDesktopOperations(handle, {
    desktop,
    shutdown: shutdown.signal,
    updater,
    locations: {
      data: storage.data,
      skins: storage.skins,
      'skin-guide': join(installation, 'docs/skins.md'),
    },
    install(file) {
      pendingInstaller = file;
      setImmediate(() => app.quit());
    },
    panel,
    skins,
    behaviors,
    preferences,
    library,
    sources: modelSources,
    control: controller,
    dismissReply: () => anelf.dismissReply(),
    activate: activateModel,
  });
  const extensions = [desktopMcp(operations), anelfMcp(connection)];
  const { access, localLink } = createMcpAccess(
    join(data, 'mcp-access.json'),
    apiToken,
    controller,
    () => extensions,
  );
  extensions.push(accessMcp(access, operations.approve));
  const { local, fallback } = await bindControl(process.env.EMBODIED_PORT, (port) =>
    startServer(controller, apiToken, port, extensions, localLink),
  );
  const notice = controlNotice(replaced, fallback);
  if (notice) log('control-recovery', notice);
  const views = connectViews({
    panel,
    pet,
    controller,
    journal,
    anelf,
    connection,
    updater,
    settings,
    skins,
    behaviors,
    sound,
    questions,
    apiUrl: local.url,
    access,
    preferences,
    controlNotice: notice,
    dataDirectory: storage.data,
    secureStorage:
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
    quitting: () => quitting,
  });
  const stop = async () => {
    anelf.updateContext('stop');
    const pending: Promise<unknown>[] = [anelf.stop(), stopActions()];
    const results = await Promise.allSettled(pending);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
  };
  handle('app:snapshot', views.snapshot);
  handle('app:preferences', (input) => preferences.configure(input));
  handle('app:configure', (input) => connection.configure(input));
  handle('app:connect', () => connection.control('connect'));
  handle('app:disconnect', () => connection.control('disconnect'));
  handle('app:check-access', () => connection.check());
  handle('app:mcp-access', (input) =>
    panelAccess(access, input, local.url, () => !quitting && panel.isVisible()),
  );
  handle('app:reveal-mcp-token', () => (panel.isVisible() ? apiToken : ''));
  handle('app:copy-mcp', () =>
    clipboard.writeText(
      JSON.stringify(mcpConfiguration({ url: local.url, token: apiToken }), null, 2),
    ),
  );
  const checkTarget = (expected?: string) => {
    if (connection.updating) throw new Error('请等待连接配置完成');
    if (expected !== undefined && connection.revision !== expected)
      throw new Error('频道配置已更新，请重新确认目标');
  };
  handle('app:retry-context', (input) => {
    checkTarget(z.uuid().parse(input));
    return connection.control('retry_context').then(() => {});
  });
  handle('app:copy-message', (input) => {
    const { id, expectedRevision, codePart } = z
      .object({
        id: z.string(),
        expectedRevision: z.string(),
        codePart: z.number().int().nonnegative().optional(),
      })
      .strict()
      .parse(input);
    checkTarget(expectedRevision);
    const line = anelf.snapshot().messages.find((message) => message.id === id);
    if (!line) throw new Error('这条消息已不在当前对话中');
    if (codePart !== undefined) {
      const part = line.role === 'assistant' && replyParts(line.text)?.[codePart];
      if (!part || part.kind !== 'code') throw new Error('找不到这段代码，请重新选择');
      return clipboard.writeText(part.text);
    }
    return clipboard.writeText(line.text);
  });
  handle(
    'app:stop-turn',
    (input) => {
      const current = anelf.snapshot();
      if (current.busy && current.session === input) return anelf.stop();
    },
    true,
  );
  const recentReceipt = (input: unknown) => {
    const rowId = z.number().int().positive().parse(input);
    const receipt = panel.isVisible() ? journal.recentReceipt(rowId) : undefined;
    if (!receipt) throw new Error('这条记录已不在当前列表中');
    return receipt;
  };
  handle('app:receipt-results', (input) => recentReceipt(input).results);
  handle('app:copy-receipt', (input) => {
    const { rowId, answerIndex } = z
      .object({
        rowId: z.number().int().positive(),
        answerIndex: z.number().int().min(0).max(15).optional(),
      })
      .strict()
      .parse(input);
    const receipt = recentReceipt(rowId);
    const text = answerIndex === undefined ? receipt.id : receipt.results[answerIndex]?.answer;
    if (!text) throw new Error('没有可复制的回答');
    clipboard.writeText(text);
  });
  handle('app:cancel-batch', async (input) => {
    const { id, session } = z
      .object({ id: z.string().min(1), session: z.string().min(1) })
      .strict()
      .parse(input);
    const current = controller.get('external', id);
    if (current?.session === session) await controller.cancel('external', { id });
  });
  const composer = messageComposer([panelContents, petContents], () => connection.conversationKey);
  connection.on('state', composer.resetTarget);
  const answers = messageComposer(
    [panelContents, petContents],
    () => questions.current?.id,
    'answer',
  );
  questions.on('change', answers.resetTarget);
  handle('app:respond', (input) => {
    const response = z
      .object({
        id: z.uuid(),
        answer: z
          .string()
          .max(4000)
          .refine((text) => !!text.trim())
          .nullable(),
      })
      .strict()
      .parse(input);
    if (
      !panel.isVisible() ||
      response.id !== questions.current?.id ||
      Date.now() >= questions.current.expiresAt
    )
      throw new Error('这次提问已结束');
    petContents.send('pet:response', response);
  });
  handle(
    'app:send',
    (input) => {
      const { text, expectedRevision, editId } = z
        .object({
          text: z.string().max(16000),
          expectedRevision: z.string().optional(),
          editId: z.uuid().optional(),
        })
        .strict()
        .parse(input);
      checkTarget(expectedRevision);
      const send = () => anelf.send(text);
      return editId ? composer.submit(editId, text, send) : send();
    },
    true,
  );
  handle('app:send-guide', (input) => {
    const { includeToken, expectedRevision } = z
      .object({ includeToken: z.boolean(), expectedRevision: z.string() })
      .strict()
      .parse(input);
    checkTarget(expectedRevision);
    return anelf.sendGuide({ url: local.url, token: includeToken ? apiToken : '' });
  });
  handle('app:stop', stop, true);
  handle('pet:snapshot', () => ({ ...views.companion(), placement: desktop.placement() }), true);
  desktop.scale(skins.selection().scale);
  const listen = (name: string, action: (event: IpcMainEvent, ...args: unknown[]) => void) =>
    ipcMain.on(name, (event, ...args: unknown[]) => {
      if (!quitting) action(event, ...args);
    });
  listen('app:composer-edit', composer.edit);
  listen('app:composer-watch', composer.watch);
  listen('app:answer-composer-edit', answers.edit);
  listen('app:answer-composer-watch', answers.watch);
  listen('app:watch-draft', (event, enabled) => {
    if (event.sender !== panelContents || event.senderFrame !== panelContents.mainFrame) return;
    views.watchDraft(enabled === true);
  });
  listen('app:watch-receipts', (event, enabled) => {
    if (event.sender !== panelContents || event.senderFrame !== panelContents.mainFrame) return;
    views.watchReceipts(enabled === true);
  });
  const preview = (
    name: string,
    schema: z.ZodType<number>,
    apply: (value: number | null) => void,
  ) => {
    let active = false;
    const reset = () => {
      if (active && !petContents.isDestroyed()) apply(null);
      active = false;
    };
    panel.on('hide', reset);
    panelContents.on('did-start-loading', reset);
    panelContents.on('render-process-gone', reset);
    listen(name, (event, value) => {
      if (
        event.sender !== panelContents ||
        event.senderFrame !== panelContents.mainFrame ||
        petContents.isDestroyed()
      )
        return;
      if (value === null) return reset();
      const parsed = schema.safeParse(value);
      if (!parsed.success || !panel.isVisible()) return;
      active = true;
      apply(parsed.data);
    });
  };
  preview('app:preview-scale', appearanceSchema.shape.scale, (value) =>
    petContents.send('pet:preview-scale', value),
  );
  preview('app:preview-volume', volumeSchema, views.previewVolume);
  listen('app:show', (event, input: unknown, target) => {
    const view = panelViewSchema.safeParse(input);
    if (!view.success || (event.sender !== petContents && event.sender !== panelContents)) return;
    const replyId =
      view.data === 'history' && typeof target === 'string' ? anelf.replyTarget(target) : undefined;
    desktop.showPanel(view.data, replyId);
    if (replyId && typeof target === 'string')
      void anelf.dismissReply(target).catch(() => log('reply-dismiss-failed'));
  });
  listen('pet:focus', (event, focus: unknown) => {
    if (event.sender === petContents) {
      if (focus === true) pet.focus();
      else if (focus === false) pet.blur();
    }
  });
  listen('app:hide', (event) => {
    if (event.sender === panelContents) panel.hide();
  });
  listen('pet:position', (event, input: unknown) => {
    if (event.sender !== petContents) return;
    const point = petPlacementSchema.safeParse(input);
    if (point.success) desktop.position(point.data);
  });
  listen('pet:capture', (event, enabled: unknown) => {
    if (event.sender === petContents && typeof enabled === 'boolean') pointer.capture(enabled);
  });
  listen('pet:drag', (event, input: unknown) => {
    if (event.sender !== petContents || event.senderFrame !== petContents.mainFrame) return;
    if (input === null) drag.stop(true);
    else {
      const request = petDragSchema.safeParse(input);
      if (request.success) drag.start(request.data);
    }
  });
  const interaction = z.enum(['touch', 'drag', 'drop', 'drag_cancelled']);
  listen('pet:interaction', (event, input: unknown) => {
    if (event.sender !== petContents || event.senderFrame !== petContents.mainFrame) return;
    const parsed = interaction.safeParse(input);
    if (!parsed.success) return;
    if (parsed.data !== 'touch') desktop.dragEvent(parsed.data);
    anelf.updateContext(parsed.data);
  });
  listen('pet:regions', (event, input: unknown) => {
    if (event.sender !== petContents || event.senderFrame !== petContents.mainFrame) return;
    const regions = pointerRegionsSchema.safeParse(input);
    if (regions.success) pointer.setRegions(regions.data);
  });
  listen('pet:ready', (event) => {
    if (event.sender === petContents) driver.ready();
  });
  listen('pet:model-status', (event, input) => {
    if (event.sender !== petContents || event.senderFrame !== petContents.mainFrame) return;
    const status = modelStatusSchema.safeParse(input);
    if (status.success) controller.models.status(status.data);
  });
  ipcMain.on('pet:result', (event, id: unknown, result: unknown) => {
    if (event.sender === petContents && typeof id === 'string') driver.acknowledge(id, result);
  });
  const page = join(directory, '../renderer/index.html');
  await Promise.all([pet.loadFile(page, { query: { view: 'pet' } }), panel.loadFile(page)]);
  pet.showInactive();
  const tray = new Tray(
    nativeImage
      .createFromPath(join(directory, '../renderer', applicationIcon))
      .resize({ width: 24, height: 24 }),
  );
  const updateTip = () => {
    if (!quitting)
      tray.setToolTip(
        `${productName} · ${questions.current ? '有提问待回答，双击打开' : '桌面伙伴'}`,
      );
  };
  updateTip();
  questions.on('change', updateTip);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开控制浮层', click: () => desktop.showPanel() },
      { label: 'MCP 接入', click: () => desktop.showPanel('mcp') },
      {
        label: '显示 / 隐藏桌宠',
        click: () => (pet.isVisible() ? pet.hide() : pet.showInactive()),
      },
      { label: '移到鼠标所在屏幕', click: desktop.moveToCursor },
      { label: '重置桌宠位置', click: desktop.resetPlacement },
      {
        label: '停止当前动作',
        click: () => {
          void stop().catch((error) => log('stop-failed', String(error)));
        },
      },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ]),
  );
  tray.on('double-click', () => desktop.showPanel());
  app.on('second-instance', () => desktop.showPanel());
  app.on('activate', () => desktop.showPanel());
  app.on('before-quit', (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    shutdown.abort();
    views.close();
    void (async () => {
      try {
        const closing = await Promise.allSettled([
          access.close(),
          local.close(),
          controller.close(),
          connection.close(),
          updater.close(),
        ]);
        const failure = closing.find((result) => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      } catch (error) {
        log('shutdown-failed', String(error));
      } finally {
        tray.destroy();
        pet.destroy();
        panel.destroy();
        if (pendingInstaller) {
          try {
            await installUpdate(pendingInstaller, installation);
          } catch (error) {
            dialog.showErrorBox(
              '升级启动失败',
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        app.quit();
      }
    })();
  });
  await access.restore();
  if (quitting) return;
  publishConnection(data, local.url, apiToken);
  log('ready', local.url);
  if (
    settings.view().autoConnect &&
    !settings.view().recovery &&
    existsSync(join(data, 'settings.json'))
  )
    void connection.control('connect').catch((error) => log('connect-failed', String(error)));
  app.once('will-quit', () => log('quit'));
  if (process.env.EMBODIED_TEST) console.log(`EMBODIED_READY ${local.url}`);
}
