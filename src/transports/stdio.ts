import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { stdioTarget } from './stdio-target';
import { productName, version } from '../shared/product';

/** A stdio gateway attaches to the running desktop instance without starting a second pet. */
const { url, requestInit } = stdioTarget(process.env);
const client = new Client({ name: 'embodied-stdio-gateway', title: productName, version });
const upstream = new StreamableHTTPClientTransport(url, { requestInit });
try {
  await client.connect(upstream);
} catch {
  await client.close().catch(() => {});
  throw new Error('MCP connection failed. Check the desktop, access address and network.');
}
const server = new Server(
  { name: 'desktop-embodied', title: productName, version },
  { capabilities: { tools: {} }, instructions: client.getInstructions() },
);
server.setRequestHandler(ListToolsRequestSchema, () => client.listTools());
server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
  client.callTool(request.params, undefined, { signal: extra.signal, timeout: 330000 }),
);
server.onclose = () => {
  void upstream
    .terminateSession()
    .catch(() => {})
    .then(() => client.close())
    .catch(() => {});
};
// The SDK's stdio transport reads data but does not close itself on the parent's EOF.
process.stdin.once('end', () => {
  void server.close().catch(() => {});
});
await server.connect(new StdioServerTransport());
