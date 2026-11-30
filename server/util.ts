import crypto from 'node:crypto';
import fs from 'node:fs';
import type http from 'node:http';

export const now = () => Date.now();
export const uid = (prefix = '') => `${prefix}${crypto.randomUUID()}`;
export const shortId = () => crypto.randomBytes(4).toString('hex');

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function hashText(input: string): string {
  return crypto.createHash('sha1').update(input).digest('hex');
}

export function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function fileSize(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

export function ensureExtension(filename: string, allowed: string[]): string {
  const lower = filename.toLowerCase();
  if (allowed.some((ext) => lower.endsWith(ext))) return filename;
  return `${filename}.${allowed[0].replace(/^\./, '')}`;
}

export class ApiError extends Error {
  status: number;
  code: string;
  field?: string;
  detail?: unknown;

  constructor(status: number, code: string, message: string, field?: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.detail = detail;
  }
}

export const notFound = (what = '资源') => new ApiError(404, 'NOT_FOUND', `${what}不存在`);
export const badRequest = (message: string, field?: string) => new ApiError(400, 'BAD_REQUEST', message, field);

export type Ctx = {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: Record<string, string>;
  body: unknown;
  rawBody?: Buffer;
};

export function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  const text = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

export function readBody(req: http.IncomingMessage, limit = 64 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new ApiError(413, 'TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function pick<T extends Record<string, unknown>>(row: T, keys: string[]): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (k in row) out[k] = row[k];
  return out as Partial<T>;
}

export function parseBool(v: unknown): boolean | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v === 'boolean') return v;
  return v === 'true' || v === '1' || v === 1;
}

export function toInt(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

export function toNum(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
