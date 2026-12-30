import express from 'express';
import { createServer, type Server } from 'node:http';
import { createServer as createSecureServer, type Server as SecureServer } from 'node:https';
import { privateAddress, lanSettingsSchema, type LanSettings } from '../contracts/mcp-access';
import type { McpLink } from './mcp-link';
import { timingSafeEqual } from 'node:crypto';
import { z, ZodError } from 'zod';
import { cancelSchema, ControlError, receiptQuerySchema } from '../protocol/schema';
import type { ControlService } from '../runtime/ports';
import { mountMcp } from './mcp-http';
import type { McpExtension } from './mcp-extension';

const receiptQuery = receiptQuerySchema.extend({
  limit: z
    .string()
    .regex(/^[1-9]\d{0,2}$/)
    .transform(Number)
    .pipe(receiptQuerySchema.shape.limit.unwrap())
    .optional(),
  compact: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export interface LocalServer {
  server: Server | SecureServer;
  url: string;
  close(): Promise<void>;
}
function protectedApp(allowed: (req: express.Request) => boolean) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    if (
      req.headers.origin !== undefined ||
      req.headers['sec-fetch-mode'] === 'navigate' ||
      !allowed(req)
    ) {
      res.status(403).json({ error: 'origin_denied' });
      return;
    }
    next();
  });
  return app;
}

function finishRoutes(app: express.Express) {
  // Express' default HTML includes the requested path. A direct address must never be echoed.
  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found' });
  });
  app.use(
    (error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (res.writableEnded || res.destroyed) return;
      if (res.headersSent) {
        res.end();
        return;
      }
      void next;
      const parseStatus =
        error &&
        typeof error === 'object' &&
        'status' in error &&
        [400, 413, 415].includes(Number(error.status))
          ? Number(error.status)
          : 500;
      const status =
        error instanceof ControlError
          ? error.httpStatus
          : error instanceof ZodError
            ? 422
            : parseStatus;
      res.status(status).json({
        error: error instanceof ControlError ? error.code : 'invalid_request',
        message:
          error instanceof ControlError || error instanceof ZodError
            ? error.message
            : status === 500
              ? 'Control request failed'
              : 'Invalid request',
      });
    },
  );
}

export async function startServer(
  controller: ControlService,
  token: string,
  port = 0,
  extensions: readonly McpExtension[] = [],
  link?: McpLink,
): Promise<LocalServer> {
  if (token.length < 24) throw new Error('Local control token must contain at least 24 characters');
  const app = protectedApp((req) =>
    /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? ''),
  );
  const closeLink = link && mountMcp(app, controller, extensions, link);
  const expected = Buffer.from(token);
  app.use((req, res, next) => {
    const provided = Buffer.from(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      res.status(401).json({ error: 'unauthorized' });
      return;
    }
    next();
  });
  app.use(express.json({ limit: '64kb' }));
  app.get('/v1/capabilities', (_req, res) => {
    res.json(controller.capabilities());
  });
  app.post('/v1/commands', (req, res) => {
    res.status(202).json(controller.submit('external', req.body));
  });
  app.get('/v1/receipts', (req, res) => {
    res.json({ receipts: controller.list('external', receiptQuery.parse(req.query)) });
  });
  app.get('/v1/receipts/:id', (req, res) => {
    const receipt = controller.get('external', req.params.id);
    if (!receipt) throw new ControlError('not_found', 'Command not found', 404);
    res.json(receipt);
  });
  app.post('/v1/cancel', async (req, res) => {
    res.json({ receipts: await controller.cancel('external', cancelSchema.parse(req.body)) });
  });
  const closeMcp = mountMcp(app, controller, extensions);
  finishRoutes(app);
  return listen(createServer(app), '127.0.0.1', port, false, async () => {
    await Promise.all([closeMcp(), closeLink?.()]);
  });
}

/** An entirely separate application: no REST, bearer endpoint or wildcard binding on the LAN. */
export function lanMcpApp(
  controller: ControlService,
  settings: LanSettings,
  link: McpLink,
  extensions: readonly McpExtension[],
) {
  const { host, port, peer } = lanSettingsSchema.parse(settings);
  const app = protectedApp((req) => {
    const remote = req.socket.remoteAddress;
    return (
      req.headers.host === `${host}:${port}` &&
      privateAddress.safeParse(remote).success &&
      (!peer || peer === remote)
    );
  });
  const close = mountMcp(app, controller, extensions, link);
  finishRoutes(app);
  return { app, close };
}
export async function startLanServer(
  controller: ControlService,
  settings: LanSettings,
  link: McpLink,
  extensions: readonly McpExtension[],
  tls?: { cert: Buffer; key: Buffer },
): Promise<LocalServer> {
  const { app, close } = lanMcpApp(controller, settings, link, extensions);
  let server;
  try {
    server = tls ? createSecureServer({ ...tls, minVersion: 'TLSv1.2' }, app) : createServer(app);
  } catch {
    await close();
    throw new Error('无法加载 MCP 证书和私钥');
  }
  return listen(server, settings.host, settings.port, !!tls, close);
}
async function listen(
  server: Server | SecureServer,
  host: string,
  port: number,
  secure: boolean,
  closeMcp: () => Promise<void>,
): Promise<LocalServer> {
  server.requestTimeout = 150000;
  server.headersTimeout = 15000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  }).catch(async (error: unknown) => {
    // No client can have connected, but the MCP session reaper is already running.
    await closeMcp();
    throw error;
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Local server did not bind a TCP port');
  return {
    server,
    url: `${secure ? 'https' : 'http'}://${host}:${address.port}`,
    close: async () => {
      await closeMcp();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
