import { productName } from './product';

const grantPattern = /abm_[A-Za-z0-9_-]{43}/;
export function containsMcpCredential(value: string) {
  return grantPattern.test(value);
}
export function redactMcpCredentials(value: string, replacement = '〈已隐藏〉') {
  return value.replace(/abm_[A-Za-z0-9_-]{43}/g, replacement);
}
export function incompleteMcpCredential(value: string) {
  return value.slice(-46).match(/(?:abm_[A-Za-z0-9_-]{0,42}|abm|ab|a)$/)?.[0].length ?? 0;
}
export function directMcpPath(credential: string) {
  return '/agent/abm_' + credential + '/mcp';
}
export function isDirectMcpPath(path: string) {
  return /^\/agent\/abm_[A-Za-z0-9_-]{43}\/mcp$/.test(path);
}

export interface LocalControlConnection {
  url: string;
  token: string;
}

/** Describes the running instance for a Streamable HTTP MCP client. */
export function mcpConfiguration({ url, token }: LocalControlConnection) {
  return {
    mcpServers: {
      [productName]: {
        type: 'http',
        url: new URL('/mcp', url).href,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  };
}
