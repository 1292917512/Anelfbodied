import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export type McpExtension = ((server: McpServer) => void) & { instructions?: string };
export function mcpExtension(instructions: string, register: McpExtension): McpExtension {
  return Object.assign(register, { instructions });
}
export const mcpResult = (value: object) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
  structuredContent: { ...value },
});
