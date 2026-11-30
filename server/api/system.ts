import fs from 'node:fs';
import path from 'node:path';
import type { AppBootstrap, ExportRecord, Task } from '../../shared/types.ts';
import { APP_NAME, APP_TAGLINE, APP_VERSION, MODELS, STYLES } from '../../shared/constants.ts';
import { modelsWithStatus, patchModelConfig, publicModelConfig, resolveModelAdapter, testConnection } from '../model-config.ts';
import { DATA_DIR, ensureDir, ensureProjectDirs, projectDir, SERVER_PORT } from '../config.ts';
import {
  all,
  db,
  get,
  getProjectRow,
  hasAnyProjectFolder,
  listProjectIds,
  listProjects,
  readAppSettings,
  run,
  updateProjectJson,
  writeAppSettings,
} from '../db.ts';
import { createZip, type ZipEntry } from '../zip.ts';
import { createExport } from '../export.ts';
import { subscribeSse } from '../events.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { logFiles, LOG_DIR_PATH, recentLogLines } from '../logger.ts';
import { seedDemoContent } from '../seed.ts';
import { cancelTask, clearCompleted, getTask, listTasks, retryTask, taskCountsFor } from '../tasks.ts';
import { ApiError, badRequest, fileSize, now } from '../util.ts';

const STARTED_AT = now();
export const APP_BOOT_TS = STARTED_AT;

function requireProjectId(url: URL): string {
  const projectId = url.searchParams.get('project_id');
  if (!projectId) throw badRequest('缺少 project_id', 'project_id');
  return projectId;
}

function exportRecords(projectId: string): ExportRecord[] {
  return all<{ id: string; project_id: string; label: string; path: string; folder_path: string | null; video_path: string | null; file_size: number; items: string; created_at: number }>(
    db(projectId),
    'SELECT id, project_id, label, path, folder_path, video_path, file_size, items, created_at FROM delivery WHERE project_id = ? ORDER BY created_at DESC LIMIT 50',
    projectId,
  ).map((row) => ({
    id: row.id,
    project_id: row.project_id,
    label: row.label,
    path: row.path,
    folder_path: row.folder_path ?? null,
    video_path: row.video_path ?? null,
    file_size: row.file_size,
    created_at: row.created_at,
    items: (() => {
      try {
        return JSON.parse(row.items) as string[];
      } catch {
        return [];
      }
    })(),
  }));
}

export function registerSystemRoutes(): void {
  getRoute('/api/health', () => ({
    ok: true,
    app: APP_NAME,
    version: APP_VERSION,
    uptime_sec: Math.round((now() - STARTED_AT) / 1000),
    projects: listProjectIds().length,
    data_dir: DATA_DIR,
  }));

  getRoute('/api/bootstrap', (): AppBootstrap => {
    const settings = readAppSettings();
    return {
      app: {
        name: APP_NAME,
        version: APP_VERSION,
        data_dir: DATA_DIR,
        node_version: process.version,
        started_at: STARTED_AT,
      },
      projects: listProjects(),
      settings,
      models: modelsWithStatus(),
      styles: STYLES,
      task_counts: taskCountsFor(null),
    };
  });

  getRoute('/api/tasks/stream', ({ res }) => {
    subscribeSse(res);
    return new Promise<void>(() => {
      /* SSE 长连接 */
    });
  });

  getRoute('/api/tasks', ({ url }) => {
    const projectId = url.searchParams.get('project_id');
    const status = url.searchParams.get('status') ?? undefined;
    const limit = Number(url.searchParams.get('limit') ?? 120);
    return listTasks({ projectId: projectId || null, status, limit });
  });

  getRoute('/api/tasks/counts', ({ url }) => {
    const projectId = url.searchParams.get('project_id');
    return taskCountsFor(projectId || null);
  });

  getRoute('/api/tasks/:taskId', ({ params, url }) => {
    const projectId = requireProjectId(url);
    const task = getTask(projectId, params.taskId);
    if (!task) throw new ApiError(404, 'NOT_FOUND', '任务不存在');
    const projectName = getProjectRow(projectId)?.name ?? '项目';
    return { task, project_name: projectName };
  });

  postRoute('/api/tasks/:taskId/cancel', ({ params, url }) => {
    const projectId = requireProjectId(url);
    return cancelTask(projectId, params.taskId);
  });

  postRoute('/api/tasks/:taskId/retry', ({ params, url }) => {
    const projectId = requireProjectId(url);
    return retryTask(projectId, params.taskId);
  });

  postRoute('/api/tasks/clear-completed', ({ url }) => {
    const projectId = url.searchParams.get('project_id');
    const removed = clearCompleted(projectId || null);
    return { removed };
  });

  /* ── 模型接入 ── */
  getRoute('/api/models', () => ({ models: modelsWithStatus(), config: publicModelConfig() }));

  postRoute('/api/models/config', ({ body }) => {
    patchModelConfig((body ?? {}) as Record<string, never>);
    return { models: modelsWithStatus(), config: publicModelConfig() };
  });

  postRoute('/api/models/test', async ({ body }) => {
    const channel = (body as { channel?: string } | null)?.channel === 'cloud' ? 'cloud' : 'comfy';
    return testConnection(channel);
  });

  getRoute('/api/models/preflight', ({ url }) => {
    const modelKey = url.searchParams.get('model_key');
    const model = MODELS.find((item) => item.key === modelKey) ?? null;
    const adapter = resolveModelAdapter(modelKey);
    return {
      model_key: modelKey,
      model_name: model?.name ?? null,
      mode: adapter ? 'real' : 'demo',
      adapter: adapter?.label ?? null,
      reason: adapter ? null : '未配置可用通道，将使用内置演示引擎；配置见 设置 → 模型管理',
    };
  });

  /* ── 设置 ── */
  getRoute('/api/settings', () => readAppSettings());

  patchRoute('/api/settings', ({ body }) => {
    const input = (body ?? {}) as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const key of ['theme', 'concurrency_video', 'concurrency_image', 'auto_save', 'reduce_motion', 'sidebar_collapsed', 'sidebar_width', 'demo_engine', 'default_aspect', 'last_project_id']) {
      if (key in input) patch[key] = input[key];
    }
    if (typeof patch.concurrency_video === 'number') patch.concurrency_video = Math.max(1, Math.min(4, Math.round(patch.concurrency_video)));
    if (typeof patch.concurrency_image === 'number') patch.concurrency_image = Math.max(1, Math.min(6, Math.round(patch.concurrency_image)));
    if (typeof patch.sidebar_width === 'number') patch.sidebar_width = Math.max(200, Math.min(360, Math.round(patch.sidebar_width)));
    writeAppSettings(patch);
    return readAppSettings();
  });

  /* ── 交付 ── */
  postRoute('/api/projects/:id/exports', async ({ params, body }) => {
    const project = getProjectRow(params.id);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as { items?: ExportRecord['items']; chapter_ids?: string[] };
    if (!input.items || !input.items.length) throw badRequest('至少选择一项交付物', 'items');
    const record = await createExport(params.id, { items: input.items as never, chapter_ids: input.chapter_ids });
    return record;
  });

  getRoute('/api/projects/:id/exports', ({ params }) => exportRecords(params.id));

  delRoute('/api/exports/:exportId', ({ params, url }) => {
    const projectId = requireProjectId(url);
    const row = get<{ id: string; path: string }>(db(projectId), 'SELECT id, path FROM delivery WHERE id = ?', params.exportId);
    if (!row) throw new ApiError(404, 'NOT_FOUND', '交付记录不存在');
    run(db(projectId), 'DELETE FROM delivery WHERE id = ?', row.id);
    try {
      fs.rmSync(path.join(projectDir(projectId), row.path), { force: true });
    } catch {
      /* ignore */
    }
    return { ok: true };
  });

  /* ── 日志 / 诊断 ── */
  getRoute('/api/diagnostics/logs', ({ url }) => {
    const lines = Math.max(20, Math.min(1000, Number(url.searchParams.get('lines') ?? 200)));
    return { lines: recentLogLines(lines), files: logFiles(), log_dir: LOG_DIR_PATH };
  });

  postRoute('/api/diagnostics/bundle', () => {
    const stamp = new Date();
    const name = `diagnostics-${stamp.toISOString().replace(/[:.]/g, '-')}.zip`;
    const outDir = ensureDir(path.join(DATA_DIR, 'diagnostics'));
    const tmpDir = ensureDir(path.join(outDir, `.tmp-${Date.now()}`));
    const entries: ZipEntry[] = [];
    try {
      entries.push({ name: 'settings.json', data: fs.existsSync(path.join(DATA_DIR, 'settings.json')) ? fs.readFileSync(path.join(DATA_DIR, 'settings.json')) : '{}' });
      try {
        for (const file of fs.readdirSync(LOG_DIR_PATH)) {
          if (file.endsWith('.log')) entries.push({ name: `logs/${file}`, data: fs.readFileSync(path.join(LOG_DIR_PATH, file)) });
        }
      } catch {
        /* no logs */
      }
      for (const projectId of listProjectIds()) {
        try {
          const project = getProjectRow(projectId);
          if (!project) continue;
          const metaPath = path.join(projectDir(projectId), 'project.json');
          if (fs.existsSync(metaPath)) {
            entries.push({ name: `projects/${projectId}/project.json`, data: fs.readFileSync(metaPath) });
          }
          const snapshot = path.join(tmpDir, `${projectId}.db`);
          db(projectId).exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
          entries.push({ name: `projects/${projectId}/drama.db`, data: fs.readFileSync(snapshot) });
        } catch (err) {
          entries.push({ name: `projects/${projectId}/error.txt`, data: String((err as Error).message) });
        }
      }
      entries.push({ name: 'info.txt', data: `叙光 Studio ${APP_VERSION}\nNode ${process.version}\n数据目录 ${DATA_DIR}\n端口 ${SERVER_PORT}\n生成时间 ${stamp.toISOString()}\n` });
      const buffer = createZip(entries);
      const target = path.join(outDir, name);
      fs.writeFileSync(target, buffer);
      return { name, size: buffer.length, url: `/api/diagnostics/download/${encodeURIComponent(name)}` };
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  getRoute('/api/diagnostics/download/:name', ({ params, res }) => {
    const safe = path.basename(params.name);
    const abs = path.join(DATA_DIR, 'diagnostics', safe);
    if (!fs.existsSync(abs)) throw new ApiError(404, 'NOT_FOUND', '诊断包不存在');
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Length': String(fileSize(abs)),
      'Content-Disposition': `attachment; filename="${encodeURIComponent(safe)}"`,
    });
    fs.createReadStream(abs).pipe(res);
    return undefined;
  });

  // 供 UI 展示的任务队列调试信息
  getRoute('/api/tasks/debug/summary', () => {
    const result: Record<string, unknown> = {};
    for (const projectId of listProjectIds()) {
      const rows = all<Task>(db(projectId), 'SELECT * FROM task ORDER BY created_at DESC LIMIT 5');
      result[projectId] = rows.map((t) => ({ id: t.id, status: t.status, type: t.type, stage: t.stage }));
    }
    return result;
  });
}

/** 首次启动时自动准备示例项目，避免首页空白 */
export function ensureDemoProject(): void {
  if (hasAnyProjectFolder()) return;
  const projectId = `prj_demo_${Date.now().toString(36)}`;
  ensureProjectDirs(projectId);
  const projectDirPath = projectDir(projectId);
  const t = now();
  run(
    db(projectId),
    `INSERT INTO project (id, name, description, cover_path, style_preset, genre, aspect_ratio,
      default_image_model, default_video_model, default_video_mode, default_duration_sec,
      root_path, last_view_json, last_opened_at, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'first_frame', 5, ?, NULL, ?, ?, ?)`,
    projectId,
    '雨夜追光',
    '示例项目：一集雨夜重逢，一集天台风声。覆盖剧本、资产、分镜、画布、交付的完整链路。',
    'rain-neon',
    '悬疑爱情',
    '16:9',
    'demo-img',
    'demo-vid',
    projectDirPath,
    t,
    t,
    t,
  );
  seedDemoContent(projectId);
  updateProjectJson(projectId);
  writeAppSettings({ last_project_id: projectId });
}
