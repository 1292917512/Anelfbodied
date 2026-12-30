import { clipboard } from 'electron';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { McpAccess } from '../application/mcp-access';
import { accessRequestSchema } from '../contracts/mcp-access';
import { McpLink } from '../transports/mcp-link';
import { startLanServer } from '../transports/http';
import type { McpExtension } from '../transports/mcp-extension';
import type { ControlService } from '../runtime/ports';
import { replaceFile } from '../storage/replace-file';

export function createMcpAccess(
  file: string,
  key: string,
  controller: ControlService,
  extensions: () => readonly McpExtension[],
) {
  const localLink = new McpLink((count) => access.sessionsChanged('local', count));
  const cert = process.env.EMBODIED_MCP_TLS_CERT;
  const privateKey = process.env.EMBODIED_MCP_TLS_KEY;
  const access: McpAccess = new McpAccess(key, {
    local: localLink,
    transport:
      cert && privateKey
        ? 'https'
        : cert !== undefined || privateKey !== undefined
          ? 'incomplete'
          : 'http',
    interfaces: () =>
      Object.values(networkInterfaces()).flatMap(
        (items) =>
          items
            ?.filter((item) => item.family === 'IPv4' && !item.internal)
            .map((item) => item.address) ?? [],
      ),
    read: () => {
      if (!existsSync(file)) return;
      if (statSync(file).size > 8192) throw new Error('接入设置无效');
      return JSON.parse(readFileSync(file, 'utf8'));
    },
    save: (grants) => replaceFile(file, JSON.stringify(grants)),
    async listen(settings) {
      const link = new McpLink((count) => access.sessionsChanged('lan', count));
      const tls =
        cert && privateKey
          ? { cert: readFileSync(cert), key: readFileSync(privateKey) }
          : undefined;
      const listener = await startLanServer(controller, settings, link, extensions(), tls);
      return { replace: (path) => link.replace(path), close: listener.close };
    },
  });
  return { access, localLink };
}

/** The panel requests a copy and receives only success or a redacted error. */
export async function panelAccess(
  access: McpAccess,
  input: unknown,
  localUrl: string,
  visible: () => boolean,
) {
  if (!visible()) throw new Error('请在接入设置中操作');
  const { action, lan, expectedRevision } = accessRequestSchema.parse(input);
  if (action === 'refresh') access.refresh();
  else if (action === 'retry_save') await access.retrySave(expectedRevision);
  else if (action !== 'copy_lan')
    await access.change({
      action: action === 'copy_local' ? 'issue_local' : action,
      expectedRevision,
      lan,
    });
  if (action === 'copy_local' || action === 'copy_lan' || action === 'enable_lan') {
    if (!visible()) throw new Error('请重新打开接入设置复制地址');
    if (
      action === 'copy_lan' &&
      expectedRevision &&
      expectedRevision !== access.snapshot().revision
    )
      throw new Error('局域网接入已变化，请重新确认');
    const address = access.address(action === 'copy_local' ? 'local' : 'lan', localUrl);
    try {
      await clipboard.writeText(address);
    } catch {
      throw new Error('无法复制地址，请检查接入状态和剪贴板');
    }
  }
  return access.snapshot();
}
