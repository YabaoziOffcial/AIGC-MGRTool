import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AppSettings, Project, ProjectStats, ProjectSummary } from '../shared/types.ts';
import { DEFAULT_SETTINGS } from '../shared/constants.ts';
import {
  DATA_DIR,
  PROJECTS_DIR,
  SETTINGS_FILE,
  ensureDir,
  ensureProjectDirs,
  projectDir,
} from './config.ts';
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema.ts';
import { now, safeJson } from './util.ts';

type Row = Record<string, unknown>;

const cache = new Map<string, DatabaseSync>();

export function db(projectId: string): DatabaseSync {
  const cached = cache.get(projectId);
  if (cached) return cached;
  const root = ensureProjectDirs(projectId);
  const database = new DatabaseSync(path.join(root, 'drama.db'));
  database.exec('PRAGMA journal_mode = WAL;');
  database.exec('PRAGMA foreign_keys = ON;');
  database.exec(SCHEMA_SQL);
  // 轻量前向兼容：老库补列（每列独立幂等）
  for (const column of ['folder_path', 'video_path']) {
    try {
      database.exec(`ALTER TABLE delivery ADD COLUMN ${column} TEXT`);
    } catch {
      /* 列已存在 */
    }
  }
  try {
    database.exec('ALTER TABLE character ADD COLUMN voice_asset_id TEXT');
  } catch {
    /* 列已存在 */
  }
  // 多图组：同一次生成的多张图共享 batch_id（旧库先补列，再建索引）
  try {
    database.exec('ALTER TABLE node_version ADD COLUMN batch_id TEXT');
  } catch {
    /* 列已存在 */
  }
  database.exec('CREATE INDEX IF NOT EXISTS idx_nodever_batch ON node_version(batch_id)');
  for (const [column, type] of [
    ['category', 'TEXT'],
    ['role', 'TEXT'],
    ['character_id', 'TEXT'],
    ['is_canonical', 'INTEGER NOT NULL DEFAULT 0'],
  ] as const) {
    try {
      database.exec(`ALTER TABLE asset ADD COLUMN ${column} ${type}`);
    } catch {
      /* 列已存在 */
    }
  }
  const current = Number((database.prepare('PRAGMA user_version').get() as { user_version?: number })?.user_version ?? 0);
  if (current < SCHEMA_VERSION) {
    database
      .prepare('INSERT OR REPLACE INTO schema_migration (version, applied_at) VALUES (?, ?)')
      .run(SCHEMA_VERSION, now());
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
  }
  cache.set(projectId, database);
  return database;
}

export function closeAllDbs(): void {
  for (const database of cache.values()) {
    try {
      database.close();
    } catch {
      /* ignore */
    }
  }
  cache.clear();
}

export function closeDb(projectId: string): void {
  const database = cache.get(projectId);
  if (!database) return;
  try {
    database.close();
  } catch {
    /* ignore */
  }
  cache.delete(projectId);
}

export function all<T = Row>(database: DatabaseSync, sql: string, ...params: unknown[]): T[] {
  return database.prepare(sql).all(...(params as never[])) as T[];
}

export function get<T = Row>(database: DatabaseSync, sql: string, ...params: unknown[]): T | undefined {
  return database.prepare(sql).get(...(params as never[])) as T | undefined;
}

export function run(database: DatabaseSync, sql: string, ...params: unknown[]): { changes: number; lastInsertRowid: number } {
  const res = database.prepare(sql).run(...(params as never[]));
  return { changes: Number(res.changes), lastInsertRowid: Number(res.lastInsertRowid) };
}

export function withTx<T>(database: DatabaseSync, fn: () => T): T {
  database.exec('BEGIN');
  try {
    const result = fn();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

export function getProjectRow(projectId: string): Project | undefined {
  const database = db(projectId);
  const row = get<Project>(database, 'SELECT * FROM project LIMIT 1');
  return row ? { ...row } : undefined;
}

export function requireProject(projectId: string): Project {
  const project = getProjectRow(projectId);
  if (!project) {
    const err = new Error('项目不存在');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  return project;
}

export function updateProjectJson(projectId: string): void {
  const project = getProjectRow(projectId);
  if (!project) return;
  const root = projectDir(projectId);
  ensureDir(root);
  const meta = {
    id: project.id,
    name: project.name,
    description: project.description,
    genre: project.genre,
    style_preset: project.style_preset,
    aspect_ratio: project.aspect_ratio,
    defaults: {
      image_model: project.default_image_model,
      video_model: project.default_video_model,
      video_mode: project.default_video_mode,
      duration_sec: project.default_duration_sec,
    },
    schema_version: SCHEMA_VERSION,
    app: '叙光 Studio',
    created_at: project.created_at,
    updated_at: now(),
  };
  fs.writeFileSync(path.join(root, 'project.json'), JSON.stringify(meta, null, 2), 'utf8');
}

export function touchProject(projectId: string): void {
  run(db(projectId), 'UPDATE project SET updated_at = ?', now());
}

/* ───────────────────────── 统计 ───────────────────────── */

const sizeCache = new Map<string, { at: number; bytes: number }>();

function dirSize(dir: string): number {
  const cached = sizeCache.get(dir);
  if (cached && Date.now() - cached.at < 8000) return cached.bytes;
  let total = 0;
  const walk = (current: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) walk(abs, depth + 1);
      else {
        try {
          total += fs.statSync(abs).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(dir, 0);
  sizeCache.set(dir, { at: Date.now(), bytes: total });
  return total;
}

export function projectStats(projectId: string): ProjectStats {
  const database = db(projectId);
  const one = (sql: string) => Number((get<{ n: number }>(database, sql)?.n ?? 0) || 0);
  return {
    chapter_count: one('SELECT COUNT(*) AS n FROM chapter'),
    shot_count: one('SELECT COUNT(*) AS n FROM shot'),
    generated_count: one("SELECT COUNT(*) AS n FROM shot WHERE status IN ('generated','final')"),
    final_count: one("SELECT COUNT(*) AS n FROM shot WHERE status = 'final'"),
    asset_count: one("SELECT COUNT(*) AS n FROM asset WHERE status = 'active'"),
    canvas_count: one('SELECT COUNT(*) AS n FROM canvas'),
    duration_sec: Number(
      (get<{ n: number }>(database, 'SELECT COALESCE(SUM(duration_sec),0) AS n FROM shot')?.n ?? 0) || 0,
    ),
    storage_bytes: dirSize(projectDir(projectId)),
  };
}

export function projectSummary(project: Project): ProjectSummary {
  const database = db(project.id);
  const lastShot = get<{ shot_id: string; chapter_id: string; no: number; chapter_no: number; title: string | null }>(
    database,
    `SELECT s.id AS shot_id, s.chapter_id, s.no, c.no AS chapter_no, c.title
       FROM shot s JOIN chapter c ON c.id = s.chapter_id
      ORDER BY s.updated_at DESC LIMIT 1`,
  );
  const cover = get<{ id: string }>(
    database,
    "SELECT id FROM asset WHERE status='active' AND kind IN ('image','frame') ORDER BY created_at DESC LIMIT 1",
  );
  return {
    ...project,
    stats: projectStats(project.id),
    last_chapter_id: lastShot?.chapter_id ?? null,
    last_chapter_title: lastShot?.title ?? null,
    last_shot_id: lastShot?.shot_id ?? null,
    last_shot_no: lastShot?.no ?? null,
    cover_asset_id: cover?.id ?? null,
  };
}

const markedDeleted = new Set<string>();

function readProjectMeta(projectId: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(PROJECTS_DIR, projectId, 'project.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function isProjectDeleted(projectId: string): boolean {
  if (markedDeleted.has(projectId)) return true;
  const meta = readProjectMeta(projectId);
  if (meta && meta.deleted === true) {
    markedDeleted.add(projectId);
    return true;
  }
  return false;
}

/** 标记删除：Windows 上 node:sqlite 关闭后文件句柄仍可能被占用，实际移动推迟到下次启动。 */
export function markProjectDeleted(projectId: string): void {
  const file = path.join(PROJECTS_DIR, projectId, 'project.json');
  const meta = readProjectMeta(projectId) ?? { id: projectId };
  meta.deleted = true;
  meta.deleted_at = now();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(meta, null, 2), 'utf8');
  markedDeleted.add(projectId);
}

/** 启动时（尚未打开任何数据库）把标记删除的项目移入 data/trash。 */
export function purgeDeletedProjects(): void {
  ensureDir(PROJECTS_DIR);
  const trash = ensureDir(path.join(DATA_DIR, 'trash'));
  for (const entry of fs.readdirSync(PROJECTS_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const projectId = entry.name;
    if (!isProjectDeleted(projectId)) continue;
    const src = path.join(PROJECTS_DIR, projectId);
    const target = path.join(trash, `${projectId}-${Date.now()}`);
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(src, target);
        console.log(`[db] 已清理标记删除的项目：${projectId}`);
        break;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
  }
}

export function hasAnyProjectFolder(): boolean {
  ensureDir(PROJECTS_DIR);
  return fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).some((e) => e.isDirectory());
}

export function listProjectIds(): string[] {
  ensureDir(PROJECTS_DIR);
  return fs
    .readdirSync(PROJECTS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((id) => fs.existsSync(path.join(PROJECTS_DIR, id, 'drama.db')))
    .filter((id) => !isProjectDeleted(id));
}

export function listProjects(): ProjectSummary[] {
  const items: ProjectSummary[] = [];
  for (const id of listProjectIds()) {
    try {
      const project = getProjectRow(id);
      if (project) items.push(projectSummary(project));
    } catch (err) {
      console.warn('[db] 跳过损坏项目', id, (err as Error).message);
    }
  }
  items.sort((a, b) => (b.last_opened_at ?? b.updated_at) - (a.last_opened_at ?? a.updated_at));
  return items;
}

/* ───────────────────────── 配置 ───────────────────────── */

export function readAppSettings(): AppSettings {
  ensureDir(DATA_DIR);
  try {
    const raw = fs.readFileSync(SETTINGS_FILE, 'utf8');
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function writeAppSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...readAppSettings(), ...patch };
  ensureDir(DATA_DIR);
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

export function getSetting<T>(projectId: string, scope: string, key: string, fallback: T): T {
  const row = get<{ value_json: string }>(
    db(projectId),
    'SELECT value_json FROM setting WHERE scope = ? AND scope_id = ? AND key = ?',
    scope,
    projectId,
    key,
  );
  return safeJson<T>(row?.value_json, fallback);
}

export function setSetting(projectId: string, scope: string, key: string, value: unknown): void {
  run(
    db(projectId),
    `INSERT INTO setting (scope, scope_id, key, value_json, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(scope, scope_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    scope,
    projectId,
    key,
    JSON.stringify(value),
    now(),
  );
}
