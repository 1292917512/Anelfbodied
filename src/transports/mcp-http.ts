import { randomUUID } from 'node:crypto';
import express, { type Express, type RequestHandler, type Response } from 'express';
import type { McpLink } from './mcp-link';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import type { ControlService } from '../runtime/ports';
import { createMcp } from './mcp';
import type { McpExtension } from './mcp-extension';

function finish(response: Response, status: number) {
  if (response.writableEnded || response.destroyed) return;
  if (!response.headersSent) response.status(status);
  response.end();
}

/** Retains bounded MCP sessions so SDK cancellation reaches the original tool call. */
export function mountMcp(
  app: Express,
  controller: ControlService,
  extensions: readonly McpExtension[] = [],
  link?: McpLink,
): () => Promise<void> {
  const sessions = new Map<
    string,
    {
      transport: StreamableHTTPServerTransport;
      close(): Promise<void>;
      touched: number;
      active: Set<Response>;
    }
  >();
  let initializing = 0;
  let closing = false;
  let generation = 0;
  const remove = (id?: string) => {
    if (!id) return;
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    // The SDK aborts the tool and drops its pending JSON resolver on DELETE.
    // Complete only that session's outstanding HTTP calls, never the DELETE itself.
    for (const response of session.active) finish(response, 404);
    session.active.clear();
    link?.sessionsChanged(sessions.size);
  };
  const open = new Set<Response>();
  const reset = async () => {
    generation++;
    // Also finish requests waiting for a JSON result or an incomplete request body.
    for (const response of open) finish(response, 401);
    open.clear();
    await Promise.allSettled([...sessions.values()].map((session) => session.close()));
  };
  const unwatch = link?.onReplace(() => {
    void reset();
  });
  const handle: RequestHandler = async (req, res) => {
    if (res.writableEnded || res.destroyed) return;
    const current = generation;
    if (link && res.locals.grant !== current) {
      res.status(401).end();
      return;
    }
    if (closing) {
      res.status(503).end();
      return;
    }
    const id = req.headers['mcp-session-id'];
    if (id !== undefined) {
      const session = typeof id === 'string' ? sessions.get(id) : undefined;
      if (!session) {
        res.status(404).json({ error: 'MCP session not found; initialize again' });
        return;
      }
      if (req.method !== 'DELETE') {
        if (session.active.size >= 32) {
          res.status(429).end();
          return;
        }
        session.active.add(res);
        res.once('close', () => {
          session.active.delete(res);
          session.touched = Date.now();
        });
      }
      session.touched = Date.now();
      await session.transport.handleRequest(req, res, req.body);
      return;
    }
    if (req.method !== 'POST' || !isInitializeRequest(req.body)) {
      res.status(400).json({ error: 'Initialize an MCP session first' });
      return;
    }
    if (sessions.size + initializing >= 16) {
      // A crashed client may never send DELETE. Reclaim only idle sessions, oldest first.
      const idle = [...sessions.values()]
        .filter((s) => !s.active.size)
        .sort((a, b) => a.touched - b.touched)[0];
      if (!idle) {
        res.status(503).json({ error: 'MCP session capacity reached' });
        return;
      }
      void idle.close().catch(() => {});
    }
    initializing++;
    const mcp = createMcp(controller, 'external', extensions);
    const session = {
      transport: new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          if (closing || current !== generation) {
            void session.close().catch(() => {});
            return;
          }
          sessions.set(id, session);
          link?.sessionsChanged(sessions.size);
        },
      }),
      touched: Date.now(),
      active: new Set([res]),
      close: async () => {
        remove(session.transport.sessionId);
        await mcp.close();
      },
    };
    try {
      await mcp.connect(session.transport);
      if (closing || current !== generation) return;
      const onclose = session.transport.onclose;
      session.transport.onclose = () => {
        onclose?.();
        remove(session.transport.sessionId);
      };
      await session.transport.handleRequest(req, res, req.body);
    } finally {
      initializing--;
      session.active.delete(res);
      if (!session.transport.sessionId) await session.close();
    }
  };
  if (link) {
    app.all(
      /^\/agent(?:\/|$)/,
      (req, res, next) => {
        if (!link.authorize(req.originalUrl)) {
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
        // Do not pass the address credential into the SDK, error pages or tool context.
        req.url = req.originalUrl = '/mcp';
        res.locals.grant = generation;
        open.add(res);
        res.once('close', () => open.delete(res));
        next();
      },
      express.json({ limit: '64kb' }),
      handle,
    );
  } else app.all('/mcp', handle);
  const timer = setInterval(() => {
    for (const session of sessions.values())
      if (!session.active.size && session.touched < Date.now() - 15 * 60000)
        void session.close().catch(() => {});
  }, 30000);
  timer.unref();
  return async () => {
    closing = true;
    clearInterval(timer);
    unwatch?.();
    await reset();
  };
}
