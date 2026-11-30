import type { Asset, Shot, ShotRef } from '../shared/types.ts';
import type { DatabaseSync } from 'node:sqlite';
import { all, db } from './db.ts';

/** 提示词里的 @资产 用「显示名」表达，引用关系单独存 shot_asset_ref（引用是活的）。 */
export function extractMentionNames(prompt: string): string[] {
  const names: string[] = [];
  const re = /@([^\s@，。,.!?;:;：、）)】\]"“”'']{1,32})/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(prompt))) names.push(m[1]);
  return [...new Set(names)];
}

export function resolveShotRefs(projectId: string, shot: Shot): { asset: Asset; role: string }[] {
  const database = db(projectId);
  const refs = all<ShotRef>(database, 'SELECT * FROM shot_asset_ref WHERE shot_id = ?', shot.id);
  const byId = new Map<string, { asset: Asset; role: string }>();
  for (const ref of refs) {
    const asset = all<Asset>(database, 'SELECT * FROM asset WHERE id = ? AND status = ?', ref.asset_id, 'active')[0];
    if (asset) byId.set(`${asset.id}:${ref.role}`, { asset, role: ref.role });
  }
  return [...byId.values()];
}

/** 保存分镜时同步 @ 引用：显式选择的 ref_ids + 文本里提到的资产名 */
export function syncShotRefs(projectId: string, shot: Shot, explicitRefIds?: string[]): void {
  const database = db(projectId);
  const assets = all<Asset>(database, "SELECT * FROM asset WHERE project_id = ? AND status = 'active'", projectId);
  const byName = new Map(assets.map((a) => [a.name.trim(), a]));
  const byId = new Map(assets.map((a) => [a.id, a]));
  const mentions = extractMentionNames(shot.prompt);
  const chosen: { asset: Asset; role: string }[] = [];

  for (const id of explicitRefIds ?? []) {
    const asset = byId.get(id);
    if (asset) chosen.push({ asset, role: roleOf(asset) });
  }
  for (const name of mentions) {
    const asset = byName.get(name);
    if (asset) chosen.push({ asset, role: roleOf(asset) });
  }
  for (const [assetId, role] of [
    [shot.first_frame_asset_id, 'frame'] as const,
    [shot.last_frame_asset_id, 'frame'] as const,
  ]) {
    if (assetId) {
      const asset = byId.get(assetId);
      if (asset) chosen.push({ asset, role });
    }
  }

  database.exec('BEGIN');
  try {
    database.prepare('DELETE FROM shot_asset_ref WHERE shot_id = ?').run(shot.id);
    const seen = new Set<string>();
    for (const { asset, role } of chosen) {
      const key = `${asset.id}:${role}`;
      if (seen.has(key)) continue;
      seen.add(key);
      database
        .prepare('INSERT OR IGNORE INTO shot_asset_ref (shot_id, asset_id, role) VALUES (?, ?, ?)')
        .run(shot.id, asset.id, role);
    }
    database.exec('COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

export function roleOf(asset: Asset): string {
  const name = `${asset.name}`;
  if (/角色|人物|主角|女主|男主|character|portrait/i.test(name) || asset.kind === 'audio') return 'character';
  if (/场景|地点|scene|place/i.test(name)) return 'scene';
  if (/道具|prop/i.test(name)) return 'prop';
  if (asset.kind === 'frame') return 'frame';
  return 'prop';
}

export function mentionLabel(asset: Asset): string {
  return `@${asset.name}`;
}

export function dbHandle(projectId: string): DatabaseSync {
  return db(projectId);
}
