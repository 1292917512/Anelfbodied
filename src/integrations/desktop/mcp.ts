import { z } from 'zod';
import { desktopPositionSchema } from '../../contracts/pointer';
import {
  desktopPatchSchema,
  panelViewSchema,
  locationSchema,
  updateActionSchema,
  type UpdateAction,
  type Location,
} from '../../contracts/desktop';
import type { UpdateState } from '../../contracts/update';
import { mcpExtension, mcpResult as result } from '../../transports/mcp-extension';
import { libraryMcp, type LibraryOperations } from './library';

const controlSchema = z
  .object({
    action: z.enum([
      'show',
      'hide',
      'open_panel',
      'close_panel',
      'move_to_cursor',
      'set_position',
      'reset_position',
      'reload_model',
      'stop_preview',
      'stop',
      'open_location',
      'quit',
    ]),
    view: panelViewSchema.optional(),
    position: desktopPositionSchema.optional(),
    location: locationSchema.optional(),
  })
  .strict();
export type DesktopCommand = z.infer<typeof controlSchema>;

export interface DesktopOperations extends LibraryOperations {
  windows(): object;
  control(request: DesktopCommand): void | Promise<void>;
  updateState(): UpdateState;
  update(action: UpdateAction, signal?: AbortSignal): Promise<void>;
}

const locationNames: Record<Location, string> = {
  data: '应用数据目录',
  skins: '皮肤目录',
  'skin-guide': '皮肤说明文档',
};
export const desktopMcp = (ops: DesktopOperations) =>
  mcpExtension(
    'Use pet_desktop_state to inspect the desktop and pet_configure_desktop to change its settings directly. No conversation connection is required. Read settings.revision before writing. Keep credentials private.',
    (server) => {
      const updateState = () => {
        const { phase, currentVersion, nextVersion, received, total, supported } =
          ops.updateState();
        return { phase, currentVersion, nextVersion, received, total, supported };
      };
      const snapshot = () =>
        result({ settings: ops.preferences.snapshot(), ...ops.windows(), update: updateState() });
      server.registerTool(
        'pet_desktop_state',
        {
          description:
            'Read installed skins, current settings, behavior defaults, overrides and effective bindings, sound, windows, model and updater. settings.revision is for preferences. model.revision is for perform.',
          annotations: { readOnlyHint: true },
        },
        async () => snapshot(),
      );
      server.registerTool(
        'pet_configure_desktop',
        {
          description:
            'Apply only the supplied settings. Use expectedRevision from pet_desktop_state. Select installed skinId, set scale (1 = 100%), volume (0 mutes while remembering the previous level), muted and per-skin bindings. A binding maps a behavior id to a discovered action name, empty string disables it, null restores the default. expectedSkinId guards the previous selection. Re-read model actions after switching.',
          inputSchema: desktopPatchSchema,
        },
        async (input, extra) => {
          extra.signal.throwIfAborted();
          ops.preferences.configure(input);
          return snapshot();
        },
      );
      server.registerTool(
        'pet_desktop_control',
        {
          description:
            'Show or hide the pet, open_panel (view mcp for access, settings for chat setup, history, receipts or appearance), close_panel, move_to_cursor, reset_position, reload_model, stop_preview or stop desktop actions. To save placement use set_position with position {x,y} from 0 to 1 (left to right, top to bottom) and optional position.displayId from pet.displays. For temporary motion use pet_execute move. stop leaves chat running. open_location (requires location) and quit require local approval.',
          inputSchema: controlSchema,
        },
        async (input, extra) => {
          const { action, view, location, position } = input;
          if ((action === 'set_position') !== !!position)
            throw new Error('请仅在 set_position 时提供 position');
          if (view !== undefined && action !== 'open_panel')
            throw new Error('仅 open_panel 可指定 view');
          if ((action === 'open_location') !== !!location)
            throw new Error('请仅在 open_location 时提供 location');
          if (location) await ops.approve(`在本机打开${locationNames[location]}？`, extra.signal);
          if (action === 'quit')
            await ops.approve('退出桌面伙伴？本机及远程 MCP 连接都将关闭。', extra.signal);
          extra.signal.throwIfAborted();
          try {
            await ops.control(input);
          } catch {
            if (action === 'set_position')
              throw new Error('无法设置位置，请确认屏幕可用、桌宠未在移动或拖动，并检查写入权限');
            throw new Error('桌面操作未完成，请检查桌面状态');
          }
          return snapshot();
        },
      );
      libraryMcp(ops)(server);
      server.registerTool(
        'pet_update',
        {
          description:
            'Read update state, check, download, cancel or install a verified desktop update. Check supported first. Installation requires approval on the desktop and restarts the app.',
          inputSchema: z.object({ action: updateActionSchema.or(z.literal('state')) }).strict(),
        },
        async ({ action }, extra) => {
          const state = updateState();
          if (action === 'state') return result(state);
          if (!state.supported) throw new Error('当前版本不支持应用内更新');
          if (action === 'install') {
            if (state.phase !== 'ready') throw new Error('请先完成下载');
            await ops.approve(`安装 ${state.nextVersion} 并退出桌面伙伴？`, extra.signal);
            const latest = updateState();
            if (latest.phase !== 'ready' || latest.nextVersion !== state.nextVersion)
              throw new Error('可用版本已变化，请重新检查');
          }
          extra.signal.throwIfAborted();
          try {
            await ops.update(action, extra.signal);
          } catch {
            throw new Error('更新操作未完成，请检查更新状态');
          }
          return result(updateState());
        },
      );
    },
  );
