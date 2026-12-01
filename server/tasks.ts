import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import crypto from 'node:crypto';
import type { CameraSpec, GenMode, Task, TaskErrorCode, TaskStatus, TaskView, AspectRatio, TaskCounts } from '../shared/types.ts';
import { MODELS, DEMO_MODEL, ASPECT_RATIOS } from '../shared/constants.ts';
import { projectDir, toPosix, ensureProjectDirs } from './config.ts';
import { all, db, get, getProjectRow, listProjectIds, readAppSettings, run } from './db.ts';
import { publish } from './events.ts';
import { renderScene } from './render.ts';
import { mediaReady, pixelSize, rasterizeSvg, makeKenBurnsClip, probeVideo, extractFrame, makeThumbnail, imageMeta } from './media.ts';
import { AdapterError, resolveModelAdapter } from './model-config.ts';
import type { ModelAdapter } from './model-adapters.ts';
import { now, safeJson, uid, clamp } from './util.ts';

export interface ShotParams {
  prompt: string;
  negative_prompt?: string;
  model_key: string;
  gen_mode: GenMode;
  ratio: AspectRatio;
  duration_sec: number;
  seed: number;
  style_id?: string | null;
  camera?: CameraSpec | null;
  refs: { asset_id: string; role: string; name?: string }[];
  first_frame?: { asset_id: string | null; file_path: string } | null;
  last_frame?: { asset_id: string; file_path: string } | null;
  demo?: boolean;
  force_error?: TaskErrorCode;
  image_stage?: boolean;
}

export interface NodeParams {
  prompt: string;
  model_key: string;
  ratio: AspectRatio;
  duration_sec?: number;
  seed: number;
  style_id?: string | null;
  node_type: string;
  upscale?: number;
  source_asset_id?: string | null;
  source_video_path?: string | null;
  extract_at?: 'first' | 'last';
  count?: number;
  /** 多图组：同一次生成的多张图共享 */
  batch_id?: string | null;
  demo?: boolean;
  force_error?: TaskErrorCode;
}

type ActivePlan = {
  projectId: string;
  taskId: string;
  startedAt: number;
  plannedMs: number;
  lastProgress: number;
};

const active = new Map<string, ActivePlan>();
let timer: NodeJS.Timeout | null = null;
let tickLock = false;

const MODEL_BY_KEY = new Map(MODELS.map((m) => [m.key, m]));

export function modelOf(key: string | null | undefined) {
  return (key && MODEL_BY_KEY.get(key)) || MODELS[0];
}

export function ratioSize(ratio: AspectRatio): { w: number; h: number; label: string } {
  const found = ASPECT_RATIOS.find((r) => r.key === ratio) ?? ASPECT_RATIOS[0];
  return { w: found.w, h: found.h, label: found.label };
}

export function plannedDurationMs(type: string, modelKey: string | null, durationSec?: number): number {
  const model = modelOf(modelKey);
  const base = Math.max(2, model.eta_sec);
  const encodeOverhead = mediaReady() ? (type === 'video_gen' ? 5 : 3) : 0;
  if (type === 'video_gen') return (base + Math.min(8, (durationSec ?? 5) * 0.6) + encodeOverhead) * 1000;
  if (type === 'image_gen') return (base + encodeOverhead) * 1000;
  return Math.max(2.5, base * 0.7 + encodeOverhead * 0.6) * 1000;
}

export function taskCountsFor(projectId: string | null): TaskCounts {
  const counts: TaskCounts = { running: 0, queued: 0, failed: 0, done: 0 };
  const ids = projectId ? [projectId] : listProjectIds();
  for (const id of ids) {
    try {
      const rows = all<{ status: string; n: number }>(db(id), 'SELECT status, COUNT(*) AS n FROM task GROUP BY status');
      for (const row of rows) {
        if (row.status === 'running') counts.running += Number(row.n);
        else if (row.status === 'queued') counts.queued += Number(row.n);
        else if (row.status === 'failed' || row.status === 'interrupted') counts.failed += Number(row.n);
        else if (row.status === 'done') counts.done += Number(row.n);
      }
    } catch {
      /* ignore broken project */
    }
  }
  return counts;
}

export function getTask(projectId: string, taskId: string): Task | undefined {
  return get<Task>(db(projectId), 'SELECT * FROM task WHERE id = ?', taskId);
}

export function listTasks(opts: { projectId?: string | null; status?: string; limit?: number }): TaskView[] {
  const ids = opts.projectId ? [opts.projectId] : listProjectIds();
  const statusFilter = opts.status && opts.status !== 'all' ? opts.status : null;
  const limit = Math.min(opts.limit ?? 120, 500);
  const collected: TaskView[] = [];
  for (const id of ids) {
    const project = getProjectRow(id);
    if (!project) continue;
    const rows = all<Task>(
      db(id),
      statusFilter
        ? 'SELECT * FROM task WHERE status = ? ORDER BY created_at DESC LIMIT ?'
        : 'SELECT * FROM task ORDER BY created_at DESC LIMIT ?',
      ...(statusFilter ? [statusFilter, limit] : [limit]),
    );
    for (const task of rows) collected.push(toTaskView(id, project.name, task));
  }
  collected.sort((a, b) => b.created_at - a.created_at);
  return collected.slice(0, limit);
}

export function toTaskView(projectId: string, projectName: string, task: Task): TaskView {
  const database = db(projectId);
  let targetLabel = '未知目标';
  let thumb: string | null = null;
  let targetChapterId: string | null = null;
  let targetCanvasId: string | null = null;
  try {
    if (task.target_type === 'shot') {
      const row = get<{ no: number; chapter_no: number; chapter_id: string; title: string | null; poster: string | null; thumb: string | null }>(
        database,
        `SELECT s.no, c.no AS chapter_no, c.id AS chapter_id, c.title, v.poster_path AS poster, v.thumb_path AS thumb
           FROM shot s JOIN chapter c ON c.id = s.chapter_id
           LEFT JOIN shot_version v ON v.id = s.selected_version_id
          WHERE s.id = ?`,
        task.target_id,
      );
      if (row) {
        targetLabel = `第 ${row.chapter_no} 集 · 分镜 ${String(row.no).padStart(2, '0')}`;
        thumb = row.thumb ?? row.poster ?? null;
        targetChapterId = row.chapter_id;
      }
    } else if (task.target_type === 'node') {
      const row = get<{ title: string | null; thumb: string | null; canvas_id: string }>(
        database,
        `SELECT n.title, n.canvas_id, v.thumb_path AS thumb FROM node n
           LEFT JOIN node_version v ON v.node_id = n.id AND v.selected = 1
          WHERE n.id = ?`,
        task.target_id,
      );
      if (row) {
        targetLabel = row.title || '画布节点';
        thumb = row.thumb ?? null;
        targetCanvasId = row.canvas_id;
      }
    } else if (task.target_type === 'asset') {
      const row = get<{ name: string; thumb_path: string | null }>(database, 'SELECT name, thumb_path FROM asset WHERE id = ?', task.target_id);
      if (row) {
        targetLabel = row.name;
        thumb = row.thumb_path;
      } else {
        const pending = safeJson<{ asset_name?: string; category?: string }>(task.params_json, {});
        targetLabel = pending.asset_name ?? (pending.category === 'character' ? '角色定妆照' : '资产生成');
      }
    }
  } catch {
    /* ignore */
  }
  const params = safeJson<Record<string, unknown>>(task.params_json, {});
  const modelKey = typeof params.model_key === 'string' ? params.model_key : null;
  const model = modelOf(modelKey);
  const eta = task.status === 'queued' ? plannedDurationMs(task.type, modelKey, Number(params.duration_sec) || 5) / 1000 : 0;
  return {
    ...task,
    project_name: projectName,
    target_label: targetLabel,
    thumb_path: thumb,
    eta_sec: Math.round(eta),
    target_chapter_id: targetChapterId,
    target_canvas_id: targetCanvasId,
  };
}

export interface EnqueueOptions {
  projectId: string;
  type: Task['type'];
  targetType: Task['target_type'];
  targetId: string;
  params: unknown;
  clientRequestId?: string | null;
}

/** 幂等入队：client_request_id 唯一；同目标 + 同参数 5 分钟内复用已有任务。 */
export function enqueueTask(opts: EnqueueOptions): { task: Task; duplicate: boolean } {
  const database = db(opts.projectId);
  const requestId = opts.clientRequestId?.trim() || null;
  if (requestId) {
    const existing = get<Task>(database, 'SELECT * FROM task WHERE client_request_id = ?', requestId);
    if (existing) return { task: existing, duplicate: true };
  }
  const paramsJson = JSON.stringify(opts.params);
  const fiveMinAgo = now() - 5 * 60 * 1000;
  const recent = get<Task>(
    database,
    `SELECT * FROM task WHERE target_type = ? AND target_id = ? AND params_json = ? AND status IN ('queued','running') AND created_at >= ?
     ORDER BY created_at DESC LIMIT 1`,
    opts.targetType,
    opts.targetId,
    paramsJson,
    fiveMinAgo,
  );
  if (recent) return { task: recent, duplicate: true };

  const task: Task = {
    id: uid('task_'),
    project_id: opts.projectId,
    type: opts.type,
    target_type: opts.targetType,
    target_id: opts.targetId,
    params_json: paramsJson,
    client_request_id: requestId,
    status: 'queued',
    progress: 0,
    stage: '排队中',
    error_code: null,
    error_msg: null,
    attempt: 0,
    max_attempt: 3,
    created_at: now(),
    started_at: null,
    finished_at: null,
  };
  run(
    database,
    `INSERT INTO task (id, project_id, type, target_type, target_id, params_json, client_request_id, status, progress, stage, error_code, error_msg, attempt, max_attempt, created_at, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    task.id,
    task.project_id,
    task.type,
    task.target_type,
    task.target_id,
    task.params_json,
    task.client_request_id,
    task.status,
    task.progress,
    task.stage,
    task.error_code,
    task.error_msg,
    task.attempt,
    task.max_attempt,
    task.created_at,
    task.started_at,
    task.finished_at,
  );
  // 目标状态跟随队列
  if (opts.targetType === 'shot') {
    run(database, "UPDATE shot SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'draft'", now(), opts.targetId);
  } else if (opts.targetType === 'node') {
    run(database, "UPDATE node SET status = 'queued', updated_at = ? WHERE id = ? AND status IN ('idle','failed','stale')", now(), opts.targetId);
  }
  publish({ type: 'task', project_id: opts.projectId, task_id: task.id });
  return { task, duplicate: false };
}

/* ───────────────────────── 引擎 ───────────────────────── */

export function startTaskEngine(): void {
  reconcileOnBoot();
  if (timer) clearInterval(timer);
  timer = setInterval(() => void tick(), 450);
}

export function stopTaskEngine(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

function reconcileOnBoot(): void {
  for (const projectId of listProjectIds()) {
    try {
      const database = db(projectId);
      const rows = all<Task>(database, "SELECT * FROM task WHERE status = 'running'");
      for (const task of rows) {
        run(
          database,
          "UPDATE task SET status = 'interrupted', stage = '已中断（重启后需重试）', finished_at = ? WHERE id = ?",
          now(),
          task.id,
        );
        if (task.target_type === 'shot') {
          run(database, "UPDATE shot SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'generating'", now(), task.target_id);
        } else if (task.target_type === 'node') {
          run(database, "UPDATE node SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'running'", now(), task.target_id);
        }
      }
    } catch (err) {
      console.warn('[task] 启动对账失败', projectId, (err as Error).message);
    }
  }
}

async function tick(): Promise<void> {
  if (tickLock) return;
  tickLock = true;
  try {
    const settings = readAppSettings();
    const projectIds = listProjectIds();

    // 1) 推进运行中的任务
    for (const plan of [...active.values()]) {
      await progressTask(plan);
    }

    // 2) 按并发额度取新任务
    let runningVideo = 0;
    let runningImage = 0;
    for (const plan of active.values()) {
      const task = getTask(plan.projectId, plan.taskId);
      if (!task) continue;
      if (task.type === 'video_gen') runningVideo++;
      else runningImage++;
    }
    const videoLimit = Math.max(1, settings.concurrency_video);
    const imageLimit = Math.max(1, settings.concurrency_image);

    for (const projectId of projectIds) {
      if (runningVideo >= videoLimit && runningImage >= imageLimit) break;
      const queued = all<Task>(db(projectId), "SELECT * FROM task WHERE status = 'queued' ORDER BY created_at ASC LIMIT 8");
      for (const task of queued) {
        const isVideo = task.type === 'video_gen';
        if (isVideo && runningVideo >= videoLimit) continue;
        if (!isVideo && runningImage >= imageLimit) continue;
        startTask(projectId, task);
        if (isVideo) runningVideo++;
        else runningImage++;
      }
    }
  } catch (err) {
    console.error('[task] tick 失败', err);
  } finally {
    tickLock = false;
  }
}

function startTask(projectId: string, task: Task): void {
  const database = db(projectId);
  const params = safeJson<ShotParams & NodeParams>(task.params_json, {} as ShotParams & NodeParams);
  const planned = plannedDurationMs(task.type, params.model_key, params.duration_sec);
  const attempt = task.attempt + 1;
  run(
    database,
    "UPDATE task SET status = 'running', started_at = ?, attempt = ?, progress = ?, stage = ? WHERE id = ?",
    now(),
    attempt,
    task.type === 'video_gen' ? '请求中' : '请求中',
    '请求中',
    task.id,
  );
  if (task.target_type === 'shot') {
    run(database, "UPDATE shot SET status = 'generating', updated_at = ? WHERE id = ?", now(), task.target_id);
  } else if (task.target_type === 'node') {
    run(database, "UPDATE node SET status = 'running', updated_at = ? WHERE id = ?", now(), task.target_id);
  }
  active.set(task.id, { projectId, taskId: task.id, startedAt: now(), plannedMs: planned, lastProgress: 0 });
  publish({ type: 'task', project_id: projectId, task_id: task.id });
}

async function progressTask(plan: ActivePlan): Promise<void> {
  const task = getTask(plan.projectId, plan.taskId);
  if (!task) {
    active.delete(plan.taskId);
    return;
  }
  if (task.status !== 'running') {
    active.delete(plan.taskId);
    return;
  }
  const elapsed = now() - plan.startedAt;
  const ratio = clamp(elapsed / plan.plannedMs, 0, 1);
  if (ratio >= 1) {
    active.delete(plan.taskId);
    await finalizeTask(plan.projectId, task);
    return;
  }
  let stage: string;
  if (ratio < 0.14) stage = '请求中';
  else if (ratio < 0.8) stage = `渲染中 ${Math.round(ratio * 100)}%`;
  else if (ratio < 0.92) stage = '下载中';
  else stage = '落盘';
  const progress = Number(ratio.toFixed(3));
  if (progress - plan.lastProgress < 0.012 && progress < 1) return;
  plan.lastProgress = progress;
  run(db(plan.projectId), 'UPDATE task SET progress = ?, stage = ? WHERE id = ?', progress, stage, task.id);
  publish({ type: 'task', project_id: plan.projectId, task_id: task.id });
}

function failTask(projectId: string, task: Task, code: TaskErrorCode, message: string): void {
  const database = db(projectId);
  run(
    database,
    "UPDATE task SET status = 'failed', error_code = ?, error_msg = ?, stage = '失败', finished_at = ?, progress = 0.6 WHERE id = ?",
    code,
    message,
    now(),
    task.id,
  );
  if (task.target_type === 'shot') {
    run(database, "UPDATE shot SET status = 'failed', updated_at = ? WHERE id = ?", now(), task.target_id);
    publish({ type: 'shot', project_id: projectId, chapter_id: '', shot_id: task.target_id });
  } else if (task.target_type === 'node') {
    run(database, "UPDATE node SET status = 'failed', updated_at = ? WHERE id = ?", now(), task.target_id);
    publish({ type: 'node', project_id: projectId, canvas_id: '', node_id: task.target_id });
  }
  publish({ type: 'task', project_id: projectId, task_id: task.id });
}

function absProjectFile(projectId: string, relPath: string): string {
  return path.join(projectDir(projectId), relPath);
}

function readAssetImage(projectId: string, assetId: string | null | undefined): { data: Buffer; ext: string } | null {
  if (!assetId) return null;
  const row = get<{ kind: string; file_path: string }>(db(projectId), 'SELECT kind, file_path FROM asset WHERE id = ?', assetId);
  if (!row || row.kind !== 'image') return null;
  return readRelImage(projectId, row.file_path);
}

function readRelImage(projectId: string, relPath: string | null | undefined): { data: Buffer; ext: string } | null {
  if (!relPath || !/\.(png|jpe?g|webp)$/i.test(relPath)) return null;
  const abs = absProjectFile(projectId, relPath);
  if (!fs.existsSync(abs)) return null;
  return { data: fs.readFileSync(abs), ext: path.extname(relPath).slice(1).toLowerCase() };
}

function writeProjectBuffer(projectId: string, relPath: string, data: Buffer): void {
  ensureProjectDirs(projectId);
  const abs = path.join(projectDir(projectId), relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}

async function rasterizeImageToPng(inputAbs: string, outAbs: string, width: number, height: number): Promise<void> {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  await sharp(inputAbs).resize(width, height, { fit: 'cover' }).png().toFile(outAbs);
}

function writeProjectFile(projectId: string, relPath: string, content: string): void {
  ensureProjectDirs(projectId);
  const abs = path.join(projectDir(projectId), relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

function studioStyle(projectId: string): string | null {
  const project = getProjectRow(projectId);
  return project?.style_preset ?? null;
}

async function finalizeWithAdapter(
  projectId: string,
  task: Task,
  params: ShotParams & NodeParams,
  adapter: ModelAdapter,
): Promise<void> {
  const database = db(projectId);
  const model = modelOf(params.model_key);
  const ratio = (params.ratio ?? '16:9') as AspectRatio;
  const duration = params.duration_sec ?? 5;
  const seed = params.seed ?? Math.floor(Math.random() * 900000) + 1000;
  const size = pixelSize(ratio);
  const kind: 'image' | 'video' = task.type === 'video_gen' ? 'video' : 'image';
  const versionId = uid(task.target_type === 'shot' ? 'ver_' : 'nver_');
  const baseDir = task.target_type === 'shot' ? `renders/shots/${task.target_id}` : `renders/canvas/${task.target_id}`;
  const onStage = (stage: string, progress: number) => {
    run(database, 'UPDATE task SET stage = ?, progress = ? WHERE id = ?', stage, Math.min(0.95, Math.max(0.05, progress)), task.id);
    publish({ type: 'task', project_id: projectId, task_id: task.id });
  };

  try {
    onStage('提交真实模型', 0.4);
    const references = (params.refs ?? [])
      .map((ref) => readAssetImage(projectId, ref.asset_id))
      .filter((item): item is { data: Buffer; ext: string } => Boolean(item))
      .slice(0, 3);
    const firstFrame =
      readRelImage(projectId, params.first_frame?.file_path) ?? readAssetImage(projectId, params.first_frame?.asset_id);
    const result = await adapter.generate(
      {
        kind,
        prompt: params.prompt ?? '',
        negativePrompt: params.negative_prompt,
        width: size.w,
        height: size.h,
        ratio,
        seed,
        durationSec: duration,
        firstFrame,
        references,
      },
      onStage,
    );

    const isVideo = /^(mp4|webm|mov|m4v)$/i.test(result.ext);
    let fileRel: string;
    let posterRel: string | null = null;
    let thumbRel: string | null;
    let finalKind: 'image' | 'video';

    if (isVideo) {
      fileRel = `${baseDir}/${versionId}.${result.ext}`;
      writeProjectBuffer(projectId, fileRel, result.data);
      finalKind = 'video';
      const probe = await probeVideo(absProjectFile(projectId, fileRel));
      const posterRelPath = `${baseDir}/${versionId}-poster.jpg`;
      onStage('抽帧生成海报', 0.9);
      const ok = await extractFrame(absProjectFile(projectId, fileRel), absProjectFile(projectId, posterRelPath), Math.min(0.2, Math.max(0.05, probe.duration / 2)), size.w);
      posterRel = ok ? posterRelPath : null;
      thumbRel = posterRel;
    } else if (kind === 'video') {
      const imageRel = `${baseDir}/${versionId}.${result.ext}`;
      writeProjectBuffer(projectId, imageRel, result.data);
      const posterPngRel = `${baseDir}/${versionId}-poster.png`;
      if (mediaReady()) {
        onStage('编码 mp4', 0.88);
        try {
          await rasterizeImageToPng(absProjectFile(projectId, imageRel), absProjectFile(projectId, posterPngRel), size.w, size.h);
          const mp4Rel = `${baseDir}/${versionId}.mp4`;
          await makeKenBurnsClip({
            inputPng: absProjectFile(projectId, posterPngRel),
            outMp4: absProjectFile(projectId, mp4Rel),
            durationSec: duration,
            width: size.w,
            height: size.h,
            camera: (params as ShotParams).camera ?? null,
          });
          fileRel = mp4Rel;
          posterRel = posterPngRel;
          thumbRel = posterPngRel;
          finalKind = 'video';
        } catch (err) {
          console.warn('[adapter] 图片转动图失败，保留图片版本：', (err as Error).message.slice(0, 200));
          fileRel = imageRel;
          posterRel = imageRel;
          thumbRel = imageRel;
          finalKind = 'image';
        }
      } else {
        fileRel = imageRel;
        posterRel = imageRel;
        thumbRel = imageRel;
        finalKind = 'image';
      }
    } else {
      fileRel = `${baseDir}/${versionId}.${result.ext}`;
      writeProjectBuffer(projectId, fileRel, result.data);
      posterRel = fileRel;
      finalKind = 'image';
      const thumbRelPath = `thumbs/${versionId}.jpg`;
      try {
        await makeThumbnail(absProjectFile(projectId, fileRel), absProjectFile(projectId, thumbRelPath));
        thumbRel = thumbRelPath;
      } catch {
        thumbRel = fileRel;
      }
    }

    const snapshot = {
      ...params,
      seed,
      demo: false,
      real: true,
      frozen_at: now(),
      adapter: result.meta,
      refs_snapshot: params.refs ?? [],
      media: { width: size.w, height: size.h, engine: adapter.label },
    };
    const cost = model.price_per_sec ? Number((model.price_per_sec * duration).toFixed(3)) : 0;
    onStage('写入版本', 0.95);

    if (task.target_type === 'shot') {
      const shot = get<{ id: string; chapter_id: string }>(database, 'SELECT id, chapter_id FROM shot WHERE id = ?', task.target_id);
      if (!shot) throw new Error('分镜已被删除');
      run(
        database,
        `INSERT INTO shot_version (id, shot_id, video_path, poster_path, thumb_path, params_json, model_key, seed, duration_sec, cost_amount, is_favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        versionId,
        shot.id,
        fileRel,
        posterRel,
        thumbRel,
        JSON.stringify(snapshot),
        params.model_key,
        seed,
        duration,
        cost,
        now(),
      );
      run(
        database,
        "UPDATE shot SET status = 'generated', selected_version_id = ?, updated_at = ?, duration_sec = ?, aspect_ratio = ?, model_key = ?, prompt = ? WHERE id = ?",
        versionId,
        now(),
        duration,
        ratio,
        params.model_key,
        params.prompt ?? '',
        shot.id,
      );
      publish({ type: 'shot', project_id: projectId, chapter_id: shot.chapter_id, shot_id: shot.id });
    } else if (task.target_type === 'node') {
      const node = get<{ id: string; canvas_id: string }>(database, 'SELECT id, canvas_id FROM node WHERE id = ?', task.target_id);
      if (!node) throw new Error('节点已被删除');
      database.exec('BEGIN');
      try {
        run(database, 'UPDATE node_version SET selected = 0 WHERE node_id = ?', node.id);
        run(
          database,
          `INSERT INTO node_version (id, node_id, kind, file_path, thumb_path, params_json, asset_id, batch_id, selected, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?)`,
          versionId,
          node.id,
          finalKind,
          fileRel,
          thumbRel,
          JSON.stringify(snapshot),
          params.batch_id ?? null,
          now(),
        );
        run(database, "UPDATE node SET status = 'done', updated_at = ? WHERE id = ?", now(), node.id);
        const downstream = all<{ dst_id: string }>(database, 'SELECT dst_id FROM edge WHERE src_id = ?', node.id);
        for (const { dst_id } of downstream) {
          run(database, "UPDATE node SET status = 'stale', updated_at = ? WHERE id = ? AND status IN ('done','failed')", now(), dst_id);
        }
        database.exec('COMMIT');
      } catch (err) {
        database.exec('ROLLBACK');
        throw err;
      }
      publish({ type: 'node', project_id: projectId, canvas_id: node.canvas_id, node_id: node.id });
    }

    run(
      database,
      "UPDATE task SET status = 'done', progress = 1, stage = '完成', error_code = NULL, error_msg = NULL, finished_at = ? WHERE id = ?",
      now(),
      task.id,
    );
    publish({ type: 'task', project_id: projectId, task_id: task.id });
    publish({ type: 'toast', project_id: projectId, tone: 'ok', message: `${adapter.label} 生成完成，已写入真实产物` });
    console.log(`[adapter] ${adapter.id} 完成 ${task.type} ${task.target_id} → ${fileRel} (${result.data.length} bytes)`);
  } catch (err) {
    const code = err instanceof AdapterError ? err.code : 'NETWORK';
    console.error('[adapter] 真实模型生成失败', err);
    failTask(projectId, task, code, `真实模型生成失败：${(err as Error).message}`);
  }
}

async function finalizeAssetTask(projectId: string, task: Task, params: Record<string, unknown>): Promise<void> {
  const database = db(projectId);
  const assetId = task.target_id;
  const ratio = String(params.ratio ?? '16:9') as AspectRatio;
  const size = pixelSize(ratio);
  const seed = Number(params.seed ?? Math.floor(Math.random() * 900000) + 1000);
  const prompt = String(params.prompt ?? '');
  const category = String(params.category ?? 'other');
  const name = String(params.asset_name ?? 'AI 生成素材');
  const adapter = resolveModelAdapter(params.model_key ? String(params.model_key) : null);
  const datePart = new Date().toISOString().slice(0, 10);
  const characterId = params.character_id ? String(params.character_id) : null;
  const characterRow = characterId
    ? get<{ id: string; canonical_asset_id: string | null }>(database, 'SELECT id, canonical_asset_id FROM character WHERE id = ?', characterId)
    : null;
  const referenceIds = new Set<string>();
  if (characterRow?.canonical_asset_id && params.use_reference !== false) referenceIds.add(characterRow.canonical_asset_id);
  if (Array.isArray(params.reference_asset_ids)) {
    for (const id of params.reference_asset_ids) if (typeof id === 'string') referenceIds.add(id);
  }
  const references = [...referenceIds]
    .map((id) => readAssetImage(projectId, id))
    .filter((item): item is { data: Buffer; ext: string } => Boolean(item))
    .slice(0, 3);
  const onStage = (stage: string, progress: number) => {
    run(database, 'UPDATE task SET stage = ?, progress = ? WHERE id = ?', stage, Math.min(0.95, Math.max(0.05, progress)), task.id);
    publish({ type: 'task', project_id: projectId, task_id: task.id });
  };

  try {
    let data: Buffer;
    let ext = 'png';
    let demo = true;
    let adapterMeta: Record<string, unknown> | null = null;

    if (adapter) {
      onStage(references.length ? '提交真实图片模型（带参考图）' : '提交真实图片模型', 0.4);
      const result = await adapter.generate(
        {
          kind: 'image',
          prompt,
          negativePrompt: params.negative_prompt ? String(params.negative_prompt) : undefined,
          width: size.w,
          height: size.h,
          ratio,
          seed,
          durationSec: 0,
          firstFrame: null,
          references,
        },
        onStage,
      );
      if (/^(mp4|webm|mov|m4v)$/i.test(result.ext)) throw new AdapterError('PARAM', '资产图片任务返回了视频，请检查适配器配置');
      data = result.data;
      ext = result.ext || 'png';
      demo = false;
      adapterMeta = result.meta;
    } else {
      onStage('演示渲染资产', 0.5);
      const categoryLabel = category === 'character' ? '角色定妆' : category === 'scene' ? '场景设定' : category === 'prop' ? '道具设定' : '素材';
      const svg = renderScene({
        prompt,
        ratio,
        seed,
        styleId: params.style_id ? String(params.style_id) : studioStyle(projectId),
        animated: false,
        label: `DEMO · ${categoryLabel}`,
      });
      const tmpAbs = absProjectFile(projectId, `assets/generated/.tmp-${assetId}.png`);
      await rasterizeSvg(svg, tmpAbs, size.w, size.h);
      data = fs.readFileSync(tmpAbs);
      fs.rmSync(tmpAbs, { force: true });
      ext = 'png';
    }

    const fileRel = `assets/generated/${datePart}/${assetId}.${ext}`;
    writeProjectBuffer(projectId, fileRel, data);
    const thumbRel = `thumbs/${assetId}.jpg`;
    try {
      await makeThumbnail(absProjectFile(projectId, fileRel), absProjectFile(projectId, thumbRel));
    } catch {
      /* 缩略图失败时用原图 */
    }
    let width = size.w;
    let height = size.h;
    try {
      const info = await imageMeta(absProjectFile(projectId, fileRel));
      if (info.width && info.height) {
        width = info.width;
        height = info.height;
      }
    } catch {
      /* ignore */
    }
    const digest = crypto.createHash('sha1').update(data).digest('hex');
    let isCanonical = 0;
    if (characterRow && !characterRow.canonical_asset_id) {
      isCanonical = 1;
      run(database, 'UPDATE character SET canonical_asset_id = ?, updated_at = ? WHERE id = ?', assetId, now(), characterRow.id);
    }
    onStage('写入资产库', 0.95);
    run(
      database,
      `INSERT OR REPLACE INTO asset
        (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash, source,
         category, role, character_id, is_canonical, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, 'image', ?, ?, ?, ?, ?, NULL, ?, ?, 'generated', ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active', ?, ?)`,
      assetId,
      projectId,
      name,
      fileRel,
      thumbRel,
      width,
      height,
      data.length,
      digest,
      category,
      params.role ? String(params.role) : null,
      characterId,
      isCanonical,
      prompt,
      params.negative_prompt ? String(params.negative_prompt) : null,
      params.model_key ? String(params.model_key) : null,
      JSON.stringify({ ...params, demo, real: !demo, seed, frozen_at: now(), adapter: adapterMeta }),
      now(),
      now(),
    );
    publish({ type: 'asset', project_id: projectId, asset_id: assetId });
    run(
      database,
      "UPDATE task SET status = 'done', progress = 1, stage = '完成', error_code = NULL, error_msg = NULL, finished_at = ? WHERE id = ?",
      now(),
      task.id,
    );
    publish({ type: 'task', project_id: projectId, task_id: task.id });
    publish({
      type: 'toast',
      project_id: projectId,
      tone: 'ok',
      message: demo ? `已生成「${name}」（演示引擎）` : `已生成「${name}」（${adapter?.label}）`,
    });
  } catch (err) {
    const code = err instanceof AdapterError ? err.code : 'NETWORK';
    console.error('[asset] 资产生成失败', err);
    failTask(projectId, task, code, `资产生成失败：${(err as Error).message}`);
  }
}

async function finalizeTask(projectId: string, task: Task): Promise<void> {
  const database = db(projectId);
  const params = safeJson<ShotParams & NodeParams>(task.params_json, {} as ShotParams & NodeParams);
  const model = modelOf(params.model_key);
  const demo = model.status !== 'ready';

  if (params.force_error) {
    failTask(projectId, task, params.force_error, forceErrorMessage(params.force_error));
    return;
  }
  if (task.type === 'image_gen' || task.type === 'video_gen') {
    const adapter = resolveModelAdapter(params.model_key);
    if (adapter && task.target_type !== 'asset') {
      await finalizeWithAdapter(projectId, task, params, adapter);
      return;
    }
  }
  if (task.target_type === 'asset') {
    await finalizeAssetTask(projectId, task, params as unknown as Record<string, unknown>);
    return;
  }
  const prompt = params.prompt || '';
  const failureMarker = /\[fail:(PARAM|MODERATION|NETWORK|QUOTA)\]/i.exec(prompt);
  if (failureMarker) {
    const code = failureMarker[1].toUpperCase() as TaskErrorCode;
    failTask(projectId, task, code, forceErrorMessage(code));
    return;
  }

  try {
    if (task.target_type === 'shot') {
      const shot = get<{ id: string; chapter_id: string; aspect_ratio: AspectRatio; style_preset?: string | null }>(
        database,
        'SELECT id, chapter_id, aspect_ratio FROM shot WHERE id = ?',
        task.target_id,
      );
      if (!shot) throw new Error('分镜已被删除');
      const ratio = (params.ratio ?? shot.aspect_ratio ?? '16:9') as AspectRatio;
      const duration = params.duration_sec ?? 5;
      const seed = params.seed ?? Math.floor(Math.random() * 900000) + 1000;
      const versionId = uid('ver_');
      const style = params.style_id ?? studioStyle(projectId);
      const camera = params.camera ?? null;
      const svg = renderScene({
        prompt,
        ratio,
        seed,
        styleId: style,
        animated: true,
        durationSec: duration,
        camera,
        label: `DEMO · ${model.name} · ${duration}s`,
      });
      const poster = renderScene({
        prompt,
        ratio,
        seed,
        styleId: style,
        animated: false,
        label: `DEMO · ${model.name} · ${duration}s`,
      });
      const svgRel = `renders/shots/${shot.id}/${versionId}.svg`;
      const posterSvgRel = `renders/shots/${shot.id}/${versionId}-poster.svg`;
      writeProjectFile(projectId, svgRel, svg);
      writeProjectFile(projectId, posterSvgRel, poster);
      let relVideo = svgRel;
      let relPoster = posterSvgRel;
      let mediaInfo: Record<string, unknown> | null = null;
      if (task.type === 'image_gen' || params.image_stage) {
        const size = pixelSize(ratio);
        let imageRel = posterSvgRel;
        if (mediaReady()) {
          try {
            const pngRel = `renders/shots/${shot.id}/${versionId}.png`;
            await rasterizeSvg(poster, absProjectFile(projectId, pngRel), size.w, size.h);
            imageRel = pngRel;
          } catch (err) {
            console.warn('[image] 分镜静帧栅格化失败，保留 SVG：', (err as Error).message.slice(0, 200));
          }
        }
        const imageSnapshot = {
          ...params,
          seed,
          demo,
          image_stage: true,
          frozen_at: now(),
          refs_snapshot: params.refs,
          media: { width: size.w, height: size.h, engine: 'demo-still' },
        };
        run(
          database,
          `INSERT INTO shot_version (id, shot_id, video_path, poster_path, thumb_path, params_json, model_key, seed, duration_sec, cost_amount, is_favorite, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
          versionId,
          shot.id,
          imageRel,
          imageRel,
          imageRel,
          JSON.stringify(imageSnapshot),
          params.model_key,
          seed,
          duration,
          now(),
        );
        run(
          database,
          "UPDATE shot SET status = 'generated', selected_version_id = ?, updated_at = ?, aspect_ratio = ?, prompt = ? WHERE id = ?",
          versionId,
          now(),
          ratio,
          prompt,
          shot.id,
        );
        publish({ type: 'shot', project_id: projectId, chapter_id: shot.chapter_id, shot_id: shot.id });
        run(
          database,
          "UPDATE task SET status = 'done', progress = 1, stage = '完成', error_code = NULL, error_msg = NULL, finished_at = ? WHERE id = ?",
          now(),
          task.id,
        );
        publish({ type: 'task', project_id: projectId, task_id: task.id });
        publish({ type: 'toast', project_id: projectId, tone: 'ok', message: '分镜静帧完成，可选「用此图生成视频」' });
        return;
      }
      if (mediaReady()) {
        try {
          run(database, "UPDATE task SET stage = '编码中', progress = 0.95 WHERE id = ?", task.id);
          publish({ type: 'task', project_id: projectId, task_id: task.id });
          const size = pixelSize(ratio);
          const firstFrameImage = readRelImage(projectId, params.first_frame?.file_path) ?? readAssetImage(projectId, params.first_frame?.asset_id);
          const pngRel = `renders/shots/${shot.id}/${versionId}-poster.png`;
          if (firstFrameImage) {
            fs.mkdirSync(path.dirname(absProjectFile(projectId, pngRel)), { recursive: true });
            await sharp(firstFrameImage.data).resize(size.w, size.h, { fit: 'cover' }).png().toFile(absProjectFile(projectId, pngRel));
          } else {
            await rasterizeSvg(poster, absProjectFile(projectId, pngRel), size.w, size.h);
          }
          const mp4Rel = `renders/shots/${shot.id}/${versionId}.mp4`;
          await makeKenBurnsClip({
            inputPng: absProjectFile(projectId, pngRel),
            outMp4: absProjectFile(projectId, mp4Rel),
            durationSec: duration,
            width: size.w,
            height: size.h,
            camera,
          });
          relVideo = mp4Rel;
          relPoster = pngRel;
          mediaInfo = { engine: 'sharp+ffmpeg', fps: 24, width: size.w, height: size.h };
        } catch (mediaErr) {
          console.warn('[media] 分镜编码失败，回落到 SVG：', (mediaErr as Error).message.slice(0, 240));
        }
      }
      const snapshot = {
        ...params,
        seed,
        demo,
        frozen_at: now(),
        refs_snapshot: params.refs,
        ...(mediaInfo ? { media: mediaInfo } : {}),
      };
      const cost = model.price_per_sec ? Number((model.price_per_sec * duration).toFixed(3)) : 0;
      run(
        database,
        `INSERT INTO shot_version (id, shot_id, video_path, poster_path, thumb_path, params_json, model_key, seed, duration_sec, cost_amount, is_favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        versionId,
        shot.id,
        relVideo,
        relPoster,
        relPoster,
        JSON.stringify(snapshot),
        params.model_key,
        seed,
        duration,
        cost,
        now(),
      );
      run(
        database,
        "UPDATE shot SET status = 'generated', selected_version_id = ?, updated_at = ?, duration_sec = ?, aspect_ratio = ?, model_key = ?, prompt = ? WHERE id = ?",
        versionId,
        now(),
        duration,
        ratio,
        params.model_key,
        prompt,
        shot.id,
      );
      publish({ type: 'shot', project_id: projectId, chapter_id: shot.chapter_id, shot_id: shot.id });
    } else if (task.target_type === 'node') {
      const node = get<{ id: string; canvas_id: string; type: string; data_json: string }>(
        database,
        'SELECT id, canvas_id, type, data_json FROM node WHERE id = ?',
        task.target_id,
      );
      if (!node) throw new Error('节点已被删除');
      const ratio = (params.ratio ?? '16:9') as AspectRatio;
      const seed = params.seed ?? Math.floor(Math.random() * 900000) + 1000;
      const kind: 'image' | 'video' = task.type === 'video_gen' ? 'video' : 'image';
      const versionId = uid('nver_');
      const style = params.style_id ?? studioStyle(projectId);
      const size = pixelSize(ratio);
      const duration = params.duration_sec ?? 5;
      let fileRel = `renders/canvas/${node.id}/${versionId}.svg`;
      let thumbRel = fileRel;
      let finalKind: 'image' | 'video' = kind;
      let extracted = false;

      if (task.type === 'extract' && mediaReady()) {
        let absSrc: string | null = null;
        if (params.source_video_path && /\.(mp4|webm|mov|m4v)$/i.test(params.source_video_path)) {
          absSrc = absProjectFile(projectId, params.source_video_path);
        } else if (params.source_asset_id) {
          const source = get<{ kind: string; file_path: string }>(database, 'SELECT kind, file_path FROM asset WHERE id = ?', params.source_asset_id);
          if (source && source.kind === 'video') absSrc = absProjectFile(projectId, source.file_path);
        }
        if (absSrc && fs.existsSync(absSrc)) {
          try {
            run(database, "UPDATE task SET stage = '抽帧中', progress = 0.95 WHERE id = ?", task.id);
            publish({ type: 'task', project_id: projectId, task_id: task.id });
            const probe = await probeVideo(absSrc);
            const at = params.extract_at === 'last' ? Math.max(0.05, probe.duration - 0.2) : Math.min(0.2, probe.duration / 2);
            const pngRel = `renders/canvas/${node.id}/${versionId}-frame.png`;
            const ok = await extractFrame(absSrc, absProjectFile(projectId, pngRel), at, size.w);
            if (!ok) throw new Error('抽帧失败');
            fileRel = pngRel;
            thumbRel = pngRel;
            finalKind = 'image';
            extracted = true;
          } catch (err) {
            console.warn('[media] 抽帧失败，回落到演示静帧：', (err as Error).message.slice(0, 240));
          }
        }
      }

      if (!extracted) {
        const svg = renderScene({
          prompt,
          ratio,
          seed,
          styleId: style,
          animated: kind === 'video',
          durationSec: duration,
          label: `DEMO · ${model.name}${params.upscale ? ` · ${params.upscale}×` : ''}`,
        });
        writeProjectFile(projectId, fileRel, svg);
        if (mediaReady()) {
          try {
            run(database, "UPDATE task SET stage = '编码中', progress = 0.95 WHERE id = ?", task.id);
            publish({ type: 'task', project_id: projectId, task_id: task.id });
            const pngRel = `renders/canvas/${node.id}/${versionId}.png`;
            await rasterizeSvg(svg, absProjectFile(projectId, pngRel), size.w, size.h);
            if (kind === 'video') {
              const mp4Rel = `renders/canvas/${node.id}/${versionId}.mp4`;
              await makeKenBurnsClip({
                inputPng: absProjectFile(projectId, pngRel),
                outMp4: absProjectFile(projectId, mp4Rel),
                durationSec: duration,
                width: size.w,
                height: size.h,
                camera: null,
              });
              fileRel = mp4Rel;
              thumbRel = pngRel;
            } else {
              fileRel = pngRel;
              thumbRel = pngRel;
            }
          } catch (err) {
            console.warn('[media] 节点编码失败，回落到 SVG：', (err as Error).message.slice(0, 240));
          }
        }
      }

      database.exec('BEGIN');
      try {
        run(database, 'UPDATE node_version SET selected = 0 WHERE node_id = ?', node.id);
        run(
          database,
          `INSERT INTO node_version (id, node_id, kind, file_path, thumb_path, params_json, asset_id, batch_id, selected, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1, ?)`,
          versionId,
          node.id,
          finalKind,
          fileRel,
          thumbRel,
          JSON.stringify({ ...params, seed, demo, frozen_at: now(), extracted }),
          params.batch_id ?? null,
          now(),
        );
        run(database, "UPDATE node SET status = 'done', updated_at = ? WHERE id = ?", now(), node.id);
        // 下游标记 stale（不自动重跑）
        const downstream = all<{ dst_id: string }>(database, 'SELECT dst_id FROM edge WHERE src_id = ?', node.id);
        for (const { dst_id } of downstream) {
          run(database, "UPDATE node SET status = 'stale', updated_at = ? WHERE id = ? AND status IN ('done','failed')", now(), dst_id);
        }
        database.exec('COMMIT');
      } catch (err) {
        database.exec('ROLLBACK');
        throw err;
      }
      publish({ type: 'node', project_id: projectId, canvas_id: node.canvas_id, node_id: node.id });
    }
    run(
      database,
      "UPDATE task SET status = 'done', progress = 1, stage = '完成', error_code = NULL, error_msg = NULL, finished_at = ? WHERE id = ?",
      now(),
      task.id,
    );
    publish({ type: 'task', project_id: projectId, task_id: task.id });
    publish({
      type: 'toast',
      project_id: projectId,
      tone: 'ok',
      message: task.type === 'video_gen' ? '视频生成完成，已自动选中新版本' : '生成完成',
    });
  } catch (err) {
    console.error('[task] 落盘失败', err);
    failTask(projectId, task, 'NETWORK', `落盘失败：${(err as Error).message}`);
  }
}

function forceErrorMessage(code: TaskErrorCode): string {
  switch (code) {
    case 'PARAM':
      return '提示词超出模型上限（或缺少首帧），请调整后重试';
    case 'MODERATION':
      return '参考图未通过内容审核，请更换参考图或改写提示词';
    case 'QUOTA':
      return '显存不足：请卸载其他模型，或把分辨率降到 720p';
    default:
      return '网络中断，任务已保留参数快照，可直接重试';
  }
}

export function cancelTask(projectId: string, taskId: string): Task {
  const task = getTask(projectId, taskId);
  if (!task) throw new Error('任务不存在');
  if (task.status === 'done' || task.status === 'failed' || task.status === 'canceled') return task;
  const database = db(projectId);
  run(database, "UPDATE task SET status = 'canceled', stage = '已取消', finished_at = ? WHERE id = ?", now(), taskId);
  active.delete(taskId);
  if (task.target_type === 'shot') {
    run(database, "UPDATE shot SET status = 'draft', updated_at = ? WHERE id = ? AND status IN ('queued','generating')", now(), task.target_id);
  } else if (task.target_type === 'node') {
    run(database, "UPDATE node SET status = 'idle', updated_at = ? WHERE id = ? AND status IN ('queued','running')", now(), task.target_id);
  }
  publish({ type: 'task', project_id: projectId, task_id: taskId });
  return getTask(projectId, taskId) as Task;
}

export function retryTask(projectId: string, taskId: string): Task {
  const task = getTask(projectId, taskId);
  if (!task) throw new Error('任务不存在');
  const database = db(projectId);
  run(
    database,
    "UPDATE task SET status = 'queued', progress = 0, stage = '排队中', error_code = NULL, error_msg = NULL, finished_at = NULL, client_request_id = NULL WHERE id = ?",
    taskId,
  );
  if (task.target_type === 'shot') {
    run(database, "UPDATE shot SET status = 'queued', updated_at = ? WHERE id = ?", now(), task.target_id);
  } else if (task.target_type === 'node') {
    run(database, "UPDATE node SET status = 'queued', updated_at = ? WHERE id = ?", now(), task.target_id);
  }
  publish({ type: 'task', project_id: projectId, task_id: taskId });
  return getTask(projectId, taskId) as Task;
}

export function clearCompleted(projectId?: string | null): number {
  const ids = projectId ? [projectId] : listProjectIds();
  let removed = 0;
  for (const id of ids) {
    const res = run(db(id), "DELETE FROM task WHERE status IN ('done','canceled','failed','interrupted')");
    removed += res.changes;
  }
  return removed;
}

export function taskStatusLabel(task: Task): string {
  const stage = task.stage ? ` · ${task.stage}` : '';
  return `${task.status}${stage}`;
}

export const DEMO_VIDEO_MODEL = DEMO_MODEL.video;
