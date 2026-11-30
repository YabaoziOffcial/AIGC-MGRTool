import fs from 'node:fs';
import path from 'node:path';
import type {
  Chapter,
  ChapterListItem,
  CreateProjectInput,
  Project,
  Shot,
  UpdateProjectInput,
} from '../../shared/types.ts';
import { ASPECT_RATIOS, DEMO_MODEL, GEN_MODES, MODELS, STYLES } from '../../shared/constants.ts';
import { DATA_DIR, ensureDir, ensureProjectDirs, projectDir } from '../config.ts';
import {
  all,
  closeDb,
  db,
  markProjectDeleted,
  get,
  getProjectRow,
  listProjectIds,
  listProjects,
  projectSummary,
  readAppSettings,
  run,
  updateProjectJson,
  writeAppSettings,
} from '../db.ts';
import { analyzeScript, splitScript, type SplitMode } from '../insights.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { seedBlankContent, seedDemoContent } from '../seed.ts';
import { ApiError, badRequest, now, uid } from '../util.ts';
import { shotWithVersions, touchChapter } from './shared.ts';

function projectOrThrow(projectId: string): Project {
  const project = getProjectRow(projectId);
  if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
  return project;
}

function chapterOrThrow(chapterId: string): Chapter {
  const projectId = projectIdOfChapter(chapterId);
  const chapter = get<Chapter>(db(projectId), 'SELECT * FROM chapter WHERE id = ?', chapterId);
  if (!chapter) throw new ApiError(404, 'NOT_FOUND', '剧集不存在');
  return chapter;
}

let projectIdCache: { at: number; ids: string[] } = { at: 0, ids: [] };
function listProjectIdsCached(): string[] {
  if (Date.now() - projectIdCache.at < 2000) return projectIdCache.ids;
  const ids = listProjectIds();
  projectIdCache = { at: Date.now(), ids };
  return ids;
}

function projectIdOfChapter(chapterId: string): string {
  for (const id of listProjectIdsCached()) {
    try {
      const found = get<{ id: string }>(db(id), 'SELECT id FROM chapter WHERE id = ?', chapterId);
      if (found) return id;
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '剧集不存在');
}

export function registerProjectRoutes(): void {
  getRoute('/api/projects', () => listProjects());

  postRoute('/api/projects', ({ body }) => {
    const input = (body ?? {}) as CreateProjectInput;
    const name = String(input.name ?? '').trim();
    if (!name) throw badRequest('项目名不能为空', 'name');
    const ratio = ASPECT_RATIOS.some((r) => r.key === input.aspect_ratio) ? input.aspect_ratio! : '16:9';
    const style = STYLES.some((s) => s.id === input.style_preset) ? input.style_preset! : 'rain-neon';
    const id = uid('prj_');
    ensureProjectDirs(id);
    const t = now();
    run(
      db(id),
      `INSERT INTO project (id, name, description, cover_path, style_preset, genre, aspect_ratio,
        default_image_model, default_video_model, default_video_mode, default_duration_sec,
        root_path, last_view_json, last_opened_at, created_at, updated_at)
       VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, 'first_frame', 5, ?, NULL, ?, ?, ?)`,
      id,
      name,
      String(input.description ?? ''),
      style,
      String(input.genre ?? '都市'),
      ratio,
      DEMO_MODEL.image,
      DEMO_MODEL.video,
      projectDir(id),
      t,
      t,
      t,
    );
    if (input.template === 'demo') seedDemoContent(id);
    else seedBlankContent(id);
    updateProjectJson(id);
    writeAppSettings({ last_project_id: id });
    const project = getProjectRow(id);
    return project ? projectSummary(project) : null;
  });

  getRoute('/api/projects/:id', ({ params }) => {
    const project = projectOrThrow(params.id);
    return projectSummary(project);
  });

  patchRoute('/api/projects/:id', ({ params, body }) => {
    const project = projectOrThrow(params.id);
    const input = (body ?? {}) as UpdateProjectInput;
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) throw badRequest('项目名不能为空', 'name');
      put('name', name);
    }
    if (input.description !== undefined) put('description', String(input.description));
    if (input.genre !== undefined) put('genre', String(input.genre));
    if (input.style_preset !== undefined) {
      if (!STYLES.some((s) => s.id === input.style_preset)) throw badRequest('画风不存在', 'style_preset');
      put('style_preset', input.style_preset);
    }
    if (input.aspect_ratio !== undefined) {
      if (!ASPECT_RATIOS.some((r) => r.key === input.aspect_ratio)) throw badRequest('比例不存在', 'aspect_ratio');
      put('aspect_ratio', input.aspect_ratio);
    }
    if (input.default_image_model !== undefined) put('default_image_model', input.default_image_model);
    if (input.default_video_model !== undefined) {
      if (!MODELS.some((m) => m.key === input.default_video_model)) throw badRequest('视频模型不存在', 'default_video_model');
      put('default_video_model', input.default_video_model);
    }
    if (input.default_video_mode !== undefined) {
      if (!GEN_MODES.some((m) => m.key === input.default_video_mode)) throw badRequest('生成模式不存在', 'default_video_mode');
      put('default_video_mode', input.default_video_mode);
    }
    if (input.default_duration_sec !== undefined) {
      put('default_duration_sec', Math.max(1, Math.min(30, Math.round(Number(input.default_duration_sec) || 5))));
    }
    if (input.last_view_json !== undefined) put('last_view_json', String(input.last_view_json));
    if (input.last_opened_at !== undefined) put('last_opened_at', Number(input.last_opened_at));
    if (sets.length) {
      put('updated_at', now());
      run(db(project.id), `UPDATE project SET ${sets.join(', ')} WHERE id = ?`, ...values, project.id);
    }
    updateProjectJson(project.id);
    const updated = getProjectRow(project.id);
    return updated ? projectSummary(updated) : null;
  });

  postRoute('/api/projects/:id/open', ({ params, body }) => {
    const project = projectOrThrow(params.id);
    const t = now();
    run(db(project.id), 'UPDATE project SET last_opened_at = ? WHERE id = ?', t, project.id);
    const lastView = (body as { last_view_json?: string } | undefined)?.last_view_json;
    if (lastView) run(db(project.id), 'UPDATE project SET last_view_json = ? WHERE id = ?', lastView, project.id);
    writeAppSettings({ last_project_id: project.id });
    return { ok: true, project: projectSummary(getProjectRow(project.id) as Project) };
  });

  delRoute('/api/projects/:id', ({ params, url }) => {
    const project = projectOrThrow(params.id);
    const dir = projectDir(project.id);
    if (!fs.existsSync(dir)) throw new ApiError(404, 'NOT_FOUND', '项目文件夹不存在');
    const trashDir = ensureDir(path.join(DATA_DIR, 'trash'));
    const target = path.join(trashDir, `${project.id}-${Date.now()}`);
    // Windows 下 node:sqlite 关闭后句柄可能仍被占用，先打删除标记隐藏项目，
    // 文件夹在下次启动（尚未打开任何库）时移入 data/trash。
    closeDb(project.id);
    markProjectDeleted(project.id);
    const settings = readAppSettings();
    if (settings.last_project_id === project.id) writeAppSettings({ last_project_id: null });
    projectIdCache = { at: 0, ids: [] };
    return { ok: true, pending_cleanup: true, note: '项目已移除，文件夹将在下次启动时清理到 data/trash' };
  });

  /* ── 剧集 ── */
  getRoute('/api/projects/:id/chapters', ({ params }) => {
    const project = projectOrThrow(params.id);
    const database = db(project.id);
    return all<ChapterListItem>(
      database,
      `SELECT c.*,
        (SELECT COUNT(*) FROM shot s WHERE s.chapter_id = c.id) AS shot_count,
        (SELECT COUNT(*) FROM shot s WHERE s.chapter_id = c.id AND s.status IN ('generated','final')) AS generated_count,
        (SELECT COUNT(*) FROM shot s WHERE s.chapter_id = c.id AND s.status = 'failed') AS failed_count
       FROM chapter c WHERE c.project_id = ? ORDER BY c.order_index`,
      project.id,
    );
  });

  postRoute('/api/projects/:id/chapters', ({ params, body }) => {
    const project = projectOrThrow(params.id);
    const database = db(project.id);
    const max = get<{ no: number; order: number }>(database, 'SELECT COALESCE(MAX(no),0) AS no, COALESCE(MAX(order_index),-1) AS "order" FROM chapter');
    const no = Number(max?.no ?? 0) + 1;
    const order = Number(max?.order ?? -1) + 1;
    const title = String((body as { title?: string } | undefined)?.title ?? `第 ${no} 集`);
    const id = uid('chp_');
    const t = now();
    run(
      database,
      `INSERT INTO chapter (id, project_id, no, title, content_text, order_index, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', ?, 'draft', ?, ?)`,
      id,
      project.id,
      no,
      title,
      order,
      t,
      t,
    );
    updateProjectJson(project.id);
    return get<Chapter>(database, 'SELECT * FROM chapter WHERE id = ?', id);
  });

  getRoute('/api/chapters/:chapterId', ({ params }) => {
    const chapter = chapterOrThrow(params.chapterId);
    const projectId = projectIdOfChapter(chapter.id);
    const shots = all<Shot>(db(projectId), 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    return { chapter, shots: shots.map((s) => shotWithVersions(projectId, s)) };
  });

  patchRoute('/api/chapters/:chapterId', ({ params, body }) => {
    const chapter = chapterOrThrow(params.chapterId);
    const projectId = projectIdOfChapter(chapter.id);
    const input = (body ?? {}) as Partial<Pick<Chapter, 'title' | 'content_text' | 'status' | 'no' | 'order_index'>>;
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.title !== undefined) {
      sets.push('title = ?');
      values.push(input.title);
    }
    if (input.content_text !== undefined) {
      sets.push('content_text = ?');
      values.push(input.content_text);
    }
    if (input.status !== undefined) {
      if (!['draft', 'writing', 'done'].includes(input.status)) throw badRequest('剧集状态不合法', 'status');
      sets.push('status = ?');
      values.push(input.status);
    }
    if (input.no !== undefined) {
      sets.push('no = ?');
      values.push(Math.max(1, Math.round(Number(input.no))));
    }
    if (input.order_index !== undefined) {
      sets.push('order_index = ?');
      values.push(Math.max(0, Math.round(Number(input.order_index))));
    }
    if (!sets.length) return chapter;
    sets.push('updated_at = ?');
    values.push(now());
    run(db(projectId), `UPDATE chapter SET ${sets.join(', ')} WHERE id = ?`, ...values, chapter.id);
    updateProjectJson(projectId);
    return get<Chapter>(db(projectId), 'SELECT * FROM chapter WHERE id = ?', chapter.id);
  });

  delRoute('/api/chapters/:chapterId', ({ params }) => {
    const chapter = chapterOrThrow(params.chapterId);
    const projectId = projectIdOfChapter(chapter.id);
    const shots = all<Shot>(db(projectId), 'SELECT id FROM shot WHERE chapter_id = ?', chapter.id);
    run(db(projectId), 'DELETE FROM chapter WHERE id = ?', chapter.id);
    for (const shot of shots) {
      try {
        fs.rmSync(path.join(projectDir(projectId), 'renders/shots', shot.id), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    updateProjectJson(projectId);
    return { ok: true, at: now() };
  });

  getRoute('/api/projects/:id/insights', ({ params, url }) => {
    const project = projectOrThrow(params.id);
    let content = '';
    const chapterId = url.searchParams.get('chapter_id');
    if (chapterId) {
      const chapter = get<Chapter>(db(project.id), 'SELECT * FROM chapter WHERE id = ?', chapterId);
      content = chapter?.content_text ?? '';
    } else {
      const chapters = all<Chapter>(db(project.id), 'SELECT * FROM chapter ORDER BY order_index');
      content = chapters.map((c) => c.content_text).join('\n\n');
    }
    return analyzeScript(content);
  });

  postRoute('/api/projects/:id/insights/rewrite-hint', ({ params, body }) => {
    const project = projectOrThrow(params.id);
    const text = String((body as { text?: string } | undefined)?.text ?? '');
    const insight = analyzeScript(text);
    const style = STYLES.find((s) => s.id === project.style_preset);
    return {
      insight,
      suggestions: [
        insight.hook_score < 60 ? '在开头 3 秒内抛出一个反常动作或钩子台词' : '开场钩子可用，保持信息密度',
        insight.reversal_score < 50 ? '中段加一次「信息翻转」：让观众以为的真相被推翻' : '反转信号已具备',
        `保持统一画风：${style?.name ?? '雨夜霓虹'}（${style?.description ?? '冷调电影感'}）`,
      ],
    };
  });

  /* ── 剧本拆分 ── */
  postRoute('/api/chapters/:chapterId/split', ({ params, body }) => {
    const chapter = chapterOrThrow(params.chapterId);
    const projectId = projectIdOfChapter(chapter.id);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as { mode?: SplitMode; target_seconds?: number; replace_existing?: boolean };
    const mode: SplitMode = ['line', 'sentence', 'paragraph', 'duration'].includes(input.mode ?? '')
      ? (input.mode as SplitMode)
      : 'paragraph';
    const style = STYLES.find((s) => s.id === project.style_preset);
    const drafts = splitScript(chapter.content_text, mode, Math.max(2, Number(input.target_seconds) || 5), style?.prompt_suffix ?? '');
    if (!drafts.length) throw badRequest('剧集内容为空，无法拆分', 'content_text');

    const database = db(projectId);
    if (input.replace_existing) {
      const oldShots = all<{ id: string }>(database, 'SELECT id FROM shot WHERE chapter_id = ?', chapter.id);
      for (const old of oldShots) {
        try {
          fs.rmSync(path.join(projectDir(projectId), 'renders/shots', old.id), { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      run(database, 'DELETE FROM shot WHERE chapter_id = ?', chapter.id);
    }
    const max = get<{ no: number; order: number }>(
      database,
      'SELECT COALESCE(MAX(no),0) AS no, COALESCE(MAX(order_index),-1) AS "order" FROM shot WHERE chapter_id = ?',
      chapter.id,
    );
    let no = Number(max?.no ?? 0);
    let order = Number(max?.order ?? -1);
    const t = now();
    const created: string[] = [];
    for (const draft of drafts) {
      no += 1;
      order += 1;
      const id = uid('sht_');
      run(
        database,
        `INSERT INTO shot (id, chapter_id, no, scene_name, dialogue, prompt, negative_prompt, gen_mode, duration_sec, aspect_ratio, model_key,
          camera_json, first_frame_asset_id, last_frame_asset_id, selected_version_id, status, order_index, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 'draft', ?, ?, ?)`,
        id,
        chapter.id,
        no,
        draft.scene_name,
        draft.dialogue,
        draft.prompt,
        project.default_video_mode,
        draft.duration_sec,
        project.aspect_ratio,
        project.default_video_model,
        order,
        t,
        t,
      );
      created.push(id);
    }
    run(database, "UPDATE chapter SET status = 'writing', updated_at = ? WHERE id = ?", now(), chapter.id);
    touchChapter(projectId, chapter.id);
    const shots = all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    return {
      created: created.length,
      mode,
      shots: shots.map((s) => shotWithVersions(projectId, s)),
    };
  });
}

export { projectIdOfChapter };
