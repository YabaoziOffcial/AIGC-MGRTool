import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { APP_ROOT, projectDir } from './config.ts';
import { ApiError, readBody, sendJson, type Ctx } from './util.ts';
import { logLine } from './logger.ts';

export type Handler = (ctx: Ctx) => Promise<unknown> | unknown;
type Route = { method: string; segments: string[]; handler: Handler };

const routes: Route[] = [];

export function route(method: string, pattern: string, handler: Handler): void {
  routes.push({
    method: method.toUpperCase(),
    segments: pattern.split('/').filter(Boolean),
    handler,
  });
}

export const getRoute = (pattern: string, handler: Handler) => route('GET', pattern, handler);
export const postRoute = (pattern: string, handler: Handler) => route('POST', pattern, handler);
export const patchRoute = (pattern: string, handler: Handler) => route('PATCH', pattern, handler);
export const delRoute = (pattern: string, handler: Handler) => route('DELETE', pattern, handler);

const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.html': 'text/html; charset=utf-8',
  '.zip': 'application/zip',
  '.pdf': 'application/pdf',
};

function matchRoute(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
  const parts = pathname.split('/').filter(Boolean);
  for (const r of routes) {
    if (r.method !== method) continue;
    if (r.segments.length !== parts.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < r.segments.length; i++) {
      const seg = r.segments[i];
      const actual = parts[i];
      if (seg.startsWith(':')) params[seg.slice(1)] = decodeURIComponent(actual);
      else if (seg !== actual) {
        ok = false;
        break;
      }
    }
    if (ok) return { handler: r.handler, params };
  }
  return null;
}

function serveFile(res: http.ServerResponse, absPath: string, opts: { download?: boolean; filename?: string } = {}): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absPath);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }
  const ext = path.extname(absPath).toLowerCase();
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': String(stat.size),
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=86400',
  };
  if (opts.download) {
    headers['Content-Disposition'] = `attachment; filename="${encodeURIComponent(opts.filename ?? path.basename(absPath))}"`;
  }
  res.writeHead(200, headers);
  fs.createReadStream(absPath).pipe(res);
  return true;
}

function serveProjectFile(url: URL, res: http.ServerResponse): boolean {
  // /files/:projectId/<rel path>
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length < 3 || parts[0] !== 'files') return false;
  const projectId = parts[1];
  const rel = decodeURIComponent(parts.slice(2).join('/'));
  const root = projectDir(projectId);
  const abs = path.resolve(root, rel);
  const relToRoot = path.relative(root, abs);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    res.writeHead(403);
    res.end('forbidden');
    return true;
  }
  const download = url.searchParams.get('download') === '1';
  if (serveFile(res, abs, { download, filename: path.basename(abs) })) return true;
  res.writeHead(404);
  res.end('not found');
  return true;
}

function serveDist(url: URL, res: http.ServerResponse): void {
  const dist = path.join(APP_ROOT, 'dist');
  const pathname = decodeURIComponent(url.pathname);
  const candidate = path.join(dist, pathname);
  if (candidate.startsWith(dist) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
    serveFile(res, candidate);
    return;
  }
  const index = path.join(dist, 'index.html');
  if (fs.existsSync(index)) {
    serveFile(res, index);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!doctype html><meta charset="utf-8"><title>叙光 Studio</title>
  <body style="font-family:system-ui;background:#0d0d12;color:#ececf3;padding:48px;line-height:1.8">
  <h1 style="font-weight:600">叙光 Studio 服务已启动</h1>
  <p>前端尚未构建。开发模式请访问 Vite：<code style="color:#a48bff">http://127.0.0.1:5199</code></p>
  <p>生产模式请先运行 <code style="color:#a48bff">npm run build</code>，再刷新本页。</p>
  <p style="color:#8b8b9a">API 健康检查：<a style="color:#22d3ee" href="/api/health">/api/health</a></p>
  </body>`);
}

export function createServer(): http.Server {
  return http.createServer((req, res) => {
    const started = Date.now();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    void (async () => {
      try {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
          });
          res.end();
          return;
        }
        if (url.pathname.startsWith('/files/')) {
          serveProjectFile(url, res);
          return;
        }
        if (!url.pathname.startsWith('/api')) {
          if (req.method === 'GET') {
            serveDist(url, res);
            return;
          }
          res.writeHead(405);
          res.end();
          return;
        }
        const matched = matchRoute(req.method ?? 'GET', url.pathname);
        if (!matched) throw new ApiError(404, 'NO_ROUTE', `接口不存在：${req.method} ${url.pathname}`);
        const raw = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
        let body: unknown = undefined;
        if (raw && raw.length) {
          const type = String(req.headers['content-type'] ?? '');
          if (type.includes('application/json')) {
            try {
              body = JSON.parse(raw.toString('utf8'));
            } catch {
              throw new ApiError(400, 'BAD_JSON', '请求体不是合法 JSON');
            }
          }
        }
        const ctx: Ctx = { req, res, url, params: matched.params, body, rawBody: raw };
        const result = await matched.handler(ctx);
        if (res.writableEnded) return;
        if (result === undefined) {
          sendJson(res, 200, { ok: true });
          return;
        }
        if (Buffer.isBuffer(result)) {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': result.length });
          res.end(result);
          return;
        }
        sendJson(res, 200, result);
      } catch (err) {
        const apiError = err instanceof ApiError ? err : null;
        const status = apiError?.status ?? (err as { status?: number })?.status ?? 500;
        if (status >= 500) {
          logLine('error', 'http', `${req.method} ${url.pathname} ${(err as Error).stack ?? err}`);
        }
        if (!res.writableEnded) {
          sendJson(res, status, {
            error: {
              code: apiError?.code ?? 'INTERNAL',
              message: apiError?.message ?? (err as Error).message ?? '服务器内部错误',
              field: apiError?.field,
              detail: apiError?.detail,
            },
          });
        }
      } finally {
        if (url.pathname.startsWith('/api') && req.method !== 'GET') {
          logLine('info', 'api', `${req.method} ${url.pathname} ${Date.now() - started}ms`);
        }
      }
    })();
  });
}
