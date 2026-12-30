import { privateAddress } from '../contracts/mcp-access';
import { isDirectMcpPath } from '../shared/mcp-configuration';

/** Never send the local bearer to a dedicated address or follow a redirect with credentials. */
export function stdioTarget(env: NodeJS.ProcessEnv): { url: URL; requestInit: RequestInit } {
  const direct = env.EMBODIED_MCP_URL;
  const raw = (direct ?? env.EMBODIED_URL)?.trim();
  if (!raw) throw new Error('Set EMBODIED_MCP_URL or the local EMBODIED_URL and EMBODIED_TOKEN');
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    throw new Error('Invalid MCP address');
  }
  if (
    !['http:', 'https:'].includes(target.protocol) ||
    target.username ||
    target.password ||
    /[?#\\\s]/.test(raw)
  )
    throw new Error('Invalid MCP address');
  const local = ['localhost', '127.0.0.1'].includes(target.hostname);
  if (direct !== undefined) {
    if (
      !isDirectMcpPath(target.pathname) ||
      (!local && !privateAddress.safeParse(target.hostname).success)
    )
      throw new Error('Use the private address copied from the MCP panel');
    return { url: target, requestInit: { redirect: 'error' } };
  }
  if (!local || !env.EMBODIED_TOKEN)
    throw new Error('The bearer gateway requires the local desktop URL and token');
  return {
    url: new URL('/mcp', target),
    requestInit: { redirect: 'error', headers: { Authorization: 'Bearer ' + env.EMBODIED_TOKEN } },
  };
}
