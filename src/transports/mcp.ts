import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { PROTOCOL, cancelSchema, commandSchema, receiptQuerySchema } from '../protocol/schema';
import { actionKinds, matchingActions, modelActionCounts } from '../model/action-search';
import type { ModelCapabilities } from '../protocol/model';
import type { ControlService } from '../runtime/ports';
import { productName, version } from '../shared/product';
import { mcpResult as result, type McpExtension } from './mcp-extension';

const waitMs = z.number().int().min(0).max(30000).optional();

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
  const matches = matchingActions(model.actions, query, kind);
  const actions = matches
    .slice(offset, offset + limit)
    .map((index) => ({ ...model.actions[index]!, index }));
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
        'For a long sequence or question, set waitMs:0 and follow the same id with pet_state({id,waitMs:15000}). ' +
        'Read receipts to confirm completion; ask answers are in the corresponding results entry. ' +
        'After an interrupted call, query pet_state with the original id before deciding what to do. Never blindly replay uncertain work. ' +
        'Use pet_cancel for your own batch or task session. Respect user takeover. ' +
        extensions
          .map((extension) => extension.instructions)
          .filter(Boolean)
          .join(' '),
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
        'Send a fresh unique id and 1–16 sequential commands. Defaults to desktop-pet/1, session=id, five minutes from acceptance. Optional expiresAt is Unix ms within five minutes. Use emotion with say/ask, caption with perform. Waits for the terminal receipt by default. Optional waitMs (0–30000) returns the current receipt sooner without stopping work. For accepted/running or interrupted calls check pet_state by id, never replay uncertain work.',
      inputSchema: commandSchema
        .partial({ protocol: true, session: true, expiresAt: true })
        .extend({ waitMs }),
    },
    async ({ waitMs, ...command }, extra) => {
      extra.signal.throwIfAborted();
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
        return result(
          await controller.wait(
            owner,
            command.id,
            waitMs === undefined ? undefined : { waitMs, signal: extra.signal },
          ),
        );
      } finally {
        extra.signal.removeEventListener('abort', cancel);
      }
    },
  );
  server.registerTool(
    'pet_cancel',
    {
      description:
        'Cancel your own batch by id or task by session, wait for execution cleanup, and return partial receipts. Supplying both cancels only their matching batch. Cancelling by session alone blocks late commands for five minutes. An empty list means no active match. Check pet_state for the original id.',
      inputSchema: cancelSchema,
    },
    async (input) => result({ receipts: await controller.cancel(owner, input) }),
  );
  server.registerTool(
    'pet_state',
    {
      description:
        'Read receipts. For a list, filter by exact session, limit to the newest 1–100 matches, and use compact=true to omit answers and details. For one full result (including ask answers), use id and optional waitMs (0–30000). Timing out or cancelling this read leaves the job running. An empty list cannot confirm success.',
      inputSchema: receiptQuerySchema
        .extend({ id: commandSchema.shape.id.optional(), waitMs })
        .refine(({ id, waitMs }) => waitMs === undefined || !!id, 'waitMs requires id')
        .refine(
          ({ id, session, limit, compact }) =>
            !id || (session === undefined && limit === undefined && compact === undefined),
          'List filters cannot be used with id',
        ),
      annotations: { readOnlyHint: true },
    },
    async ({ id, waitMs, ...query }, extra) => {
      if (!id) return result({ receipts: controller.list(owner, query) });
      const receipt = controller.get(owner, id);
      if (!receipt) return result({ receipts: [] });
      const latest = waitMs
        ? await controller.wait(owner, id, { waitMs, signal: extra.signal })
        : receipt;
      return result({ receipts: [latest] });
    },
  );
  extensions.forEach((register) => register(server));
  return server;
}
