import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** 应用根目录（仓库根）。服务端与前端构建产物都以此为准。 */
export const APP_ROOT = path.resolve(here, '..');

/** 数据根目录：可用 AIGC_DATA_DIR 覆盖（便于把项目放到 NAS / 移动硬盘）。 */
export const DATA_DIR = process.env.AIGC_DATA_DIR
  ? path.resolve(process.env.AIGC_DATA_DIR)
  : path.join(APP_ROOT, 'data');

export const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

export const SERVER_PORT = Number(process.env.PORT || 4317);
export const SERVER_HOST = process.env.HOST || '127.0.0.1';

export function ensureDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function projectDir(projectId: string): string {
  return path.join(PROJECTS_DIR, projectId);
}

export const PROJECT_SUBDIRS = [
  'assets',
  'frames',
  'renders/shots',
  'renders/canvas',
  'exports',
  'thumbs',
  'backups',
] as const;

export function ensureProjectDirs(projectId: string): string {
  const root = ensureDir(projectDir(projectId));
  for (const sub of PROJECT_SUBDIRS) ensureDir(path.join(root, sub));
  return root;
}

/** 只允许访问项目目录内的相对路径 */
export function safeProjectPath(projectId: string, rel: string): string | null {
  const root = projectDir(projectId);
  const abs = path.resolve(root, rel);
  const relToRoot = path.relative(root, abs);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) return null;
  return abs;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join('/');
}

export function fileUrl(projectId: string, relPath: string | null | undefined): string | null {
  if (!relPath) return null;
  const clean = relPath.replaceAll('\\', '/').replace(/^\.?\//, '');
  return `/files/${projectId}/${clean.split('/').map(encodeURIComponent).join('/')}`;
}
