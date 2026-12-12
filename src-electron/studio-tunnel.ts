import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type RemoteTunnelRouteRule,
} from '@nimiplatform/kit/shell/electron/main';
import type { ProductionController } from './production-controller.js';
import { MediaUploads } from './media-upload.js';

export type ManifestTunnelRouteEntry = Readonly<{
  path: string;
  methods: readonly string[];
  kind: 'http';
}>;

/**
 * Canonical pc-app-tunnel route allowlist for MoneyPrinterTurbo.
 * Must stay 1:1 with `remote_access.routes` in `nimi.app.yaml`.
 * Business credentials and social publishing remain PC-only.
 */
export const MPT_MANIFEST_TUNNEL_ROUTES: readonly ManifestTunnelRouteEntry[] = Object.freeze([
  { path: '/api/studio/snapshot', methods: ['GET'], kind: 'http' },
  { path: '/api/studio/settings', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/studio/tasks', methods: ['POST'], kind: 'http' },
  { path: '/api/studio/tasks/:id', methods: ['GET'], kind: 'http' },
  { path: '/api/studio/tasks/:id/cancel', methods: ['POST'], kind: 'http' },
  { path: '/api/studio/tasks/:id/resume', methods: ['POST'], kind: 'http' },
  { path: '/api/studio/tasks/:id/regenerate', methods: ['POST'], kind: 'http' },
  { path: '/api/studio/tasks/:id/jobs', methods: ['GET'], kind: 'http' },
  { path: '/api/studio/tasks/:id/cues', methods: ['PUT'], kind: 'http' },
  { path: '/api/studio/tasks/:id/artifacts/:name', methods: ['GET'], kind: 'http' },
  { path: '/api/studio/preview', methods: ['POST'], kind: 'http' },
  { path: '/api/studio/media', methods: ['GET'], kind: 'http' },
  { path: '/api/studio/media/upload', methods: ['POST'], kind: 'http' },
]);

export const MPT_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze(
  MPT_MANIFEST_TUNNEL_ROUTES.map((entry) =>
    Object.freeze({
      path: entry.path,
      methods: Object.freeze([...entry.methods]),
      websocket: false,
    }),
  ),
);

export type StudioTunnelServer = Readonly<{
  baseUrl: string;
  close: () => Promise<void>;
}>;

const MAX_JSON_BODY_BYTES = 1024 * 1024;
const REJECTED_BROWSER_HEADERS = new Set(['origin', 'referer', 'cookie', 'authorization']);

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1' || remoteAddress === '::1';
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      return true;
    }
  }
  return false;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload, 'utf8')),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      throw Object.assign(new Error('Request body exceeds 1 MiB limit.'), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  if (!total) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('JSON body must be an object.');
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    throw Object.assign(
      new Error(error instanceof Error ? error.message : 'Invalid JSON request body.'),
      { statusCode: 400 },
    );
  }
}

function optionalIntParam(value: string | null): number | undefined {
  if (value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw Object.assign(new Error('Invalid integer query parameter.'), { statusCode: 400 });
  }
  return parsed;
}

function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw Object.assign(new Error('Malformed URL path segment.'), { statusCode: 400 });
  }
}

export async function createStudioTunnelServer(
  controller: ProductionController,
): Promise<StudioTunnelServer> {
  const uploads = new MediaUploads(
    controller,
    path.join(controller.media.paths.scratchRoot, 'tunnel-imports'),
  );
  let boundHost = '';
  let closed = false;

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (
      closed
      || !isLoopbackAddress(req.socket.remoteAddress)
      || !boundHost
      || req.headers.host !== boundHost
      || hasForbiddenBrowserHeader(req.headers)
    ) {
      sendJson(res, 403, { error: 'Forbidden studio tunnel request.' });
      return;
    }

    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    if (!matchTunnelRoute(MPT_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, rawUrl)) {
      sendJson(res, 403, { error: 'Route forbidden by MoneyPrinterTurbo tunnel allowlist.' });
      return;
    }

    const parsed = new URL(rawUrl, `http://${boundHost}`);
    const pathname = parsed.pathname;

    try {
      if (pathname === '/api/studio/snapshot' && method === 'GET') {
        const cursor = parsed.searchParams.get('cursor') ?? undefined;
        const limit = optionalIntParam(parsed.searchParams.get('limit'));
        sendJson(res, 200, await controller.studioSnapshot(cursor, limit));
        return;
      }

      if (pathname === '/api/studio/settings' && method === 'GET') {
        sendJson(res, 200, parsed.searchParams.get('view') === 'narration'
          ? await controller.narrationPresets()
          : await controller.publicSettings());
        return;
      }

      if (pathname === '/api/studio/settings' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await controller.saveSettings('creation', body.params));
        return;
      }

      if (pathname === '/api/studio/tasks' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await controller.start(body.params));
        return;
      }

      if (pathname === '/api/studio/preview' && method === 'POST') {
        const body = await readJsonBody(req);
        const started = await controller.beginPreview(body.params, String(body.text ?? ''));
        sendJson(res, 200, { taskId: started.taskId });
        return;
      }

      if (pathname === '/api/studio/media' && method === 'GET') {
        const relativePath = parsed.searchParams.get('relativePath') ?? '';
        const offset = optionalIntParam(parsed.searchParams.get('offset'));
        const length = optionalIntParam(parsed.searchParams.get('length'));
        sendJson(res, 200, await controller.readMedia(relativePath, offset, length));
        return;
      }

      if (pathname === '/api/studio/media/upload' && method === 'POST') {
        const body = await readJsonBody(req);
        const clientHeader = req.headers['x-mpt-upload-client'];
        const owner =
          typeof clientHeader === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(clientHeader)
            ? `tunnel:${clientHeader}`
            : 'tunnel:default';
        sendJson(res, 200, await uploads.call(owner, body));
        return;
      }

      const segments = pathname.split('/').filter(Boolean);
      if (segments[0] === 'api' && segments[1] === 'studio' && segments[2] === 'tasks' && segments[3]) {
        const taskId = decodeSegment(segments[3]);
        if (segments.length === 4 && method === 'GET') {
          sendJson(res, 200, await controller.readTask(taskId));
          return;
        }
        if (segments.length === 5) {
          const action = segments[4];
          if (action === 'cancel' && method === 'POST') {
            sendJson(res, 200, await controller.cancel(taskId));
            return;
          }
          if (action === 'resume' && method === 'POST') {
            sendJson(res, 200, await controller.resume(taskId));
            return;
          }
          if (action === 'regenerate' && method === 'POST') {
            sendJson(res, 200, await controller.regenerate(taskId));
            return;
          }
          if (action === 'jobs' && method === 'GET') {
            sendJson(res, 200, await controller.inspectJobs(taskId));
            return;
          }
          if (action === 'cues' && method === 'PUT') {
            const body = await readJsonBody(req);
            sendJson(res, 200, await controller.editCues(taskId, body.cues));
            return;
          }
        }
        if (segments.length === 6 && segments[4] === 'artifacts' && method === 'GET') {
          const name = decodeSegment(segments[5]);
          const offset = optionalIntParam(parsed.searchParams.get('offset'));
          const length = optionalIntParam(parsed.searchParams.get('length'));
          sendJson(res, 200, await controller.readArtifact(taskId, name, offset, length));
          return;
        }
      }

      sendJson(res, 404, { error: 'Studio route not found.' });
    } catch (error) {
      const status =
        typeof (error as { statusCode?: unknown })?.statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 400;
      sendJson(res, status, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const server: Server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      if (!addr || addr.port < 1) {
        reject(new Error('Failed to bind MoneyPrinterTurbo studio tunnel server.'));
        return;
      }
      boundHost = `127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  return Object.freeze({
    baseUrl: `http://${boundHost}`,
    close: async () => {
      if (closed) return;
      closed = true;
      await uploads.close().catch(() => undefined);
      try {
        server.closeAllConnections();
      } catch {
        // ignore if already closed
      }
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },
  });
}
