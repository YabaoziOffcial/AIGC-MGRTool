import fs from 'node:fs';
import path from 'node:path';
import type {
  Asset,
  AspectRatio,
  BatchGenerateInput,
  GenerateShotInput,
  GenMode,
  Shot,
  ShotVersion,
} from '../../shared/types.ts';
import { ASPECT_RATIOS, DEMO_MODEL, GEN_MODES, MODELS } from '../../shared/constants.ts';
import { projectDir } from '../config.ts';
import { publish } from '../events.ts';
import { all, db, get, getProjectRow, run, updateProjectJson } from '../db.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { resolveShotRefs, syncShotRefs } from '../refs.ts';
import { enqueueTask, modelOf, toTaskView } from '../tasks.ts';
import { ApiError, badRequest, clamp, now, uid } from '../util.ts';
import { findChapter, findShot, activeTaskFor, quoteForShots, shotWithVersions } from './shared.ts';

const VALID_MODES: GenMode[] = GEN_MODES.map((m) => m.key);
const VALID_RATIOS: AspectRatio[] = ASPECT_RATIOS.map((r) => r.key);

function modelDuration(modelKey: string, requested: number): number {
  const model = modelOf(modelKey);
  const min = model.duration?.[0] ?? 3;
  const max = model.duration?.[1] ?? 30;
  return clamp(Math.round(requested || 5), min, max);
}

function requirePrompt(prompt: string): void {
  if (!prompt.trim()) throw badRequest('提示词不能为空', 'prompt');
  if (prompt.length > 2000) throw badRequest('提示词超过 2000 字上限', 'prompt');
}

function validateShotPayload(projectId: string, shot: Shot, patchPrompt: string, mode: GenMode, refsCount: number): void {
  requirePrompt(patchPrompt);
  const database = db(projectId);
  if (mode === 'first_frame' && !shot.first_frame_asset_id) throw badRequest('首帧模式需要先选择首帧图', 'first_frame_asset_id');
  if (mode === 'first_last' && (!shot.first_frame_asset_id || !shot.last_frame_asset_id)) {
    throw badRequest('首尾帧模式需要同时选择首帧与尾帧', 'first_frame_asset_id');
  }
  if (mode === 'first_last' && shot.first_frame_asset_id && shot.last_frame_asset_id) {
    const first = get<{ width: number | null; height: number | null }>(database, 'SELECT width, height FROM asset WHERE id = ?', shot.first_frame_asset_id);
    const last = get<{ width: number | null; height: number | null }>(database, 'SELECT width, height FROM asset WHERE id = ?', shot.last_frame_asset_id);
    if (first?.width && first.height && last?.width && last.height) {
      const a = first.width / first.height;
      const b = last.width / last.height;
      if (Math.abs(a - b) > 0.06) throw badRequest('首帧与尾帧比例不一致，请换图或改用其他模式', 'first_frame_asset_id');
    }
  }
  if (mode === 'reference' && refsCount === 0) {
    throw badRequest('全能参考模式至少需要引用一个资产（提示词里用 @ 选择）', 'prompt');
  }
}

function makeParams(opts: {
  shot: Shot;
  prompt: string;
  modelKey: string;
  mode: GenMode;
  ratio: AspectRatio;
  duration: number;
  seed: number | null;
  styleId: string | null;
  projectId: string;
  firstFrameOverride?: { file_path: string; asset_id?: string | null } | null;
  imageStage?: boolean;
}): Record<string, unknown> {
  const refs = resolveShotRefs(opts.projectId, opts.shot);
  const first = opts.firstFrameOverride
    ? { id: opts.firstFrameOverride.asset_id ?? '', file_path: opts.firstFrameOverride.file_path }
    : opts.shot.first_frame_asset_id
      ? get<{ id: string; file_path: string }>(db(opts.projectId), 'SELECT id, file_path FROM asset WHERE id = ?', opts.shot.first_frame_asset_id)
      : null;
  const last = opts.shot.last_frame_asset_id
    ? get<{ id: string; file_path: string }>(db(opts.projectId), 'SELECT id, file_path FROM asset WHERE id = ?', opts.shot.last_frame_asset_id)
    : null;
  const model = modelOf(opts.modelKey);
  return {
    shot_id: opts.shot.id,
    prompt: opts.prompt,
    negative_prompt: opts.shot.negative_prompt ?? '',
    model_key: opts.modelKey,
    gen_mode: opts.mode,
    ratio: opts.ratio,
    duration_sec: opts.duration,
    seed: opts.seed,
    style_id: opts.styleId,
    camera: opts.shot.camera_json ? (() => { try { return JSON.parse(opts.shot.camera_json as string); } catch { return null; } })() : null,
    refs: refs.map((r) => ({ asset_id: r.asset.id, role: r.role, name: r.asset.name, updated_at: r.asset.updated_at })),
    first_frame: first ? { asset_id: first.id || null, file_path: first.file_path } : null,
    image_stage: Boolean(opts.imageStage),
    last_frame: last ? { asset_id: last.id, file_path: last.file_path } : null,
    demo: model.status !== 'ready',
    submitted_at: now(),
  };
}

export function registerStoryboardRoutes(): void {
  getRoute('/api/chapters/:chapterId/shots', ({ params }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const shots = all<Shot>(db(projectId), 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    return shots.map((shot) => shotWithVersions(projectId, shot));
  });

  postRoute('/api/chapters/:chapterId/shots', ({ params, body }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as Record<string, unknown>;
    const database = db(projectId);
    const max = get<{ no: number; order: number }>(
      database,
      'SELECT COALESCE(MAX(no),0) AS no, COALESCE(MAX(order_index),-1) AS "order" FROM shot WHERE chapter_id = ?',
      chapter.id,
    );
    const no = Number(max?.no ?? 0) + 1;
    const order = Number(max?.order ?? -1) + 1;
    const id = uid('sht_');
    const t = now();
    run(
      database,
      `INSERT INTO shot (id, chapter_id, no, scene_name, dialogue, prompt, negative_prompt, gen_mode, duration_sec, aspect_ratio, model_key,
        camera_json, first_frame_asset_id, last_frame_asset_id, selected_version_id, status, order_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'draft', ?, ?, ?)`,
      id,
      chapter.id,
      no,
      input.scene_name ? String(input.scene_name) : null,
      input.dialogue ? String(input.dialogue) : null,
      String(input.prompt ?? ''),
      VALID_MODES.includes(input.gen_mode as GenMode) ? input.gen_mode : project.default_video_mode,
      modelDuration(project.default_video_model, Number(input.duration_sec ?? project.default_duration_sec)),
      VALID_RATIOS.includes(input.aspect_ratio as AspectRatio) ? input.aspect_ratio : project.aspect_ratio,
      String(input.model_key ?? project.default_video_model),
      order,
      t,
      t,
    );
    const shot = get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', id) as Shot;
    syncShotRefs(projectId, shot);
    return shotWithVersions(projectId, shot);
  });

  patchRoute('/api/shots/:shotId', ({ params, body }) => {
    const { projectId, shot } = findShot(params.shotId);
    const input = (body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    if (input.scene_name !== undefined) put('scene_name', input.scene_name === null ? null : String(input.scene_name));
    if (input.dialogue !== undefined) put('dialogue', input.dialogue === null ? null : String(input.dialogue));
    if (input.prompt !== undefined) {
      const prompt = String(input.prompt);
      if (prompt.length > 4000) throw badRequest('提示词过长', 'prompt');
      put('prompt', prompt);
    }
    if (input.negative_prompt !== undefined) put('negative_prompt', input.negative_prompt === null ? null : String(input.negative_prompt));
    if (input.gen_mode !== undefined) {
      if (!VALID_MODES.includes(input.gen_mode as GenMode)) throw badRequest('生成模式不合法', 'gen_mode');
      put('gen_mode', input.gen_mode);
    }
    if (input.duration_sec !== undefined) put('duration_sec', modelDuration(shot.model_key ?? DEMO_MODEL.video, Number(input.duration_sec)));
    if (input.aspect_ratio !== undefined) {
      if (!VALID_RATIOS.includes(input.aspect_ratio as AspectRatio)) throw badRequest('比例不合法', 'aspect_ratio');
      put('aspect_ratio', input.aspect_ratio);
    }
    if (input.model_key !== undefined) {
      if (!MODELS.some((m) => m.key === input.model_key)) throw badRequest('模型不存在', 'model_key');
      put('model_key', input.model_key);
    }
    if (input.camera_json !== undefined) put('camera_json', input.camera_json === null ? null : String(input.camera_json));
    if (input.first_frame_asset_id !== undefined) put('first_frame_asset_id', input.first_frame_asset_id || null);
    if (input.last_frame_asset_id !== undefined) put('last_frame_asset_id', input.last_frame_asset_id || null);
    if (input.no !== undefined) put('no', Math.max(1, Math.round(Number(input.no))));
    if (input.status !== undefined) {
      if (!['draft', 'generated', 'final'].includes(String(input.status))) throw badRequest('分镜状态不合法', 'status');
      put('status', input.status);
    }

    // 首帧/尾帧变化时自动切换生成模式
    const nextFirst = input.first_frame_asset_id !== undefined ? (input.first_frame_asset_id as string | null) : shot.first_frame_asset_id;
    const nextLast = input.last_frame_asset_id !== undefined ? (input.last_frame_asset_id as string | null) : shot.last_frame_asset_id;
    if (input.gen_mode === undefined && (input.first_frame_asset_id !== undefined || input.last_frame_asset_id !== undefined)) {
      if (nextFirst && nextLast) put('gen_mode', 'first_last');
      else if (nextFirst) put('gen_mode', 'first_frame');
    }

    if (sets.length) {
      put('updated_at', now());
      run(db(projectId), `UPDATE shot SET ${sets.join(', ')} WHERE id = ?`, ...values, shot.id);
      updateProjectJson(projectId);
    }
    const updated = get<Shot>(db(projectId), 'SELECT * FROM shot WHERE id = ?', shot.id) as Shot;
    if (input.prompt !== undefined || input.first_frame_asset_id !== undefined || input.last_frame_asset_id !== undefined || input.ref_ids !== undefined) {
      syncShotRefs(projectId, updated, Array.isArray(input.ref_ids) ? (input.ref_ids as string[]) : undefined);
    }
    return shotWithVersions(projectId, updated);
  });

  delRoute('/api/shots/:shotId', ({ params }) => {
    const { projectId, shot } = findShot(params.shotId);
    // 保留 renders 文件：撤销删除时可以按原版本快照恢复（废纸篓式）
    run(db(projectId), 'DELETE FROM shot WHERE id = ?', shot.id);
    updateProjectJson(projectId);
    return { ok: true };
  });

  postRoute('/api/chapters/:chapterId/shots/restore', ({ params, body }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const input = (body ?? {}) as {
      shot?: Partial<Shot>;
      versions?: Partial<ShotVersion>[];
      refs?: { asset_id: string; role: string }[];
    };
    const draft = input.shot;
    if (!draft?.id) throw badRequest('缺少分镜快照', 'shot');
    const database = db(projectId);
    const existing = get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', draft.id);
    if (existing) return shotWithVersions(projectId, existing);

    const max = get<{ no: number; order: number }>(
      database,
      'SELECT COALESCE(MAX(no),0) AS no, COALESCE(MAX(order_index),-1) AS "order" FROM shot WHERE chapter_id = ?',
      chapter.id,
    );
    let no = Number(draft.no ?? Number(max?.no ?? 0) + 1);
    const order = Number(draft.order_index ?? Number(max?.order ?? -1) + 1);
    const insert = (shotNo: number) => {
      run(
        database,
        `INSERT INTO shot (id, chapter_id, no, scene_name, dialogue, prompt, negative_prompt, gen_mode, duration_sec, aspect_ratio, model_key,
          camera_json, first_frame_asset_id, last_frame_asset_id, selected_version_id, status, order_index, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        draft.id,
        chapter.id,
        shotNo,
        draft.scene_name ?? null,
        draft.dialogue ?? null,
        draft.prompt ?? '',
        draft.negative_prompt ?? null,
        draft.gen_mode ?? 'first_frame',
        draft.duration_sec ?? 5,
        draft.aspect_ratio ?? '16:9',
        draft.model_key ?? null,
        draft.camera_json ?? null,
        draft.first_frame_asset_id ?? null,
        draft.last_frame_asset_id ?? null,
        draft.selected_version_id ?? null,
        draft.status ?? 'draft',
        order,
        Number(draft.created_at ?? now()),
        now(),
      );
    };
    try {
      insert(no);
    } catch {
      no = Number(max?.no ?? 0) + 1;
      insert(no);
    }
    for (const version of input.versions ?? []) {
      if (!version.id) continue;
      run(
        database,
        `INSERT OR IGNORE INTO shot_version (id, shot_id, video_path, poster_path, thumb_path, params_json, model_key, seed, duration_sec, cost_amount, is_favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.id,
        draft.id,
        version.video_path ?? null,
        version.poster_path ?? null,
        version.thumb_path ?? null,
        version.params_json ?? '{}',
        version.model_key ?? null,
        version.seed ?? null,
        version.duration_sec ?? null,
        version.cost_amount ?? 0,
        version.is_favorite ?? 0,
        Number(version.created_at ?? now()),
      );
    }
    for (const ref of input.refs ?? []) {
      const asset = get<{ id: string }>(database, 'SELECT id FROM asset WHERE id = ?', ref.asset_id);
      if (!asset) continue;
      run(database, 'INSERT OR IGNORE INTO shot_asset_ref (shot_id, asset_id, role) VALUES (?, ?, ?)', draft.id, ref.asset_id, ref.role);
    }
    updateProjectJson(projectId);
    const shot = get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', draft.id) as Shot;
    return shotWithVersions(projectId, shot);
  });

  postRoute('/api/shots/:shotId/duplicate', ({ params }) => {
    const { projectId, shot } = findShot(params.shotId);
    const database = db(projectId);
    const max = get<{ no: number; order: number }>(
      database,
      'SELECT COALESCE(MAX(no),0) AS no, COALESCE(MAX(order_index),-1) AS "order" FROM shot WHERE chapter_id = ?',
      shot.chapter_id,
    );
    const id = uid('sht_');
    const t = now();
    run(
      database,
      `INSERT INTO shot (id, chapter_id, no, scene_name, dialogue, prompt, negative_prompt, gen_mode, duration_sec, aspect_ratio, model_key,
        camera_json, first_frame_asset_id, last_frame_asset_id, selected_version_id, status, order_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'draft', ?, ?, ?)`,
      id,
      shot.chapter_id,
      Number(max?.no ?? 0) + 1,
      shot.scene_name,
      shot.dialogue,
      shot.prompt,
      shot.negative_prompt,
      shot.gen_mode,
      shot.duration_sec,
      shot.aspect_ratio,
      shot.model_key,
      shot.camera_json,
      shot.first_frame_asset_id,
      shot.last_frame_asset_id,
      Number(max?.order ?? -1) + 1,
      t,
      t,
    );
    const created = get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', id) as Shot;
    syncShotRefs(projectId, created);
    return shotWithVersions(projectId, created);
  });

  postRoute('/api/chapters/:chapterId/reorder', ({ params, body }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const ids = (body as { shot_ids?: string[] } | undefined)?.shot_ids;
    if (!Array.isArray(ids) || ids.length === 0) throw badRequest('缺少 shot_ids', 'shot_ids');
    const database = db(projectId);
    const existing = all<{ id: string }>(database, 'SELECT id FROM shot WHERE chapter_id = ?', chapter.id).map((r) => r.id);
    const set = new Set(existing);
    if (ids.length !== existing.length || ids.some((id) => !set.has(id))) {
      throw badRequest('排序列表与当前分镜不一致，请刷新后重试', 'shot_ids');
    }
    database.exec('BEGIN');
    try {
      ids.forEach((id, index) => {
        run(database, 'UPDATE shot SET order_index = ?, no = ?, updated_at = ? WHERE id = ?', index, index + 1, now(), id);
      });
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw err;
    }
    const shots = all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    return shots.map((shot) => shotWithVersions(projectId, shot));
  });

  postRoute('/api/chapters/:chapterId/renumber', ({ params }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const database = db(projectId);
    const shots = all<{ id: string }>(database, 'SELECT id FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    database.exec('BEGIN');
    try {
      shots.forEach((shot, index) => {
        run(database, 'UPDATE shot SET no = ?, updated_at = ? WHERE id = ?', index + 1, now(), shot.id);
      });
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw err;
    }
    const refreshed = all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    return refreshed.map((shot) => shotWithVersions(projectId, shot));
  });

  /* ── 版本 ── */
  getRoute('/api/shots/:shotId/versions', ({ params }) => {
    const { projectId, shot } = findShot(params.shotId);
    return all<ShotVersion>(db(projectId), 'SELECT * FROM shot_version WHERE shot_id = ? ORDER BY created_at DESC', shot.id);
  });

  postRoute('/api/shots/:shotId/versions/:versionId/sync-asset', ({ params }) => {
    const { projectId, shot } = findShot(params.shotId);
    const database = db(projectId);
    const version = get<ShotVersion>(database, 'SELECT * FROM shot_version WHERE id = ? AND shot_id = ?', params.versionId, shot.id);
    if (!version) throw new ApiError(404, 'NOT_FOUND', '版本不存在');
    const source = version.video_path ?? version.poster_path;
    if (!source) throw badRequest('该版本没有可入库的文件', 'version');
    const existing = get<Asset>(database, "SELECT * FROM asset WHERE project_id = ? AND file_path = ? AND status = 'active'", projectId, source);
    if (existing) return { asset: existing, duplicate: true };
    const project = getProjectRow(projectId);
    const assetId = uid('ast_');
    const t = now();
    const tag = get<{ id: string }>(database, 'SELECT id FROM tag WHERE project_id = ? AND name = ?', projectId, '分镜');
    if (!tag) {
      run(database, 'INSERT INTO tag (id, project_id, name, color) VALUES (?, ?, ?, ?)', uid('tag_'), projectId, '分镜', '#22d3ee');
    }
    const tagId = get<{ id: string }>(database, 'SELECT id FROM tag WHERE project_id = ? AND name = ?', projectId, '分镜')!.id;
    run(
      database,
      `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
        source, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, 'video', ?, ?, ?, NULL, NULL, ?, NULL, NULL, 'generated', ?, NULL, ?, ?, NULL, 'active', ?, ?)`,
      assetId,
      projectId,
      `分镜 ${String(shot.no).padStart(2, '0')} · ${shot.scene_name ?? '镜头'}`,
      source,
      version.thumb_path ?? version.poster_path ?? source,
      (version.duration_sec ?? shot.duration_sec) * 1000,
      shot.prompt,
      version.model_key ?? shot.model_key,
      version.params_json,
      t,
      t,
    );
    run(database, 'INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) VALUES (?, ?)', assetId, tagId);
    publish({ type: 'asset', project_id: projectId, asset_id: assetId });
    return { asset: get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', assetId), duplicate: false, project: project?.name };
  });

  patchRoute('/api/shots/:shotId/versions/:versionId', ({ params, body }) => {
    const { projectId, shot } = findShot(params.shotId);
    const database = db(projectId);
    const version = get<ShotVersion>(database, 'SELECT * FROM shot_version WHERE id = ? AND shot_id = ?', params.versionId, shot.id);
    if (!version) throw new ApiError(404, 'NOT_FOUND', '版本不存在');
    const input = (body ?? {}) as { is_favorite?: boolean; select?: boolean };
    if (input.is_favorite !== undefined) {
      run(database, 'UPDATE shot_version SET is_favorite = ? WHERE id = ?', input.is_favorite ? 1 : 0, version.id);
    }
    if (input.select) {
      run(database, 'UPDATE shot SET selected_version_id = ?, status = ?, updated_at = ? WHERE id = ?', version.id, 'generated', now(), shot.id);
    }
    return shotWithVersions(projectId, get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', shot.id) as Shot);
  });

  delRoute('/api/shots/:shotId/versions/:versionId', ({ params }) => {
    const { projectId, shot } = findShot(params.shotId);
    const database = db(projectId);
    const version = get<ShotVersion>(database, 'SELECT * FROM shot_version WHERE id = ? AND shot_id = ?', params.versionId, shot.id);
    if (!version) throw new ApiError(404, 'NOT_FOUND', '版本不存在');
    run(database, 'DELETE FROM shot_version WHERE id = ?', version.id);
    for (const rel of [version.video_path, version.poster_path, version.thumb_path]) {
      if (!rel) continue;
      try {
        fs.rmSync(path.join(projectDir(projectId), rel), { force: true });
      } catch {
        /* ignore */
      }
    }
    if (shot.selected_version_id === version.id) {
      const next = get<ShotVersion>(database, 'SELECT * FROM shot_version WHERE shot_id = ? ORDER BY created_at DESC LIMIT 1', shot.id);
      run(
        database,
        'UPDATE shot SET selected_version_id = ?, status = ?, updated_at = ? WHERE id = ?',
        next?.id ?? null,
        next ? 'generated' : 'draft',
        now(),
        shot.id,
      );
    }
    return shotWithVersions(projectId, get<Shot>(database, 'SELECT * FROM shot WHERE id = ?', shot.id) as Shot);
  });

  /* ── 生成 ── */
  postRoute('/api/shots/:shotId/generate', ({ params, body }) => {
    const { projectId, shot } = findShot(params.shotId);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as GenerateShotInput;
    if (!input.client_request_id) throw badRequest('缺少 client_request_id（幂等键）', 'client_request_id');
    const modelKey = input.model_key ?? shot.model_key ?? project.default_video_model ?? DEMO_MODEL.video;
    const firstFrameVersion = input.first_frame_version_id
      ? get<{ id: string; video_path: string; shot_id: string }>(
          db(projectId),
          'SELECT id, video_path, shot_id FROM shot_version WHERE id = ? AND shot_id = ?',
          input.first_frame_version_id,
          shot.id,
        )
      : null;
    let mode = (input.gen_mode ?? shot.gen_mode) as GenMode;
    if (firstFrameVersion) mode = 'first_frame';
    const prompt = (input.prompt ?? shot.prompt) ?? '';
    const refs = resolveShotRefs(projectId, shot);
    if (!firstFrameVersion) validateShotPayload(projectId, shot, prompt, mode, refs.length);
    const duration = modelDuration(modelKey, input.duration_sec ?? shot.duration_sec);
    const ratio = (input.aspect_ratio ?? shot.aspect_ratio) as AspectRatio;
    const active = activeTaskFor(db(projectId), 'shot', shot.id);
    if (active && active.status === 'running') throw new ApiError(409, 'TASK_RUNNING', '该分镜正在生成中');

    run(
      db(projectId),
      'UPDATE shot SET prompt = ?, gen_mode = ?, duration_sec = ?, aspect_ratio = ?, model_key = ?, updated_at = ? WHERE id = ?',
      prompt,
      mode,
      duration,
      ratio,
      modelKey,
      now(),
      shot.id,
    );
    const fresh = get<Shot>(db(projectId), 'SELECT * FROM shot WHERE id = ?', shot.id) as Shot;
    const taskParams = makeParams({
      shot: fresh,
      prompt,
      modelKey,
      mode,
      ratio,
      duration,
      seed: input.seed ?? null,
      styleId: project.style_preset ?? null,
      projectId,
      firstFrameOverride: firstFrameVersion ? { file_path: firstFrameVersion.video_path, asset_id: null } : null,
    });
    const { task, duplicate } = enqueueTask({
      projectId,
      type: 'video_gen',
      targetType: 'shot',
      targetId: shot.id,
      params: taskParams,
      clientRequestId: input.client_request_id,
    });
    const quote = quoteForShots([{ shot: fresh, modelKey, duration }]);
    return {
      task: toTaskView(projectId, getProjectRow(projectId)?.name ?? '项目', task),
      duplicate,
      quote,
    };
  });

  postRoute('/api/shots/:shotId/generate-image', ({ params, body }) => {
    const { projectId, shot } = findShot(params.shotId);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as GenerateShotInput;
    if (!input.client_request_id) throw badRequest('缺少 client_request_id（幂等键）', 'client_request_id');
    const modelKey = input.model_key ?? project.default_image_model ?? DEMO_MODEL.image;
    const model = modelOf(modelKey);
    if (!model || model.kind !== 'image') throw badRequest('分镜出图只支持图片模型', 'model_key');
    const prompt = (input.prompt ?? shot.prompt) ?? '';
    requirePrompt(prompt);
    const ratio = (input.aspect_ratio ?? shot.aspect_ratio) as AspectRatio;
    const active = activeTaskFor(db(projectId), 'shot', shot.id);
    if (active && active.status === 'running') throw new ApiError(409, 'TASK_RUNNING', '该分镜正在生成中');
    run(
      db(projectId),
      'UPDATE shot SET prompt = ?, aspect_ratio = ?, updated_at = ? WHERE id = ?',
      prompt,
      ratio,
      now(),
      shot.id,
    );
    const fresh = get<Shot>(db(projectId), 'SELECT * FROM shot WHERE id = ?', shot.id) as Shot;
    const taskParams = makeParams({
      shot: fresh,
      prompt,
      modelKey,
      mode: fresh.gen_mode,
      ratio,
      duration: fresh.duration_sec,
      seed: input.seed ?? null,
      styleId: project.style_preset ?? null,
      projectId,
      imageStage: true,
    });
    const { task, duplicate } = enqueueTask({
      projectId,
      type: 'image_gen',
      targetType: 'shot',
      targetId: shot.id,
      params: taskParams,
      clientRequestId: input.client_request_id,
    });
    return { task: toTaskView(projectId, project.name, task), duplicate };
  });

  postRoute('/api/chapters/:chapterId/quote', ({ params, body }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const input = (body ?? {}) as { shot_ids?: string[] };
    const database = db(projectId);
    const shots = (input.shot_ids?.length
      ? all<Shot>(database, `SELECT * FROM shot WHERE id IN (${input.shot_ids.map(() => '?').join(',')})`, ...input.shot_ids)
      : all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id));
    const project = getProjectRow(projectId);
    const modelKey = project?.default_video_model ?? DEMO_MODEL.video;
    return quoteForShots(shots.map((shot) => ({ shot, modelKey: shot.model_key ?? modelKey, duration: shot.duration_sec })));
  });

  postRoute('/api/chapters/:chapterId/generate', ({ params, body }) => {
    const { projectId, chapter } = findChapter(params.chapterId);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as BatchGenerateInput;
    if (!input.client_request_id) throw badRequest('缺少 client_request_id（幂等键）', 'client_request_id');
    const database = db(projectId);
    const allShots = all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    const selected = input.shot_ids?.length ? allShots.filter((s) => input.shot_ids!.includes(s.id)) : allShots;

    const skipped: { shot_id: string; reason: string }[] = [];
    const candidates: { shot: Shot; modelKey: string; duration: number }[] = [];
    for (const shot of selected) {
      if (activeTaskFor(database, 'shot', shot.id)) {
        skipped.push({ shot_id: shot.id, reason: '已有任务在进行' });
        continue;
      }
      if (input.retry_failed_only && shot.status !== 'failed') {
        skipped.push({ shot_id: shot.id, reason: '不是失败状态' });
        continue;
      }
      if (!input.retry_failed_only && input.skip_generated && (shot.status === 'generated' || shot.status === 'final')) {
        skipped.push({ shot_id: shot.id, reason: '已有生成结果' });
        continue;
      }
      const modelKey = shot.model_key ?? project.default_video_model ?? DEMO_MODEL.video;
      const refs = resolveShotRefs(projectId, shot);
      try {
        validateShotPayload(projectId, shot, shot.prompt, shot.gen_mode, refs.length);
      } catch (err) {
        skipped.push({ shot_id: shot.id, reason: (err as Error).message });
        continue;
      }
      candidates.push({ shot, modelKey, duration: shot.duration_sec });
    }

    const tasks = [];
    for (const candidate of candidates) {
      const modelKey = candidate.modelKey;
      const duration = modelDuration(modelKey, candidate.shot.duration_sec);
      const taskParams = makeParams({
        shot: candidate.shot,
        prompt: candidate.shot.prompt,
        modelKey,
        mode: candidate.shot.gen_mode,
        ratio: candidate.shot.aspect_ratio,
        duration,
        seed: null,
        styleId: project.style_preset ?? null,
        projectId,
      });
      const { task } = enqueueTask({
        projectId,
        type: 'video_gen',
        targetType: 'shot',
        targetId: candidate.shot.id,
        params: taskParams,
        clientRequestId: `${input.client_request_id}:${candidate.shot.id}`,
      });
      tasks.push(toTaskView(projectId, project.name, task));
    }
    return {
      quote: { ...quoteForShots(candidates), skipped: skipped.length, tasks },
      tasks,
      skipped,
    };
  });
}
