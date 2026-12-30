import { z } from 'zod';
import {
  configureConnectionSchema,
  connectionActionSchema,
  type ConnectionControl,
} from './contracts';
import {
  mcpResult as result,
  mcpExtension,
  type McpExtension,
} from '../../transports/mcp-extension';

/** Adds Anelf channel tools to an authenticated MCP server. */
export const anelfMcp = (connection: ConnectionControl): McpExtension =>
  mcpExtension(
    'The optional Anelf channel is the conversation window. Use pet_connection_state and pet_configure_connection to set its target and preferences. Never send control links or credentials in chat.',
    (server) => {
      server.registerTool(
        'pet_connection_state',
        {
          description:
            'Read the saved Anelf channel, effectiveSkill (including the default), connection status and settings revision. An online channel alone does not confirm a working skill or MCP binding. Use pet_connection_check only for explicit diagnostics. Credentials are never returned.',
          annotations: { readOnlyHint: true },
        },
        async () => result(connection.snapshot()),
      );
      server.registerTool(
        'pet_connection_check',
        {
          description:
            'On explicit request, check the selected Anelf skill and its linked MCP tools in the configured session. Calls get_skill (counts one skill read) and, for one matching binding, pet_capabilities through the Anelf SDK. May require approval. No chat, setup changes or actions. Only ready confirms an active group and matching local model. For inactive, respect deactivated groups; otherwise activate mcp:<server> as needed. Use the returned tool names, including any server prefix.',
        },
        async (extra) => result(await connection.check(extra.signal)),
      );
      server.registerTool(
        'pet_configure_connection',
        {
          description:
            'Optional Anelf channel setup. MCP controls work independently. Use the HTTP(S) API channel baseUrl and its own token. A changed URL clears the previous token. Set userId, sessionId, skillName (empty for default) and shareContext (only when requested, reset on target change). connect defaults to true. connect:false saves offline and disables autoConnect unless overridden. autoConnect controls startup. Read pet_connection_state for expectedRevision and verify connection.status. Stop busy turns before editing. Cancellation does not undo saved settings.',
          inputSchema: configureConnectionSchema,
        },
        async (input, extra) => result(await connection.configure(input, extra.signal)),
      );
      server.registerTool(
        'pet_connection_control',
        {
          description:
            'Connect the saved conversation channel, disconnect its event stream, stop the current conversation turn, or retry_context when online with shareContext enabled. Disconnect leaves the remote turn running. Check busy in pet_connection_state. Initial attempts return online/error. Only previously established connections automatically reconnect.',
          inputSchema: z.object({ action: connectionActionSchema }),
        },
        async ({ action }, extra) => result(await connection.control(action, extra.signal)),
      );
    },
  );
