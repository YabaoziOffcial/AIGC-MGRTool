import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Asset,
  AssetDetail,
  AssetLineage,
  AssetLineageNode,
  AssetLineageRef,
  AssetLineageSource,
  AssetUsage,
  Character,
  CharacterSummary,
  NodeData,
  Tag,
} from '../../shared/types.ts';
import { ASPECT_RATIOS, DEMO_MODEL, MODELS } from '../../shared/constants.ts';
import { ensureProjectDirs, projectDir, toPosix } from '../config.ts';
import { extractFrame, imageMeta, makeThumbnail, mediaReady, probeVideo } from '../media.ts';
import { all, db, get, getProjectRow, listProjectIds, run, updateProjectJson } from '../db.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { publish } from '../events.ts';
import { ApiError, badRequest, fileSize, hashText, now, safeJson, uid } from '../util.ts';
import { enqueueTask } from '../tasks.ts';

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

const ASSET_CATEGORIES = ['character', 'scene', 'prop', 'style', 'voice', 'other'] as const;

function findCharacter(characterId: string): { projectId: string; character: Character } {
  for (const projectId of listProjectIds()) {
    try {
      const row = get<Character>(db(projectId), 'SELECT * FROM character WHERE id = ?', characterId);
      if (row) return { projectId, character: row };
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '角色不存在');
}

function charactersOf(projectId: string): CharacterSummary[] {
  const database = db(projectId);
  return all<Character>(database, 'SELECT * FROM character WHERE project_id = ? ORDER BY created_at', projectId).map((character) => {
    const count = Number(
      get<{ n: number }>(
        database,
        "SELECT COUNT(*) AS n FROM asset WHERE project_id = ? AND character_id = ? AND status = 'active'",
        projectId,
        character.id,
      )?.n ?? 0,
    );
    const canonical = character.canonical_asset_id
      ? (get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND status = 'active'", character.canonical_asset_id) ?? null)
      : null;
    const voice = character.voice_asset_id
      ? (get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND status = 'active'", character.voice_asset_id) ?? null)
      : null;
    return { ...character, asset_count: count, canonical_asset: canonical, voice_asset: voice };
  });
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

function findVoiceAsset(projectId: string, assetId: string | null | undefined): Asset | null {
  if (!assetId) return null;
  return get<Asset>(
    db(projectId),
    "SELECT * FROM asset WHERE id = ? AND project_id = ? AND category = 'voice' AND status = 'active'",
    assetId,
    projectId,
  ) ?? null;
}

function toLineageRef(asset: Asset): AssetLineageRef {
  return {
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    category: asset.category ?? null,
    thumb_path: asset.thumb_path ?? null,
    file_path: asset.file_path,
  };
}

/** 资产血缘：上游来源（画布节点产物）、父/子衍生链、引用它的画布节点 */
function lineageOf(projectId: string, asset: Asset): AssetLineage {
  const database = db(projectId);
  const source = get<AssetLineageSource>(
    database,
    `SELECT c.id AS canvas_id, c.name AS canvas_name, n.id AS node_id, n.type AS node_type,
            n.title AS node_title, v.id AS version_id, v.created_at AS created_at
       FROM node_version v
       JOIN node   n ON n.id = v.node_id
       JOIN canvas c ON c.id = n.canvas_id
      WHERE v.asset_id = ?
      ORDER BY v.created_at
      LIMIT 1`,
    asset.id,
  ) ?? null;

  const parents: AssetLineageRef[] = [];
  const seen = new Set<string>([asset.id]);
  let cursor = asset.parent_asset_id ?? null;
  while (cursor && parents.length < 8 && !seen.has(cursor)) {
    seen.add(cursor);
    const row = get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND status = 'active'", cursor);
    if (!row) break;
    parents.push(toLineageRef(row));
    cursor = row.parent_asset_id ?? null;
  }

  const children = all<Asset>(
    database,
    "SELECT * FROM asset WHERE parent_asset_id = ? AND status = 'active' ORDER BY created_at",
    asset.id,
  ).map(toLineageRef);

  // data_json 里存了 asset_id 的节点就是画布上的引用方；先 LIKE 粗筛再按 JSON 精确过滤
  const candidates = all<AssetLineageNode & { data_json: string }>(
    database,
    `SELECT c.id AS canvas_id, c.name AS canvas_name, n.id AS node_id, n.type AS node_type,
            n.title AS node_title, n.data_json AS data_json
       FROM node n
       JOIN canvas c ON c.id = n.canvas_id
      WHERE c.project_id = ? AND n.data_json LIKE ?`,
    projectId,
    `%${asset.id}%`,
  );
  const canvasNodes: AssetLineageNode[] = candidates
    .filter((row) => {
      const data = safeJson<NodeData>(row.data_json, {});
      return data.asset_id === asset.id || data.source_asset_id === asset.id;
    })
    .map(({ canvas_id, canvas_name, node_id, node_type, node_title }) => ({ canvas_id, canvas_name, node_id, node_type, node_title }));

  return { source, parents, children, canvas_nodes: canvasNodes };
}

/** 把资产列表的通用筛选（类型 / 关键词 / 标签 / 分类 / 角色）解析成 SQL 片段 */
function assetFilterClauses(url: URL): { clauses: string[]; values: unknown[] } {
  const kind = url.searchParams.get('kind');
  const q = url.searchParams.get('q')?.trim();
  const tag = url.searchParams.get('tag');
  const category = url.searchParams.get('category');
  const characterId = url.searchParams.get('character_id');
  const clauses: string[] = ["a.status = 'active'"];
  const values: unknown[] = [];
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
  if (category && category !== 'all') {
    clauses.push('a.category = ?');
    values.push(category);
  }
  if (characterId) {
    clauses.push('a.character_id = ?');
    values.push(characterId);
  }
  return { clauses, values };
}

export function registerAssetRoutes(): void {
  getRoute('/api/projects/:id/tags', ({ params }) => {
    return all<Tag>(db(params.id), 'SELECT * FROM tag WHERE project_id = ? ORDER BY name', params.id);
  });

  getRoute('/api/projects/:id/assets', ({ params, url }) => {
    const base = assetFilterClauses(url);
    const clauses = ['a.project_id = ?', ...base.clauses];
    const values = [params.id, ...base.values];
    const rows = all<Asset>(
      db(params.id),
      `SELECT a.*,
              (SELECT COUNT(DISTINCT r.shot_id) FROM shot_asset_ref r WHERE r.asset_id = a.id) AS usage_count
         FROM asset a WHERE ${clauses.join(' AND ')} ORDER BY a.created_at DESC LIMIT 400`,
      ...values,
    );
    return withTags(params.id, rows);
  });

  /** 跨项目资产库：把每个项目的资产按项目分组返回（项目 = 独立数据库，需要逐个查） */
  getRoute('/api/asset-library', ({ url }) => {
    const base = assetFilterClauses(url);
    const groups: {
      project_id: string;
      project_name: string;
      assets: Asset[];
      updated_at: number;
      counts: { total: number; by_kind: Record<string, number> };
    }[] = [];
    let total = 0;
    for (const projectId of listProjectIds()) {
      try {
        const project = getProjectRow(projectId);
        if (!project) continue;
        const clauses = ['a.project_id = ?', ...base.clauses];
        const values = [projectId, ...base.values];
        const rows = all<Asset>(
          db(projectId),
          `SELECT a.*,
                  (SELECT COUNT(DISTINCT r.shot_id) FROM shot_asset_ref r WHERE r.asset_id = a.id) AS usage_count
             FROM asset a WHERE ${clauses.join(' AND ')} ORDER BY a.created_at DESC LIMIT 200`,
          ...values,
        );
        if (!rows.length) continue;
        const byKind: Record<string, number> = {};
        for (const row of rows) byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
        groups.push({
          project_id: projectId,
          project_name: project.name,
          assets: withTags(projectId, rows),
          updated_at: Math.max(project.updated_at ?? 0, ...rows.map((row) => row.updated_at ?? 0)),
          counts: { total: rows.length, by_kind: byKind },
        });
        total += rows.length;
      } catch {
        /* 项目库读不到就跳过，不影响其他项目 */
      }
    }
    groups.sort((a, b) => b.updated_at - a.updated_at);
    return { groups, total };
  });

  /* ── 音色资产（TTS） ── */
  getRoute('/api/projects/:id/voices', ({ params }) => {
    const rows = all<Asset>(
      db(params.id),
      "SELECT * FROM asset WHERE project_id = ? AND category = 'voice' AND status = 'active' ORDER BY updated_at DESC",
      params.id,
    );
    return withTags(params.id, rows);
  });

  postRoute('/api/projects/:id/voices', ({ params, body }) => {
    const input = (body ?? {}) as {
      name?: string;
      provider?: string;
      voice_id?: string;
      language?: string;
      gender?: string;
      description?: string;
      sample_asset_id?: string;
    };
    const name = String(input.name ?? '').trim();
    const voiceId = String(input.voice_id ?? '').trim();
    if (!name) throw badRequest('音色名不能为空', 'name');
    if (!voiceId) throw badRequest('缺少 TTS 音色 ID（provider voice_id）', 'voice_id');
    const database = db(params.id);
    const sample = input.sample_asset_id
      ? get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND project_id = ? AND kind = 'audio' AND status = 'active'", input.sample_asset_id, params.id)
      : null;
    const id = uid('ast_');
    const t = now();
    const paramsJson = {
      provider: String(input.provider ?? 'custom').slice(0, 30),
      voice_id: voiceId.slice(0, 120),
      language: String(input.language ?? 'zh-CN').slice(0, 20),
      gender: String(input.gender ?? '未指定').slice(0, 20),
      description: String(input.description ?? '').slice(0, 500),
      sample_asset_id: sample?.id ?? null,
    };
    run(
      database,
      `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
        source, category, role, character_id, is_canonical, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, 'audio', ?, ?, NULL, NULL, NULL, ?, ?, NULL, 'generated', 'voice', 'tts', NULL, 0, ?, NULL, ?, ?, NULL, 'active', ?, ?)`,
      id,
      params.id,
      name.slice(0, 60),
      sample?.file_path ?? '',
      sample?.duration_ms ?? null,
      sample?.file_size ?? null,
      String(input.description ?? '').slice(0, 500),
      paramsJson.provider,
      JSON.stringify(paramsJson),
      t,
      t,
    );
    updateProjectJson(params.id);
    publish({ type: 'asset', project_id: params.id, asset_id: id });
    return withTags(params.id, [get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', id) as Asset])[0];
  });

  /* ── 角色（定妆照 / 标准参考） ── */
  getRoute('/api/projects/:id/characters', ({ params }) => charactersOf(params.id));

  postRoute('/api/projects/:id/characters', ({ params, body }) => {
    const input = (body ?? {}) as { name?: string; description?: string; style_prompt?: string; voice_asset_id?: string | null };
    const name = String(input.name ?? '').trim();
    if (!name) throw badRequest('角色名不能为空', 'name');
    const voice = findVoiceAsset(params.id, input.voice_asset_id ?? null);
    const database = db(params.id);
    const id = uid('chr_');
    const t = now();
    run(
      database,
      'INSERT INTO character (id, project_id, name, description, style_prompt, canonical_asset_id, voice_asset_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)',
      id,
      params.id,
      name.slice(0, 40),
      String(input.description ?? '').slice(0, 500),
      input.style_prompt ? String(input.style_prompt).slice(0, 500) : null,
      voice?.id ?? null,
      t,
      t,
    );
    updateProjectJson(params.id);
    publish({ type: 'project', project_id: params.id });
    return charactersOf(params.id).find((item) => item.id === id);
  });

  patchRoute('/api/characters/:characterId', ({ params, body }) => {
    const { projectId, character } = findCharacter(params.characterId);
    const input = (body ?? {}) as { name?: string; description?: string; style_prompt?: string; voice_asset_id?: string | null };
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) throw badRequest('角色名不能为空', 'name');
      sets.push('name = ?');
      values.push(name.slice(0, 40));
    }
    if (input.description !== undefined) {
      sets.push('description = ?');
      values.push(String(input.description).slice(0, 500));
    }
    if (input.style_prompt !== undefined) {
      sets.push('style_prompt = ?');
      values.push(input.style_prompt ? String(input.style_prompt).slice(0, 500) : null);
    }
    if (input.voice_asset_id !== undefined) {
      const voice = findVoiceAsset(projectId, input.voice_asset_id);
      if (input.voice_asset_id && !voice) throw badRequest('音色资产不存在', 'voice_asset_id');
      sets.push('voice_asset_id = ?');
      values.push(voice?.id ?? null);
    }
    if (sets.length) {
      sets.push('updated_at = ?');
      values.push(now());
      run(db(projectId), `UPDATE character SET ${sets.join(', ')} WHERE id = ?`, ...values, character.id);
    }
    updateProjectJson(projectId);
    return charactersOf(projectId).find((item) => item.id === character.id);
  });

  delRoute('/api/characters/:characterId', ({ params }) => {
    const { projectId, character } = findCharacter(params.characterId);
    const database = db(projectId);
    run(database, 'UPDATE asset SET character_id = NULL, is_canonical = 0 WHERE character_id = ?', character.id);
    run(database, 'DELETE FROM character WHERE id = ?', character.id);
    updateProjectJson(projectId);
    publish({ type: 'asset', project_id: projectId, asset_id: '' });
    return { ok: true };
  });

  postRoute('/api/characters/:characterId/canonical', ({ params, body }) => {
    const { projectId, character } = findCharacter(params.characterId);
    const input = (body ?? {}) as { asset_id?: string };
    if (!input.asset_id) throw badRequest('缺少 asset_id', 'asset_id');
    const database = db(projectId);
    const asset = get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND project_id = ? AND status = 'active'", input.asset_id, projectId);
    if (!asset) throw new ApiError(404, 'NOT_FOUND', '素材不存在');
    if (asset.kind !== 'image') throw badRequest('只有图片可以作为定妆照 / 标准参考', 'asset_id');
    run(database, 'UPDATE asset SET is_canonical = 0 WHERE character_id = ?', character.id);
    run(database, "UPDATE asset SET is_canonical = 1, character_id = ?, updated_at = ? WHERE id = ?", character.id, now(), asset.id);
    run(database, 'UPDATE character SET canonical_asset_id = ?, updated_at = ? WHERE id = ?', asset.id, now(), character.id);
    publish({ type: 'asset', project_id: projectId, asset_id: asset.id });
    return charactersOf(projectId).find((item) => item.id === character.id);
  });

  postRoute('/api/projects/:id/assets/generate', ({ params, body }) => {
    const project = getProjectRow(params.id);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as {
      name?: string;
      prompt?: string;
      negative_prompt?: string;
      category?: string;
      role?: string;
      ratio?: string;
      count?: number;
      model_key?: string;
      style_id?: string;
      character_id?: string;
      use_reference?: boolean;
      reference_asset_ids?: string[];
      client_request_id?: string;
      tags?: string[];
    };
    const prompt = String(input.prompt ?? '').trim();
    if (!prompt) throw badRequest('提示词不能为空', 'prompt');
    const count = Math.max(1, Math.min(4, Number(input.count ?? 1)));
    const ratio = ASPECT_RATIOS.some((item) => item.key === input.ratio) ? input.ratio! : '16:9';
    const category = ASSET_CATEGORIES.includes(input.category as never) ? input.category! : 'other';
    const modelKey = String(input.model_key ?? project.default_image_model ?? DEMO_MODEL.image);
    const model = MODELS.find((item) => item.key === modelKey);
    if (!model || model.kind !== 'image') throw badRequest('资产生成只支持图片模型', 'model_key');
    let character: Character | null = null;
    if (input.character_id) {
      try {
        character = findCharacter(input.character_id).character;
        if (character.project_id !== params.id) character = null;
      } catch {
        character = null;
      }
    }
    const name = String(input.name ?? '').trim() || (category === 'character' ? '角色定妆照' : category === 'scene' ? '场景设定' : category === 'prop' ? '道具设定' : 'AI 生成素材');
    const referenceIds = new Set<string>();
    if (character?.canonical_asset_id && input.use_reference !== false) referenceIds.add(character.canonical_asset_id);
    for (const id of input.reference_asset_ids ?? []) if (typeof id === 'string') referenceIds.add(id);
    const tasks: { task_id: string; asset_id: string }[] = [];
    for (let index = 0; index < count; index++) {
      const assetId = uid('ast_');
      const seed = Math.floor(Math.random() * 900000) + 1000;
      const paramsJson = {
        asset_name: count > 1 ? `${name} #${index + 1}` : name,
        prompt,
        negative_prompt: input.negative_prompt ?? '',
        category,
        role: input.role ?? null,
        ratio,
        seed,
        model_key: modelKey,
        style_id: input.style_id ?? null,
        character_id: character?.id ?? null,
        character_name: character?.name ?? null,
        tags: Array.isArray(input.tags) ? input.tags.slice(0, 8) : [],
        use_reference: input.use_reference !== false,
        reference_asset_ids: [...referenceIds],
        variant_index: index,
      };
      const { task } = enqueueTask({
        projectId: params.id,
        type: 'image_gen',
        targetType: 'asset',
        targetId: assetId,
        params: paramsJson,
        clientRequestId: input.client_request_id ? `${input.client_request_id}:${index}` : null,
      });
      tasks.push({ task_id: task.id, asset_id: assetId });
    }
    return { tasks, count, name, model_key: modelKey };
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
      lineage: lineageOf(projectId, asset),
    };
    return detail;
  });

  getRoute('/api/assets/:assetId/lineage', ({ params }) => {
    const { projectId, asset } = findAsset(params.assetId);
    return lineageOf(projectId, asset);
  });

  patchRoute('/api/assets/:assetId', ({ params, body }) => {
    const { projectId, asset } = findAsset(params.assetId);
    const input = (body ?? {}) as {
      name?: string;
      prompt?: string;
      tags?: string[];
      category?: string | null;
      role?: string | null;
      character_id?: string | null;
      is_canonical?: boolean;
    };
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
    if (input.category !== undefined) {
      if (input.category !== null && !ASSET_CATEGORIES.includes(input.category as never)) throw badRequest('未知资产分类', 'category');
      sets.push('category = ?');
      values.push(input.category);
    }
    if (input.role !== undefined) {
      sets.push('role = ?');
      values.push(input.role ? String(input.role).slice(0, 40) : null);
    }
    if (input.character_id !== undefined) {
      if (input.character_id) {
        findCharacter(input.character_id);
      }
      sets.push('character_id = ?');
      values.push(input.character_id || null);
      if (!input.character_id) {
        sets.push('is_canonical = 0');
      }
    }
    if (input.is_canonical === true) {
      const characterId = input.character_id || asset.character_id;
      if (!characterId) throw badRequest('先绑定角色，再设为标准参考', 'character_id');
      if (asset.kind !== 'image') throw badRequest('只有图片可以设为标准参考', 'is_canonical');
      run(database, 'UPDATE asset SET is_canonical = 0 WHERE character_id = ?', characterId);
      run(database, 'UPDATE character SET canonical_asset_id = ?, updated_at = ? WHERE id = ?', asset.id, now(), characterId);
      sets.push('is_canonical = 1');
      if (!sets.includes('character_id = ?')) {
        sets.push('character_id = ?');
        values.push(characterId);
      }
    } else if (input.is_canonical === false) {
      sets.push('is_canonical = 0');
      if (asset.character_id) {
        run(database, 'UPDATE character SET canonical_asset_id = NULL, updated_at = ? WHERE id = ? AND canonical_asset_id = ?', now(), asset.character_id, asset.id);
      }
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
    run(database, 'UPDATE character SET voice_asset_id = NULL, updated_at = ? WHERE voice_asset_id = ?', now(), asset.id);
    publish({ type: 'asset', project_id: projectId, asset_id: asset.id });
    return { ok: true, usage };
  });
}
