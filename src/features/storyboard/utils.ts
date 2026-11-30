import type { GenMode, ModelSpec, Shot, ShotWithVersions } from '../../../shared/types.ts';
import { GEN_MODES, MODELS } from '../../../shared/constants.ts';

export function videoModels(): ModelSpec[] {
  return MODELS.filter((m) => m.kind === 'video');
}

export function imageModels(): ModelSpec[] {
  return MODELS.filter((m) => m.kind === 'image');
}

export function modelOf(key: string | null | undefined): ModelSpec {
  return MODELS.find((m) => m.key === key) ?? MODELS[0];
}

export function durationRange(modelKey: string | null | undefined): [number, number] {
  const model = modelOf(modelKey);
  return model.duration ?? [3, 30];
}

export interface Quote {
  count: number;
  seconds: number;
  eta: number;
  cost: number;
  gpu: number;
}

export function quoteFor(shots: Pick<Shot, 'duration_sec' | 'model_key'>[], fallbackModel?: string | null): Quote {
  let seconds = 0;
  let eta = 0;
  let cost = 0;
  let gpu = 0;
  for (const shot of shots) {
    const model = modelOf(shot.model_key ?? fallbackModel);
    const duration = shot.duration_sec || 5;
    seconds += duration;
    eta += model.eta_sec + duration * 0.6;
    cost += model.price_per_sec ? model.price_per_sec * duration : 0;
    gpu += model.price_per_sec ? 0 : Math.max(2, duration * 0.9);
  }
  return { count: shots.length, seconds, eta: Math.round(eta), cost: Number(cost.toFixed(2)), gpu: Math.round(gpu) };
}

export function modeAvailability(shot: ShotWithVersions): { key: GenMode; available: boolean; reason?: string }[] {
  return GEN_MODES.map((mode) => {
    if (mode.key === 't2v') return { key: mode.key, available: true };
    if (mode.key === 'first_frame') {
      return { key: mode.key, available: Boolean(shot.first_frame_asset_id), reason: shot.first_frame_asset_id ? undefined : '需要先放入首帧' };
    }
    if (mode.key === 'first_last') {
      const ok = Boolean(shot.first_frame_asset_id && shot.last_frame_asset_id);
      return { key: mode.key, available: ok, reason: ok ? undefined : '需要首帧与尾帧都就位' };
    }
    return { key: mode.key, available: shot.refs.length > 0, reason: shot.refs.length ? undefined : '提示词里先用 @ 引用至少一个资产' };
  });
}

export function insertMention(text: string, cursor: number, name: string): { text: string; cursor: number } {
  const before = text.slice(0, cursor);
  const after = text.slice(cursor);
  const needsSpace = before.length > 0 && !/[\s，。,.；;：:]$/.test(before);
  const insert = `${needsSpace ? ' ' : ''}@${name} `;
  return { text: `${before}${insert}${after}`, cursor: cursor + insert.length };
}

export function mentionQuery(text: string, cursor: number): string | null {
  const before = text.slice(0, cursor);
  const match = /@([^\s@，。,.!?;:;：、）)】\]"“”'']*)$/.exec(before);
  return match ? match[1] : null;
}

export type StatusFilter = 'all' | 'draft' | 'active' | 'generated' | 'failed';

export const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'draft', label: '未生成' },
  { key: 'active', label: '进行中' },
  { key: 'generated', label: '已生成' },
  { key: 'failed', label: '失败' },
];

export function matchesFilter(shot: ShotWithVersions, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'draft') return shot.status === 'draft' || shot.status === 'queued';
  if (filter === 'active') return shot.status === 'queued' || shot.status === 'generating' || Boolean(shot.active_task);
  if (filter === 'generated') return shot.status === 'generated' || shot.status === 'final';
  return shot.status === 'failed';
}

export function needsGeneration(shot: ShotWithVersions): boolean {
  return shot.status === 'draft' || shot.status === 'failed';
}

export function shotThumb(shot: ShotWithVersions): string | null {
  const version = shot.versions.find((v) => v.id === shot.selected_version_id) ?? shot.versions[0];
  return version?.poster_path ?? version?.thumb_path ?? null;
}

export function modeLabel(mode: string): string {
  return GEN_MODES.find((m) => m.key === mode)?.short ?? mode;
}
