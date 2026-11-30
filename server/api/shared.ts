import type {
  Asset,
  Chapter,
  GenerateQuote,
  Shot,
  ShotVersion,
  ShotWithVersions,
  Task,
  TaskView,
} from '../../shared/types.ts';
import { all, db, get, listProjectIds } from '../db.ts';
import { resolveShotRefs } from '../refs.ts';
import { modelOf, toTaskView } from '../tasks.ts';
import { now } from '../util.ts';

export function activeTaskFor(database: ReturnType<typeof db>, targetType: string, targetId: string): Task | null {
  return (
    get<Task>(
      database,
      "SELECT * FROM task WHERE target_type = ? AND target_id = ? AND status IN ('queued','running') ORDER BY created_at DESC LIMIT 1",
      targetType,
      targetId,
    ) ?? null
  );
}

export function shotWithVersions(projectId: string, shot: Shot): ShotWithVersions {
  const database = db(projectId);
  const versions = all<ShotVersion>(database, 'SELECT * FROM shot_version WHERE shot_id = ? ORDER BY created_at DESC', shot.id);
  const refs = resolveShotRefs(projectId, shot).map((r) => ({ ...r.asset, role: r.role }));
  const firstFrame = shot.first_frame_asset_id
    ? (get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', shot.first_frame_asset_id) ?? null)
    : null;
  const lastFrame = shot.last_frame_asset_id
    ? (get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', shot.last_frame_asset_id) ?? null)
    : null;
  return {
    ...shot,
    versions,
    refs,
    first_frame: firstFrame,
    last_frame: lastFrame,
    active_task: activeTaskFor(database, 'shot', shot.id),
  };
}

export function getShotOrThrow(projectId: string, shotId: string): Shot {
  const shot = get<Shot>(db(projectId), 'SELECT * FROM shot WHERE id = ?', shotId);
  if (!shot) {
    const err = new Error('分镜不存在');
    (err as Error & { status?: number }).status = 404;
    throw err;
  }
  return shot;
}

export function quoteForShots(
  shots: { shot: Shot; modelKey: string; duration: number }[],
): GenerateQuote {
  let totalSeconds = 0;
  let cost = 0;
  let eta = 0;
  let gpu = 0;
  for (const { modelKey, duration } of shots) {
    const model = modelOf(modelKey);
    totalSeconds += duration;
    cost += model.price_per_sec ? model.price_per_sec * duration : 0;
    eta += model.eta_sec + duration * 0.6;
    gpu += model.price_per_sec ? 0 : Math.max(2, duration * 0.9);
  }
  return {
    count: shots.length,
    total_seconds: totalSeconds,
    eta_sec: Math.round(eta),
    cost: Number(cost.toFixed(2)),
    gpu_sec: Math.round(gpu),
    skipped: 0,
  };
}

export function taskViewFor(projectId: string, task: Task, projectName: string): TaskView {
  return toTaskView(projectId, projectName, task);
}

export function projectNameOf(projectId: string): string {
  return get<{ name: string }>(db(projectId), 'SELECT name FROM project LIMIT 1')?.name ?? '未命名项目';
}

export function touchChapter(projectId: string, chapterId: string): void {
  const database = db(projectId);
  database.prepare('UPDATE chapter SET updated_at = ? WHERE id = ?').run(now(), chapterId);
}

export function findShot(shotId: string): { projectId: string; shot: Shot; chapter: Chapter } {
  for (const projectId of listProjectIds()) {
    try {
      const shot = get<Shot>(db(projectId), 'SELECT * FROM shot WHERE id = ?', shotId);
      if (!shot) continue;
      const chapter = get<Chapter>(db(projectId), 'SELECT * FROM chapter WHERE id = ?', shot.chapter_id);
      if (chapter) return { projectId, shot, chapter };
    } catch {
      /* 项目损坏时跳过 */
    }
  }
  const err = new Error('分镜不存在');
  (err as Error & { status?: number }).status = 404;
  throw err;
}

export function findChapter(chapterId: string): { projectId: string; chapter: Chapter } {
  for (const projectId of listProjectIds()) {
    try {
      const chapter = get<Chapter>(db(projectId), 'SELECT * FROM chapter WHERE id = ?', chapterId);
      if (chapter) return { projectId, chapter };
    } catch {
      /* skip */
    }
  }
  const err = new Error('剧集不存在');
  (err as Error & { status?: number }).status = 404;
  throw err;
}
