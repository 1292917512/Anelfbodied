import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { cancelSchema, commandSchema } from '../protocol/schema';
import type { ControlService } from '../runtime/ports';
import { productName, version } from '../shared/product';
import { mcpResult as result, type McpExtension } from './mcp-extension';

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
        'Start with pet_capabilities: actions contains common operation schemas; model.actions contains the active skin content. ' +
        'Use perform only with a discovered name, the current model.revision and model.status ready. ' +
        'For a new pet_execute batch copy the four top-level fields from a fresh pet_capabilities.batchTemplate and add commands. Keep the task session for related batches. ' +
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
        'Discover actions (common schemas), model.actions (skin content), model readiness, revision, bindings and suggested durations. For one new batch, copy batchTemplate fields into pet_execute and add commands. The template uses the desktop clock and expires in five minutes. Refresh after a skin change. Use perform only with a discovered name, current revision and ready model.',
      annotations: { readOnlyHint: true },
    },
    async () => {
      const capabilities = controller.capabilities();
      const serverTimeMs = Date.now();
      return result({
        serverTimeMs,
        batchTemplate: {
          protocol: capabilities.protocol,
          id: randomUUID(),
          session: randomUUID(),
          expiresAt: serverTimeMs + capabilities.limits.maxLifetimeMs,
        },
        ...capabilities,
      });
    },
  );
  server.registerTool(
    'pet_execute',
    {
      description:
        'Execute a top-level batch. Copy protocol, id, session and expiresAt from a fresh pet_capabilities.batchTemplate and add 1–16 sequential commands. Expiry is in Unix milliseconds, at most five minutes, including queueing and execution. Waits for a terminal receipt. Read results for partial progress and the actual ask answer. After interruption query pet_state first. A retry must reuse the entire original batch including expiresAt. Never blindly replay unknown work.',
      inputSchema: commandSchema,
    },
    async (command, extra) => {
      controller.submit(owner, command);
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
