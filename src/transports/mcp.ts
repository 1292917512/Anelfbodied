import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PROTOCOL, cancelSchema, commandSchema } from '../protocol/schema';
import {
  actionKinds,
  hasAudio,
  modelActionCounts,
  type ModelCapabilities,
} from '../protocol/model';
import type { ControlService } from '../runtime/ports';
import { productName, version } from '../shared/product';
import { mcpResult as result, type McpExtension } from './mcp-extension';

const discovery = z
  .object({
    compact: z.boolean().optional(),
    kind: z.enum([...actionKinds, 'audio']).optional(),
    query: z.string().trim().max(80).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(40).optional(),
  })
  .strict();

function modelPage(
  model: ModelCapabilities,
  { kind, query, offset = 0, limit = 12 }: z.infer<typeof discovery>,
) {
  const needle = query?.toLowerCase();
  const matches = model.actions
    .map((action, index) => ({ ...action, index }))
    .filter((action) => !kind || (kind === 'audio' ? hasAudio(action) : action.kind === kind))
    .filter(
      (action) =>
        !needle ||
        action.name.toLowerCase().includes(needle) ||
        action.description.toLowerCase().includes(needle),
    );
  const actions = matches.slice(offset, offset + limit);
  const behaviors = new Set(model.behaviors?.map(({ id }) => id));
  return {
    name: model.name,
    type: model.type,
    status: model.status,
    revision: model.revision,
    detail: model.detail,
    counts: modelActionCounts(model.actions),
    bindings: Object.fromEntries(
      Object.entries(model.bindings).filter(([key]) => behaviors.has(key)),
    ),
    actions,
    total: matches.length,
    offset,
    ...(offset + limit < matches.length ? { nextOffset: offset + limit } : {}),
  };
}

/** MCP tools delegate to the same controller as protocol messages. */
export function createMcp(
  controller: ControlService,
  owner = 'external',
  extensions: readonly McpExtension[] = [],
): McpServer {
  const server = new McpServer(
    { name: 'desktop-embodied', title: productName, version },
    {
      instructions:
        'Control the AnelfBodied companion, not the operating system or other applications. ' +
        'Use actions when they help the current task; ordinary conversation does not require animation. ' +
        'For ordinary actions call pet_execute once with a fresh id and commands. Use pet_capabilities({compact:true}) to discover skin actions. ' +
        'Use perform only with a discovered name, the current model.revision and model.status ready. ' +
        'Keep the same session for related batches. The optional batchTemplate sets a fixed deadline. ' +
        'Allow the client timeout to cover queueing, action durations and any user answer. ' +
        'Read receipts to confirm completion; ask answers are in the corresponding results entry. ' +
        'After an interrupted call, query pet_state with the original id before deciding what to do. Never blindly replay uncertain work. ' +
        'Use pet_cancel for your own batch or task session; do not undo user takeover by automatically moving the pet back.',
    },
  );
  server.registerTool(
    'pet_capabilities',
    {
      description:
        'Use compact:true for 12 model.actions, or filter by kind (audio includes voiced motions), query (name or description), offset and limit (1–40). Follow model.nextOffset with the same filters. index always refers to the full list. No arguments returns all actions and command schemas. Refresh on model change. Optional batchTemplate gives fixed fields for one batch.',
      inputSchema: discovery,
      annotations: { readOnlyHint: true },
    },
    async (options) => {
      const capabilities = controller.capabilities();
      const serverTimeMs = Date.now();
      const { compact, ...filters } = options;
      const paged = compact || Object.keys(filters).length > 0;
      return result({
        serverTimeMs,
        batchTemplate: {
          protocol: capabilities.protocol,
          id: randomUUID(),
          session: randomUUID(),
          expiresAt: serverTimeMs + capabilities.limits.maxLifetimeMs,
        },
        ...(paged
          ? {
              protocol: capabilities.protocol,
              limits: capabilities.limits,
              model: capabilities.model && modelPage(capabilities.model, options),
            }
          : capabilities),
      });
    },
  );
  server.registerTool(
    'pet_execute',
    {
      description:
        'Send a fresh unique id and 1–16 sequential commands. Defaults to desktop-pet/1, session=id, five minutes from acceptance. Optional expiresAt is Unix ms within five minutes. Use emotion with say/ask, caption with a discovered perform action. Waits for the terminal receipt, including partial results and ask answers. After interruption read pet_state first. Only retry identical input, never replay uncertain work.',
      inputSchema: commandSchema.partial({ protocol: true, session: true, expiresAt: true }),
    },
    async (command, extra) => {
      controller.submit(owner, {
        ...command,
        protocol: command.protocol ?? PROTOCOL,
        session: command.session ?? command.id,
        expiresAt: command.expiresAt ?? controller.commandDeadline(owner, command.id),
      });
      const cancel = () => {
        void controller.cancel(owner, { id: command.id });
      };
      extra.signal.addEventListener('abort', cancel, { once: true });
      try {
        if (extra.signal.aborted) cancel();
        return result(await controller.wait(owner, command.id));
      } finally {
        extra.signal.removeEventListener('abort', cancel);
      }
    },
  );
  server.registerTool(
    'pet_cancel',
    {
      description:
        'Cancel your own batch by id or task by session, wait for execution cleanup, and return partial receipts. Supplying both filters by both. Sessions reject late commands for five minutes after cancellation. An empty receipts array means no active match, not that nothing ever ran; query pet_state for the original id.',
      inputSchema: cancelSchema,
    },
    async (input) => result({ receipts: await controller.cancel(owner, input) }),
  );
  server.registerTool(
    'pet_state',
    {
      description:
        'Read recent receipts or query one command by its original id. Returns receipts only, not a screenshot, live coordinates or channel status. Reading never re-executes work. Use this after a timeout or disconnection; an empty result is not proof of success.',
      inputSchema: z.object({ id: z.string().optional() }),
      annotations: { readOnlyHint: true },
    },
    async ({ id }) =>
      result({
        receipts: id ? [controller.get(owner, id)].filter(Boolean) : controller.list(owner),
      }),
  );
  extensions.forEach((register) => register(server));
  return server;
}
