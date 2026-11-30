import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Asset, AssetDetail, AssetUsage, Tag } from '../../shared/types.ts';
import { ensureProjectDirs, projectDir, toPosix } from '../config.ts';
import { extractFrame, imageMeta, makeThumbnail, mediaReady, probeVideo } from '../media.ts';
import { all, db, get, listProjectIds, run, updateProjectJson } from '../db.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { publish } from '../events.ts';
import { ApiError, badRequest, fileSize, hashText, now, uid } from '../util.ts';

const ALLOWED_EXT: Record<string, { kind: Asset['kind']; mime: string }> = {
  '.png': { kind: 'image', mime: 'image/png' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.gif': { kind: 'image', mime: 'image/gif' },
  '.svg': { kind: 'image', mime: 'image/svg+xml' },
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.webm': { kind: 'video', mime: 'video/webm' },
  '.mov': { kind: 'video', mime: 'video/quicktime' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.m4a': { kind: 'audio', mime: 'audio/mp4' },
};

function findAsset(assetId: string): { projectId: string; asset: Asset } {
  for (const projectId of listProjectIds()) {
    try {
      const asset = get<Asset>(db(projectId), 'SELECT * FROM asset WHERE id = ?', assetId);
      if (asset) return { projectId, asset };
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '素材不存在');
}

function tagsOf(projectId: string, assetId: string): Tag[] {
  return all<Tag>(
    db(projectId),
    'SELECT t.* FROM tag t JOIN asset_tag at ON at.tag_id = t.id WHERE at.asset_id = ? ORDER BY t.name',
    assetId,
  );
}

function withTags(projectId: string, assets: Asset[]): Asset[] {
  return assets.map((asset) => ({ ...asset, tags: tagsOf(projectId, asset.id) }));
}

function usageOf(projectId: string, assetId: string): AssetUsage[] {
  return all<AssetUsage>(
    db(projectId),
    `SELECT r.shot_id, s.no AS shot_no, s.chapter_id, c.no AS chapter_no, c.title AS chapter_title, r.role
       FROM shot_asset_ref r
       JOIN shot s ON s.id = r.shot_id
       JOIN chapter c ON c.id = s.chapter_id
      WHERE r.asset_id = ?
      ORDER BY c.order_index, s.order_index`,
    assetId,
  );
}

function setTags(projectId: string, assetId: string, names: string[]): void {
  const database = db(projectId);
  database.exec('BEGIN');
  try {
    run(database, 'DELETE FROM asset_tag WHERE asset_id = ?', assetId);
    for (const raw of names) {
      const name = raw.trim().slice(0, 24);
      if (!name) continue;
      let tag = get<Tag>(database, 'SELECT * FROM tag WHERE project_id = ? AND name = ?', projectId, name);
      if (!tag) {
        const id = uid('tag_');
        run(database, 'INSERT INTO tag (id, project_id, name, color) VALUES (?, ?, ?, NULL)', id, projectId, name);
        tag = { id, project_id: projectId, name, color: null };
      }
      run(database, 'INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) VALUES (?, ?)', assetId, tag.id);
    }
    database.exec('COMMIT');
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  }
}

export function registerAssetRoutes(): void {
  getRoute('/api/projects/:id/tags', ({ params }) => {
    return all<Tag>(db(params.id), 'SELECT * FROM tag WHERE project_id = ? ORDER BY name', params.id);
  });

  getRoute('/api/projects/:id/assets', ({ params, url }) => {
    const kind = url.searchParams.get('kind');
    const q = url.searchParams.get('q')?.trim();
    const tag = url.searchParams.get('tag');
    const clauses = ["a.project_id = ?", "a.status = 'active'"];
    const values: unknown[] = [params.id];
    if (kind && kind !== 'all') {
      clauses.push('a.kind = ?');
      values.push(kind);
    }
    if (q) {
      clauses.push('(a.name LIKE ? OR a.prompt LIKE ?)');
      values.push(`%${q}%`, `%${q}%`);
    }
    if (tag) {
      clauses.push('EXISTS (SELECT 1 FROM asset_tag at JOIN tag t ON t.id = at.tag_id WHERE at.asset_id = a.id AND t.name = ?)');
      values.push(tag);
    }
    const rows = all<Asset>(
      db(params.id),
      `SELECT a.* FROM asset a WHERE ${clauses.join(' AND ')} ORDER BY a.created_at DESC LIMIT 400`,
      ...values,
    );
    return withTags(params.id, rows);
  });

  postRoute('/api/projects/:id/assets/upload', async ({ params, url, rawBody, req }) => {
    const database = db(params.id);
    const rawName = String(url.searchParams.get('name') ?? 'import.bin');
    const ext = path.extname(rawName).toLowerCase();
    const meta = ALLOWED_EXT[ext];
    if (!meta) throw badRequest(`不支持的文件类型：${ext || '无扩展名'}`, 'name');
    if (!rawBody || rawBody.length === 0) throw badRequest('文件为空', 'file');
    if (rawBody.length > 60 * 1024 * 1024) throw badRequest('文件超过 60MB 上限', 'file');
    const requestedKind = url.searchParams.get('kind') as Asset['kind'] | null;
    const kind = requestedKind && ['image', 'video', 'audio', 'frame', 'text'].includes(requestedKind) ? requestedKind : meta.kind;
    const timestamp = Date.now();
    const datePart = new Date(timestamp).toISOString().slice(0, 10);
    const safeName = path.basename(rawName).replace(/[^\w.\-\u4e00-\u9fa5]/g, '_').slice(-80);
    const digest = crypto.createHash('sha1').update(rawBody).digest('hex');
    const rel = `assets/imports/${datePart}/${digest.slice(0, 8)}-${safeName}`;
    const abs = path.join(projectDir(params.id), rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, rawBody);

    // 同名同 hash 去重
    const dup = get<Asset>(database, "SELECT * FROM asset WHERE project_id = ? AND content_hash = ? AND status = 'active'", params.id, digest);
    if (dup) return { ...dup, tags: tagsOf(params.id, dup.id), duplicate: true };

    const id = uid('ast_');
    const name = String(url.searchParams.get('display_name') ?? path.basename(rawName, ext));
    const prompt = url.searchParams.get('prompt') ?? null;
    const t = now();
    let width: number | null = null;
    let height: number | null = null;
    let durationMs: number | null = null;
    let thumbRel = rel;
    if (mediaReady()) {
      try {
        ensureProjectDirs(params.id);
        if (kind === 'image' || kind === 'frame') {
          const info = await imageMeta(abs);
          width = info.width;
          height = info.height;
          const thumbAbs = path.join(projectDir(params.id), 'thumbs', `${id}.jpg`);
          await makeThumbnail(abs, thumbAbs);
          thumbRel = toPosix(path.relative(projectDir(params.id), thumbAbs));
        } else if (kind === 'video') {
          const info = await probeVideo(abs);
          durationMs = info.duration ? Math.round(info.duration * 1000) : null;
          width = info.width;
          height = info.height;
          const thumbAbs = path.join(projectDir(params.id), 'thumbs', `${id}.jpg`);
          const ok = await extractFrame(abs, thumbAbs, Math.min(1, Math.max(0.1, info.duration * 0.2)), 720);
          if (ok) thumbRel = toPosix(path.relative(projectDir(params.id), thumbAbs));
        } else if (kind === 'audio') {
          const info = await probeVideo(abs);
          durationMs = info.duration ? Math.round(info.duration * 1000) : null;
        }
      } catch (mediaErr) {
        console.warn('[media] 素材元信息处理失败：', (mediaErr as Error).message.slice(0, 200));
      }
    }
    run(
      database,
      `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
        source, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'imported', ?, NULL, NULL, NULL, NULL, 'active', ?, ?)`,
      id,
      params.id,
      kind,
      name,
      rel,
      thumbRel,
      width,
      height,
      durationMs,
      rawBody.length,
      digest,
      prompt,
      t,
      t,
    );
    const tagParam = url.searchParams.get('tags');
    if (tagParam) setTags(params.id, id, tagParam.split(',').filter(Boolean));
    updateProjectJson(params.id);
    publish({ type: 'asset', project_id: params.id, asset_id: id });
    const asset = get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', id) as Asset;
    return { ...asset, tags: tagsOf(params.id, id), duplicate: false, mime: meta.mime, size: rawBody.length, req_size: req.headers['content-length'] };
  });

  getRoute('/api/assets/:assetId', ({ params }) => {
    const { projectId, asset } = findAsset(params.assetId);
    const detail: AssetDetail = {
      ...asset,
      tags: tagsOf(projectId, asset.id),
      usage: usageOf(projectId, asset.id),
      versions_count: Number(
        get<{ n: number }>(db(projectId), 'SELECT COUNT(*) AS n FROM node_version WHERE asset_id = ?', asset.id)?.n ?? 0,
      ),
    };
    return detail;
  });

  patchRoute('/api/assets/:assetId', ({ params, body }) => {
    const { projectId, asset } = findAsset(params.assetId);
    const input = (body ?? {}) as { name?: string; prompt?: string; tags?: string[] };
    const database = db(projectId);
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) throw badRequest('素材名不能为空', 'name');
      sets.push('name = ?');
      values.push(name);
    }
    if (input.prompt !== undefined) {
      sets.push('prompt = ?');
      values.push(String(input.prompt));
    }
    if (sets.length) {
      sets.push('updated_at = ?');
      values.push(now());
      run(database, `UPDATE asset SET ${sets.join(', ')} WHERE id = ?`, ...values, asset.id);
    }
    if (input.tags !== undefined) setTags(projectId, asset.id, input.tags);
    updateProjectJson(projectId);
    publish({ type: 'asset', project_id: projectId, asset_id: asset.id });
    return get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', asset.id);
  });

  delRoute('/api/assets/:assetId', ({ params, url }) => {
    const { projectId, asset } = findAsset(params.assetId);
    const usage = usageOf(projectId, asset.id);
    const force = url.searchParams.get('force') === '1';
    if (usage.length && !force) {
      throw new ApiError(409, 'ASSET_IN_USE', `该素材被 ${usage.length} 个分镜引用，删除会影响这些镜头`, 'asset_id', usage);
    }
    const database = db(projectId);
    run(database, "UPDATE asset SET status = 'deleted', updated_at = ? WHERE id = ?", now(), asset.id);
    publish({ type: 'asset', project_id: projectId, asset_id: asset.id });
    return { ok: true, usage };
  });
}
