import fs from 'node:fs';
import path from 'node:path';
import type {
  Asset,
  Canvas,
  CanvasEdge,
  CanvasGraph,
  CanvasNode,
  NodeData,
  NodeGroup,
  NodeType,
  NodeVersion,
  Task,
} from '../../shared/types.ts';
import { ASPECT_RATIOS, DEMO_MODEL, EDGE_PORTS, MODELS, NODE_TYPES } from '../../shared/constants.ts';
import { projectDir, toPosix } from '../config.ts';
import { cropGrid } from '../media.ts';
import { all, db, get, getProjectRow, listProjectIds, run, updateProjectJson } from '../db.ts';
import { delRoute, getRoute, patchRoute, postRoute } from '../http.ts';
import { publish } from '../events.ts';
import { enqueueTask, modelOf, toTaskView } from '../tasks.ts';
import { ApiError, badRequest, now, safeJson, uid } from '../util.ts';
import { activeTaskFor } from './shared.ts';

function findCanvas(canvasId: string): { projectId: string; canvas: Canvas } {
  for (const projectId of listProjectIds()) {
    try {
      const canvas = get<Canvas>(db(projectId), 'SELECT * FROM canvas WHERE id = ?', canvasId);
      if (canvas) return { projectId, canvas };
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '画布不存在');
}

function findNode(nodeId: string): { projectId: string; canvas: Canvas; node: CanvasNode } {
  for (const projectId of listProjectIds()) {
    try {
      const node = get<CanvasNode>(db(projectId), 'SELECT * FROM node WHERE id = ?', nodeId);
      if (!node) continue;
      const canvas = get<Canvas>(db(projectId), 'SELECT * FROM canvas WHERE id = ?', node.canvas_id);
      if (canvas) return { projectId, canvas, node };
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '节点不存在');
}

function findGroup(groupId: string): { projectId: string; group: NodeGroup; canvas: Canvas } {
  for (const projectId of listProjectIds()) {
    try {
      const group = get<NodeGroup>(db(projectId), 'SELECT * FROM node_group WHERE id = ?', groupId);
      if (!group) continue;
      const canvas = get<Canvas>(db(projectId), 'SELECT * FROM canvas WHERE id = ?', group.canvas_id);
      if (canvas) return { projectId, group, canvas };
    } catch {
      /* skip */
    }
  }
  throw new ApiError(404, 'NOT_FOUND', '分组不存在');
}

function nodeView(projectId: string, node: CanvasNode): CanvasNode {
  const database = db(projectId);
  const versions = all<NodeVersion>(
    database,
    'SELECT * FROM node_version WHERE node_id = ? ORDER BY created_at DESC',
    node.id,
  );
  const selected = versions.find((v) => v.selected === 1) ?? versions[0] ?? null;
  // 多图组：取出与当前版本同一批次的所有图，按生成顺序排列
  const batchVersions = selected?.batch_id
    ? versions.filter((v) => v.batch_id === selected.batch_id).sort((a, b) => a.created_at - b.created_at)
    : selected
      ? [selected]
      : [];
  const data = safeJson<NodeData>(node.data_json, {});
  const asset = data.asset_id
    ? (get<Asset>(database, "SELECT * FROM asset WHERE id = ? AND status = 'active'", data.asset_id) ?? null)
    : null;
  return {
    ...node,
    versions,
    selected_version: selected,
    batch_versions: batchVersions,
    active_task: activeTaskFor(database, 'node', node.id),
    asset: asset ?? null,
  };
}

function buildGraph(projectId: string, canvas: Canvas): CanvasGraph {
  const database = db(projectId);
  const nodes = all<CanvasNode>(database, 'SELECT * FROM node WHERE canvas_id = ? ORDER BY z, created_at', canvas.id).map((n) =>
    nodeView(projectId, n),
  );
  const edges = all<CanvasEdge>(database, 'SELECT * FROM edge WHERE canvas_id = ?', canvas.id);
  const groups = all<NodeGroup>(database, 'SELECT * FROM node_group WHERE canvas_id = ?', canvas.id);
  return { canvas, nodes, edges, groups };
}

function wouldCycle(projectId: string, canvasId: string, srcId: string, dstId: string): boolean {
  const edges = all<{ src_id: string; dst_id: string }>(db(projectId), 'SELECT src_id, dst_id FROM edge WHERE canvas_id = ?', canvasId);
  const adjacency = new Map<string, string[]>();
  for (const edge of edges) {
    const list = adjacency.get(edge.src_id) ?? [];
    list.push(edge.dst_id);
    adjacency.set(edge.src_id, list);
  }
  const stack = [dstId];
  const seen = new Set<string>();
  while (stack.length) {
    const current = stack.pop()!;
    if (current === srcId) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const next of adjacency.get(current) ?? []) stack.push(next);
  }
  return false;
}

function nodePromptFromUpstream(projectId: string, nodeId: string, own: string): string {
  const database = db(projectId);
  const sources = all<{ id: string; data_json: string }>(
    database,
    `SELECT n.id, n.data_json FROM edge e JOIN node n ON n.id = e.src_id WHERE e.dst_id = ? AND e.dst_port = 'prompt'`,
    nodeId,
  );
  const texts = sources
    .map((s) => {
      const data = safeJson<NodeData>(s.data_json, {});
      return String(data.prompt ?? data.text ?? '').trim();
    })
    .filter(Boolean);
  return [...texts, own].filter(Boolean).join('，');
}

function upstreamImage(projectId: string, nodeId: string, port: string): { asset_id: string | null; file_path: string } | null {
  const database = db(projectId);
  const row = get<{ data_json: string }>(
    database,
    `SELECT n.data_json FROM edge e JOIN node n ON n.id = e.src_id WHERE e.dst_id = ? AND e.dst_port = ? LIMIT 1`,
    nodeId,
    port,
  );
  if (!row) return null;
  const data = safeJson<NodeData>(row.data_json, {});
  if (data.asset_id) {
    const asset = get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', data.asset_id);
    if (asset) return { asset_id: asset.id, file_path: asset.file_path };
  }
  const upstreamNode = get<{ id: string }>(
    database,
    `SELECT n.id FROM edge e JOIN node n ON n.id = e.src_id WHERE e.dst_id = ? AND e.dst_port = ? LIMIT 1`,
    nodeId,
    port,
  );
  if (upstreamNode) {
    const version = get<NodeVersion>(database, 'SELECT * FROM node_version WHERE node_id = ? AND selected = 1', upstreamNode.id);
    if (version) return { asset_id: version.asset_id, file_path: version.file_path };
  }
  return null;
}

function upstreamVideo(projectId: string, nodeId: string): { asset_id: string | null; file_path: string | null } | null {
  const database = db(projectId);
  const row = get<{ src_id: string; data_json: string }>(
    database,
    `SELECT e.src_id, n.data_json FROM edge e JOIN node n ON n.id = e.src_id WHERE e.dst_id = ? AND e.dst_port = 'video' LIMIT 1`,
    nodeId,
  );
  if (!row) return null;
  const data = safeJson<NodeData>(row.data_json, {});
  if (data.asset_id) {
    const asset = get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', data.asset_id);
    if (asset) return { asset_id: asset.id, file_path: asset.file_path };
  }
  const version = get<NodeVersion>(database, 'SELECT * FROM node_version WHERE node_id = ? AND selected = 1', row.src_id);
  return version ? { asset_id: version.asset_id ?? null, file_path: version.file_path } : null;
}

function taskTypeForNode(type: NodeType): Task['type'] | null {
  switch (type) {
    case 'image':
      return 'image_gen';
    case 'video':
      return 'video_gen';
    case 'upscale':
      return 'upscale';
    case 'inpaint':
      return 'inpaint';
    case 'extract':
      return 'extract';
    default:
      return null;
  }
}

function estimateNodes(projectId: string, nodes: CanvasNode[]): { count: number; eta_sec: number; cost: number; gpu_sec: number; total_seconds: number } {
  let eta = 0;
  let cost = 0;
  let gpu = 0;
  let totalSeconds = 0;
  const project = getProjectRow(projectId);
  for (const node of nodes) {
    const data = safeJson<NodeData>(node.data_json, {});
    const isVideo = node.type === 'video';
    const modelKey = String(data.model_key ?? (isVideo ? project?.default_video_model : project?.default_image_model) ?? DEMO_MODEL.image);
    const model = modelOf(modelKey);
    const duration = isVideo ? Number(data.duration_sec ?? project?.default_duration_sec ?? 5) : 0;
    totalSeconds += duration;
    eta += model.eta_sec + duration * 0.6;
    cost += model.price_per_sec ? model.price_per_sec * duration : 0;
    gpu += model.price_per_sec ? 0 : Math.max(2, duration || 4);
  }
  return { count: nodes.length, eta_sec: Math.round(eta), cost: Number(cost.toFixed(2)), gpu_sec: Math.round(gpu), total_seconds: totalSeconds };
}

/** 会产出可入库文件（图片 / 视频）的节点类型 */
const ASSET_NODE_TYPES: NodeType[] = ['image', 'video', 'upscale', 'inpaint', 'extract'];

/** 把节点当前选中版本落成资产；已入库过则直接返回已有资产。 */
function syncVersionToAsset(projectId: string, node: CanvasNode, version: NodeVersion): { asset: Asset; duplicate: boolean } {
  const database = db(projectId);
  if (version.asset_id) {
    const existing = get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', version.asset_id);
    if (existing) return { asset: existing, duplicate: true };
  }
  const data = safeJson<NodeData>(node.data_json, {});
  const assetId = uid('ast_');
  const t = now();
  const bytes = (() => {
    try {
      return fs.statSync(path.join(projectDir(projectId), version.file_path)).size;
    } catch {
      return 0;
    }
  })();
  // 血缘：拖入资产的节点衍生出的产物，记到 parent_asset_id
  const sourceAssetId = data.source_asset_id ?? data.asset_id ?? null;
  const parentAssetId = sourceAssetId && sourceAssetId !== assetId ? sourceAssetId : null;
  run(
    database,
    `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
      source, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, NULL, 'canvas', ?, NULL, ?, ?, ?, 'active', ?, ?)`,
    assetId,
    projectId,
    version.kind,
    node.title ?? '画布产物',
    version.file_path,
    version.thumb_path ?? version.file_path,
    version.kind === 'video' ? Number(data.duration_sec ?? 5) * 1000 : null,
    bytes,
    data.prompt ?? null,
    data.model_key ?? null,
    version.params_json,
    parentAssetId,
    t,
    t,
  );
  let tag = get<{ id: string }>(database, 'SELECT id FROM tag WHERE project_id = ? AND name = ?', projectId, '画布');
  if (!tag) {
    const tagId = uid('tag_');
    run(database, 'INSERT INTO tag (id, project_id, name, color) VALUES (?, ?, ?, ?)', tagId, projectId, '画布', '#a48bff');
    tag = { id: tagId };
  }
  run(database, 'INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) VALUES (?, ?)', assetId, tag.id);
  run(database, 'UPDATE node_version SET asset_id = ? WHERE id = ?', assetId, version.id);
  publish({ type: 'asset', project_id: projectId, asset_id: assetId });
  return { asset: get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', assetId) as Asset, duplicate: false };
}

export function registerCanvasRoutes(): void {
  getRoute('/api/projects/:id/canvases', ({ params }) => {
    return all<Canvas & { node_count: number }>(
      db(params.id),
      `SELECT c.*, (SELECT COUNT(*) FROM node n WHERE n.canvas_id = c.id) AS node_count
         FROM canvas c WHERE c.project_id = ? ORDER BY c.created_at`,
      params.id,
    );
  });

  postRoute('/api/projects/:id/canvases', ({ params, body }) => {
    const name = String((body as { name?: string } | undefined)?.name ?? '未命名画布').trim() || '未命名画布';
    const id = uid('cvs_');
    const t = now();
    run(
      db(params.id),
      `INSERT INTO canvas (id, project_id, name, kind, viewport_json, settings_json, created_at, updated_at)
       VALUES (?, ?, ?, 'project', NULL, ?, ?, ?)`,
      id,
      params.id,
      name,
      JSON.stringify({ grid: true, snap: true }),
      t,
      t,
    );
    return get<Canvas>(db(params.id), 'SELECT * FROM canvas WHERE id = ?', id);
  });

  getRoute('/api/canvases/:canvasId', ({ params }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    return buildGraph(projectId, canvas);
  });

  patchRoute('/api/canvases/:canvasId', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as { name?: string; viewport_json?: string; settings_json?: string };
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.name !== undefined) {
      sets.push('name = ?');
      values.push(String(input.name).slice(0, 80) || '未命名画布');
    }
    if (input.viewport_json !== undefined) {
      sets.push('viewport_json = ?');
      values.push(String(input.viewport_json));
    }
    if (input.settings_json !== undefined) {
      sets.push('settings_json = ?');
      values.push(String(input.settings_json));
    }
    if (sets.length) {
      sets.push('updated_at = ?');
      values.push(now());
      run(db(projectId), `UPDATE canvas SET ${sets.join(', ')} WHERE id = ?`, ...values, canvas.id);
    }
    return get<Canvas>(db(projectId), 'SELECT * FROM canvas WHERE id = ?', canvas.id);
  });

  delRoute('/api/canvases/:canvasId', ({ params }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    run(db(projectId), 'DELETE FROM canvas WHERE id = ?', canvas.id);
    return { ok: true };
  });

  postRoute('/api/canvases/:canvasId/groups', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as { name?: string; color?: string; node_ids?: string[] };
    const nodeIds = (input.node_ids ?? []).filter(Boolean);
    if (!nodeIds.length) throw badRequest('先选中要分组的节点', 'node_ids');
    const database = db(projectId);
    const members = nodeIds
      .map((id) => get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ? AND canvas_id = ?', id, canvas.id))
      .filter((n): n is CanvasNode => Boolean(n));
    if (!members.length) throw badRequest('没有可分组节点', 'node_ids');
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const node of members) {
      const meta = NODE_TYPES.find((item) => item.type === node.type);
      const w = node.w ?? meta?.w ?? 240;
      const h = node.h ?? meta?.h ?? 160;
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + w);
      maxY = Math.max(maxY, node.y + h);
    }
    const id = uid('grp_');
    const groupCount = Number(all<{ n: number }>(database, 'SELECT COUNT(*) AS n FROM node_group WHERE canvas_id = ?', canvas.id)[0]?.n ?? 0);
    const group: NodeGroup = {
      id,
      canvas_id: canvas.id,
      name: input.name?.trim() || `分组 ${groupCount + 1}`,
      color: input.color ?? '#6b6b76',
      x: minX - 26,
      y: minY - 52,
      w: maxX - minX + 52,
      h: maxY - minY + 78,
      collapsed: 0,
    };
    run(
      database,
      'INSERT INTO node_group (id, canvas_id, name, color, x, y, w, h, collapsed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
      group.id,
      group.canvas_id,
      group.name,
      group.color,
      group.x,
      group.y,
      group.w,
      group.h,
    );
    for (const node of members) {
      run(database, 'UPDATE node SET group_id = ?, updated_at = ? WHERE id = ?', id, now(), node.id);
    }
    return { group, node_ids: members.map((n) => n.id) };
  });

  patchRoute('/api/groups/:groupId', ({ params, body }) => {
    const { projectId, group } = findGroup(params.groupId);
    const input = (body ?? {}) as { name?: string; color?: string; collapsed?: boolean };
    const database = db(projectId);
    const sets: string[] = [];
    const values: unknown[] = [];
    if (input.name !== undefined) {
      sets.push('name = ?');
      values.push(String(input.name).slice(0, 60));
    }
    if (input.color !== undefined) {
      sets.push('color = ?');
      values.push(input.color);
    }
    if (input.collapsed !== undefined) {
      sets.push('collapsed = ?');
      values.push(input.collapsed ? 1 : 0);
    }
    if (sets.length) run(database, `UPDATE node_group SET ${sets.join(', ')} WHERE id = ?`, ...values, group.id);
    const updated = get<NodeGroup>(database, 'SELECT * FROM node_group WHERE id = ?', group.id) as NodeGroup;
    return updated;
  });

  delRoute('/api/groups/:groupId', ({ params }) => {
    const { projectId, group } = findGroup(params.groupId);
    const database = db(projectId);
    run(database, 'UPDATE node SET group_id = NULL, updated_at = ? WHERE group_id = ?', now(), group.id);
    run(database, 'DELETE FROM node_group WHERE id = ?', group.id);
    return { ok: true };
  });

  postRoute('/api/canvases/:canvasId/nodes', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as Record<string, unknown>;
    const type = input.type as NodeType;
    const meta = NODE_TYPES.find((n) => n.type === type);
    if (!meta) throw badRequest('节点类型不合法', 'type');
    const id = uid('nod_');
    const t = now();
    const data = (input.data_json as NodeData | undefined) ?? {};
    run(
      db(projectId),
      `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', NULL, 0, ?, ?)`,
      id,
      canvas.id,
      type,
      Number(input.x ?? 0),
      Number(input.y ?? 0),
      Number(input.w ?? meta.w),
      Number(input.h ?? meta.h),
      Number(input.z ?? 1),
      String(input.title ?? meta.name),
      JSON.stringify(data),
      t,
      t,
    );
    updateProjectJson(projectId);
    const node = get<CanvasNode>(db(projectId), 'SELECT * FROM node WHERE id = ?', id) as CanvasNode;
    return nodeView(projectId, node);
  });

  patchRoute('/api/canvases/:canvasId/nodes', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const updates = (body as { nodes?: { id: string; x: number; y: number; w?: number; h?: number }[] } | undefined)?.nodes;
    if (!Array.isArray(updates)) throw badRequest('缺少 nodes', 'nodes');
    const database = db(projectId);
    database.exec('BEGIN');
    try {
      for (const item of updates) {
        run(database, 'UPDATE node SET x = ?, y = ?, updated_at = ? WHERE id = ? AND canvas_id = ?', Number(item.x), Number(item.y), now(), item.id, canvas.id);
        if (item.w !== undefined || item.h !== undefined) {
          if (item.w !== undefined) run(database, 'UPDATE node SET w = ? WHERE id = ?', Number(item.w), item.id);
          if (item.h !== undefined) run(database, 'UPDATE node SET h = ? WHERE id = ?', Number(item.h), item.id);
        }
      }
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw err;
    }
    run(database, 'UPDATE canvas SET updated_at = ? WHERE id = ?', now(), canvas.id);
    return { ok: true, count: updates.length };
  });

  patchRoute('/api/nodes/:nodeId', ({ params, body }) => {
    const { projectId, canvas, node } = findNode(params.nodeId);
    const input = (body ?? {}) as Record<string, unknown>;
    const database = db(projectId);
    const sets: string[] = [];
    const values: unknown[] = [];
    const put = (column: string, value: unknown) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };
    if (input.title !== undefined) put('title', String(input.title).slice(0, 120));
    if (input.data_json !== undefined) {
      const data = input.data_json;
      put('data_json', typeof data === 'string' ? data : JSON.stringify(data));
    }
    if (input.x !== undefined) put('x', Number(input.x));
    if (input.y !== undefined) put('y', Number(input.y));
    if (input.w !== undefined) put('w', Number(input.w));
    if (input.h !== undefined) put('h', Number(input.h));
    if (input.z !== undefined) put('z', Number(input.z));
    if (input.locked !== undefined) put('locked', input.locked ? 1 : 0);
    if (input.group_id !== undefined) put('group_id', input.group_id || null);
    if (sets.length) {
      put('updated_at', now());
      run(database, `UPDATE node SET ${sets.join(', ')} WHERE id = ?`, ...values, node.id);
      run(database, 'UPDATE canvas SET updated_at = ? WHERE id = ?', now(), canvas.id);
    }
    return nodeView(projectId, get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', node.id) as CanvasNode);
  });

  delRoute('/api/nodes/:nodeId', ({ params }) => {
    const { projectId, canvas, node } = findNode(params.nodeId);
    run(db(projectId), 'DELETE FROM node WHERE id = ?', node.id);
    run(db(projectId), 'UPDATE canvas SET updated_at = ? WHERE id = ?', now(), canvas.id);
    return { ok: true };
  });

  postRoute('/api/canvases/:canvasId/nodes/restore', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as {
      node?: Partial<CanvasNode>;
      versions?: Partial<NodeVersion>[];
      edges?: { src_id: string; dst_id: string; src_port?: string; dst_port: string }[];
    };
    const draft = input.node;
    if (!draft?.id || !draft.type) throw badRequest('缺少节点快照', 'node');
    const database = db(projectId);
    const existing = get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', draft.id);
    if (!existing) {
      run(
        database,
        `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        draft.id,
        canvas.id,
        draft.type,
        Number(draft.x ?? 0),
        Number(draft.y ?? 0),
        draft.w ?? null,
        draft.h ?? null,
        Number(draft.z ?? 1),
        draft.title ?? null,
        draft.data_json ?? '{}',
        draft.status ?? 'idle',
        draft.group_id ?? null,
        draft.locked ? 1 : 0,
        Number(draft.created_at ?? now()),
        now(),
      );
    }
    for (const version of input.versions ?? []) {
      if (!version.id || !version.file_path) continue;
      run(
        database,
        `INSERT OR IGNORE INTO node_version (id, node_id, kind, file_path, thumb_path, params_json, asset_id, selected, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.id,
        draft.id,
        version.kind ?? 'image',
        version.file_path,
        version.thumb_path ?? version.file_path,
        version.params_json ?? null,
        version.asset_id ?? null,
        version.selected ?? 0,
        Number(version.created_at ?? now()),
      );
    }
    for (const edge of input.edges ?? []) {
      const src = get<{ id: string }>(database, 'SELECT id FROM node WHERE id = ?', edge.src_id);
      const dst = get<{ id: string }>(database, 'SELECT id FROM node WHERE id = ?', edge.dst_id);
      if (!src || !dst) continue;
      run(
        database,
        'INSERT INTO edge (id, canvas_id, src_id, src_port, dst_id, dst_port, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        uid('edg_'),
        canvas.id,
        edge.src_id,
        edge.src_port ?? 'out',
        edge.dst_id,
        edge.dst_port,
        now(),
      );
    }
    run(database, 'UPDATE canvas SET updated_at = ? WHERE id = ?', now(), canvas.id);
    const node = get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', draft.id) as CanvasNode;
    return nodeView(projectId, node);
  });

  postRoute('/api/nodes/:nodeId/duplicate', ({ params }) => {
    const { projectId, canvas, node } = findNode(params.nodeId);
    const database = db(projectId);
    const id = uid('nod_');
    const t = now();
    run(
      database,
      `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)`,
      id,
      canvas.id,
      node.type,
      node.x + 24,
      node.y + 24,
      node.w,
      node.h,
      node.z + 1,
      node.title ? `${node.title} 副本` : '副本',
      node.data_json,
      node.status,
      t,
      t,
    );
    const versions = all<NodeVersion>(database, 'SELECT * FROM node_version WHERE node_id = ?', node.id);
    for (const version of versions) {
      run(
        database,
        `INSERT INTO node_version (id, node_id, kind, file_path, thumb_path, params_json, asset_id, batch_id, selected, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        uid('nver_'),
        id,
        version.kind,
        version.file_path,
        version.thumb_path,
        version.params_json,
        version.asset_id,
        version.batch_id ?? null,
        version.selected,
        t,
      );
    }
    return nodeView(projectId, get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', id) as CanvasNode);
  });

  postRoute('/api/canvases/:canvasId/edges', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as { src_id?: string; src_port?: string; dst_id?: string; dst_port?: string };
    if (!input.src_id || !input.dst_id) throw badRequest('缺少起点或终点节点', 'src_id');
    if (input.src_id === input.dst_id) throw badRequest('不能连接到自身', 'dst_id');
    const database = db(projectId);
    const src = get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ? AND canvas_id = ?', input.src_id, canvas.id);
    const dst = get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ? AND canvas_id = ?', input.dst_id, canvas.id);
    if (!src || !dst) throw badRequest('节点不在当前画布中', 'src_id');
    const dstPort = input.dst_port ?? 'prompt';
    const portDef = EDGE_PORTS.find((p) => p.key === dstPort) ?? EDGE_PORTS[0];
    if (!portDef.acceptFrom.includes(src.type) || !portDef.acceptTo.includes(dst.type)) {
      throw badRequest(`「${portDef.name}」端口不接受从「${src.type}」到「${dst.type}」的连接`, 'dst_port');
    }
    if (wouldCycle(projectId, canvas.id, src.id, dst.id)) throw badRequest('连线会形成环，已阻止', 'dst_id');
    const previous = all<{ id: string }>(database, 'SELECT id FROM edge WHERE canvas_id = ? AND dst_id = ? AND dst_port = ?', canvas.id, dst.id, dstPort);
    for (const edge of previous) run(database, 'DELETE FROM edge WHERE id = ?', edge.id);
    const id = uid('edg_');
    run(
      database,
      'INSERT INTO edge (id, canvas_id, src_id, src_port, dst_id, dst_port, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id,
      canvas.id,
      src.id,
      input.src_port ?? 'out',
      dst.id,
      dstPort,
      now(),
    );
    run(database, 'UPDATE canvas SET updated_at = ? WHERE id = ?', now(), canvas.id);
    return {
      edge: get<CanvasEdge>(database, 'SELECT * FROM edge WHERE id = ?', id),
      replaced: previous.length,
    };
  });

  delRoute('/api/edges/:edgeId', ({ params }) => {
    for (const projectId of listProjectIds()) {
      const edge = get<CanvasEdge>(db(projectId), 'SELECT * FROM edge WHERE id = ?', params.edgeId);
      if (!edge) continue;
      run(db(projectId), 'DELETE FROM edge WHERE id = ?', edge.id);
      return { ok: true };
    }
    throw new ApiError(404, 'NOT_FOUND', '连线不存在');
  });

  postRoute('/api/nodes/:nodeId/generate', ({ params, body }) => {
    const { projectId, canvas, node } = findNode(params.nodeId);
    const taskType = taskTypeForNode(node.type);
    if (!taskType) throw badRequest('该节点类型不参与生成', 'type');
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as {
      client_request_id?: string;
      model_key?: string;
      prompt?: string;
      ratio?: string;
      seed?: number;
      duration_sec?: number;
      count?: number;
    };
    if (!input.client_request_id) throw badRequest('缺少 client_request_id（幂等键）', 'client_request_id');
    const data = safeJson<NodeData>(node.data_json, {});
    const active = activeTaskFor(db(projectId), 'node', node.id);
    if (active?.status === 'running') throw new ApiError(409, 'TASK_RUNNING', '该节点正在生成中');
    const isVideo = taskType === 'video_gen';
    // 多图组：一次生成 N 张（视频只出 1 条，避免成本失控）
    const count = isVideo ? 1 : Math.min(4, Math.max(1, Math.floor(Number(input.count ?? 1)) || 1));
    const batchId = count > 1 ? uid('bat_') : null;
    const baseSeed = Number(input.seed ?? data.seed ?? 0) || Math.floor(Math.random() * 900000) + 1000;
    const modelKey = String(input.model_key ?? data.model_key ?? (isVideo ? project.default_video_model : project.default_image_model) ?? DEMO_MODEL.image);
    const ratio = ASPECT_RATIOS.some((r) => r.key === input.ratio) ? (input.ratio as NodeData['ratio']) : (data.ratio ?? project.aspect_ratio);
    const prompt = nodePromptFromUpstream(projectId, node.id, String(input.prompt ?? data.prompt ?? node.title ?? '')).trim();
    if (!prompt) throw badRequest('提示词为空，先写提示词或连接一个提示词节点', 'prompt');
    const firstFrame = upstreamImage(projectId, node.id, 'first_frame');
    const upstreamVid = upstreamVideo(projectId, node.id);
    const duration = Number(input.duration_sec ?? data.duration_sec ?? project.default_duration_sec ?? 5);
    const taskParams = {
      node_id: node.id,
      node_type: node.type,
      prompt,
      model_key: modelKey,
      ratio,
      duration_sec: isVideo ? duration : undefined,
      seed: baseSeed,
      style_id: project.style_preset ?? null,
      source_asset_id: data.asset_id ?? upstreamVid?.asset_id ?? firstFrame?.asset_id ?? null,
      source_video_path: upstreamVid?.file_path ?? null,
      extract_at: data.extract_at ?? 'first',
      first_frame: firstFrame,
      upscale: node.type === 'upscale' ? Number(data.upscale ?? 2) : undefined,
      demo: modelOf(modelKey).status !== 'ready',
      submitted_at: now(),
    };
    // 记录提示词到节点
    const mergedData: NodeData = { ...data, prompt, model_key: modelKey, ratio, duration_sec: isVideo ? duration : data.duration_sec };
    run(db(projectId), 'UPDATE node SET data_json = ?, updated_at = ? WHERE id = ?', JSON.stringify(mergedData), now(), node.id);
    const queued: ReturnType<typeof toTaskView>[] = [];
    let duplicate = false;
    for (let i = 0; i < count; i += 1) {
      const result = enqueueTask({
        projectId,
        type: taskType,
        targetType: 'node',
        targetId: node.id,
        params: {
          ...taskParams,
          seed: baseSeed + i * 7919,
          count,
          batch_id: batchId,
          variant_index: i,
        },
        clientRequestId: count > 1 ? `${input.client_request_id}#${i}` : input.client_request_id,
      });
      duplicate = duplicate || result.duplicate;
      queued.push(toTaskView(projectId, project.name, result.task));
    }
    const baseQuote = estimateNodes(projectId, [node]);
    const quote = {
      ...baseQuote,
      count: baseQuote.count * count,
      eta_sec: baseQuote.eta_sec * count,
      cost: Number((baseQuote.cost * count).toFixed(2)),
      gpu_sec: baseQuote.gpu_sec * count,
      total_seconds: (baseQuote.total_seconds ?? 0) * count,
    };
    return {
      task: queued[0],
      tasks: queued,
      batch_id: batchId,
      duplicate,
      quote,
    };
  });

  postRoute('/api/nodes/:nodeId/select-version', ({ params, body }) => {
    const { projectId, node } = findNode(params.nodeId);
    const versionId = (body as { version_id?: string } | undefined)?.version_id;
    if (!versionId) throw badRequest('缺少 version_id', 'version_id');
    const database = db(projectId);
    database.exec('BEGIN');
    try {
      run(database, 'UPDATE node_version SET selected = 0 WHERE node_id = ?', node.id);
      run(database, 'UPDATE node_version SET selected = 1 WHERE id = ? AND node_id = ?', versionId, node.id);
      run(database, "UPDATE node SET status = 'done', updated_at = ? WHERE id = ?", now(), node.id);
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw err;
    }
    return nodeView(projectId, get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', node.id) as CanvasNode);
  });

  /** 宫格切分入库：把某个版本按 rows×cols 切成多张，各自成为一个资产 */
  postRoute('/api/node-versions/:versionId/split-grid', async ({ params, body }) => {
    let found: { projectId: string; node: CanvasNode; version: NodeVersion } | null = null;
    for (const projectId of listProjectIds()) {
      try {
        const version = get<NodeVersion>(db(projectId), 'SELECT * FROM node_version WHERE id = ?', params.versionId);
        if (!version) continue;
        const node = get<CanvasNode>(db(projectId), 'SELECT * FROM node WHERE id = ?', version.node_id);
        if (node) {
          found = { projectId, node, version };
          break;
        }
      } catch {
        /* skip */
      }
    }
    if (!found) throw new ApiError(404, 'NOT_FOUND', '版本不存在');
    const input = (body ?? {}) as { rows?: number; cols?: number };
    const rows = Math.min(6, Math.max(1, Math.floor(Number(input.rows ?? 2)) || 2));
    const cols = Math.min(6, Math.max(1, Math.floor(Number(input.cols ?? 2)) || 2));
    const { projectId, node, version } = found;
    const database = db(projectId);
    const absSrc = path.join(projectDir(projectId), version.file_path);
    if (!fs.existsSync(absSrc)) throw badRequest('产物文件不存在，无法切图', 'version');
    let cells: { path: string; width: number; height: number }[];
    try {
      cells = await cropGrid(
        absSrc,
        path.join(projectDir(projectId), 'renders/canvas', node.id, 'split'),
        `${version.id}-${rows}x${cols}`,
        rows,
        cols,
      );
    } catch (err) {
      throw badRequest(`切图失败：${(err as Error).message}`, 'version');
    }
    let tag = get<{ id: string }>(database, 'SELECT id FROM tag WHERE project_id = ? AND name = ?', projectId, '切图');
    if (!tag) {
      const tagId = uid('tag_');
      run(database, 'INSERT INTO tag (id, project_id, name, color) VALUES (?, ?, ?, ?)', tagId, projectId, '切图', '#22d3ee');
      tag = { id: tagId };
    }
    const created: Asset[] = [];
    const t = now();
    for (const cell of cells) {
      const assetId = uid('ast_');
      const rel = toPosix(path.relative(projectDir(projectId), cell.path));
      const name = `${node.title ?? '画布产物'} · ${rows}×${cols} 切图`;
      run(
        database,
        `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
          source, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
         VALUES (?, ?, 'image', ?, ?, ?, ?, ?, NULL, ?, NULL, 'canvas', ?, NULL, NULL, ?, ?, 'active', ?, ?)`,
        assetId,
        projectId,
        name,
        rel,
        rel,
        cell.width,
        cell.height,
        fs.statSync(cell.path).size,
        node.title ?? null,
        JSON.stringify({ split_from_version: version.id, rows, cols }),
        version.asset_id ?? null,
        t,
        t,
      );
      run(database, 'INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) VALUES (?, ?)', assetId, tag.id);
      publish({ type: 'asset', project_id: projectId, asset_id: assetId });
      created.push(get<Asset>(database, 'SELECT * FROM asset WHERE id = ?', assetId) as Asset);
    }
    return { created, rows, cols, cell_size: { width: cells[0]?.width ?? 0, height: cells[0]?.height ?? 0 } };
  });

  postRoute('/api/nodes/:nodeId/sync-asset', ({ params }) => {
    const { projectId, node } = findNode(params.nodeId);
    const database = db(projectId);
    const version = get<NodeVersion>(database, 'SELECT * FROM node_version WHERE node_id = ? AND selected = 1', node.id);
    if (!version) throw badRequest('该节点还没有可同步的产物', 'version');
    const { asset, duplicate } = syncVersionToAsset(projectId, node, version);
    return {
      asset,
      node: nodeView(projectId, get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ?', node.id) as CanvasNode),
      duplicate,
    };
  });

  /** 批量入库：把画布上（或选中的）节点的当前版本一次性落进资产库 */
  postRoute('/api/canvases/:canvasId/sync-assets', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const input = (body ?? {}) as { node_ids?: string[] };
    const database = db(projectId);
    const ids = input.node_ids?.length
      ? input.node_ids
      : all<{ id: string }>(database, 'SELECT id FROM node WHERE canvas_id = ?', canvas.id).map((row) => row.id);
    const created: Asset[] = [];
    const skipped: { node_id: string; title: string | null; reason: string }[] = [];
    let duplicated = 0;
    for (const id of ids) {
      const node = get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ? AND canvas_id = ?', id, canvas.id);
      if (!node) continue;
      if (!ASSET_NODE_TYPES.includes(node.type)) {
        skipped.push({ node_id: node.id, title: node.title, reason: '该节点类型不产出文件' });
        continue;
      }
      const data = safeJson<NodeData>(node.data_json, {});
      if (data.mode === 'upload' && data.asset_id) {
        skipped.push({ node_id: node.id, title: node.title, reason: '节点直接引用已有资产' });
        continue;
      }
      const version = get<NodeVersion>(database, 'SELECT * FROM node_version WHERE node_id = ? AND selected = 1', node.id);
      if (!version) {
        skipped.push({ node_id: node.id, title: node.title, reason: '还没有产物' });
        continue;
      }
      const result = syncVersionToAsset(projectId, node, version);
      if (result.duplicate) duplicated += 1;
      else created.push({ ...result.asset, tags: [] });
    }
    return { created, duplicated, skipped, total: created.length + duplicated + skipped.length };
  });

  postRoute('/api/canvases/:canvasId/batch', ({ params, body }) => {
    const { projectId, canvas } = findCanvas(params.canvasId);
    const project = getProjectRow(projectId);
    if (!project) throw new ApiError(404, 'NOT_FOUND', '项目不存在');
    const input = (body ?? {}) as { node_ids?: string[]; client_request_id?: string; force_stale?: boolean };
    if (!input.client_request_id) throw badRequest('缺少 client_request_id', 'client_request_id');
    const database = db(projectId);
    const selectedIds = input.node_ids?.length
      ? input.node_ids
      : all<{ id: string }>(database, 'SELECT id FROM node WHERE canvas_id = ?', canvas.id).map((n) => n.id);
    const nodes = selectedIds
      .map((id) => get<CanvasNode>(database, 'SELECT * FROM node WHERE id = ? AND canvas_id = ?', id, canvas.id))
      .filter((n): n is CanvasNode => Boolean(n));
    const edges = all<{ src_id: string; dst_id: string }>(database, 'SELECT src_id, dst_id FROM edge WHERE canvas_id = ?', canvas.id);
    // 拓扑排序（只考虑被选中的节点）
    const set = new Set(nodes.map((n) => n.id));
    const indegree = new Map<string, number>();
    const adjacency = new Map<string, string[]>();
    for (const id of set) indegree.set(id, 0);
    for (const edge of edges) {
      if (!set.has(edge.src_id) || !set.has(edge.dst_id)) continue;
      indegree.set(edge.dst_id, (indegree.get(edge.dst_id) ?? 0) + 1);
      const list = adjacency.get(edge.src_id) ?? [];
      list.push(edge.dst_id);
      adjacency.set(edge.src_id, list);
    }
    const queue = [...set].filter((id) => (indegree.get(id) ?? 0) === 0);
    const ordered: string[] = [];
    while (queue.length) {
      const id = queue.shift()!;
      ordered.push(id);
      for (const next of adjacency.get(id) ?? []) {
        indegree.set(next, (indegree.get(next) ?? 0) - 1);
        if ((indegree.get(next) ?? 0) === 0) queue.push(next);
      }
    }
    const orderedNodes = ordered.map((id) => nodes.find((n) => n.id === id)!).filter(Boolean);
    const skipped: { node_id: string; reason: string }[] = [];
    const candidates: CanvasNode[] = [];
    for (const node of orderedNodes) {
      const taskType = taskTypeForNode(node.type);
      if (!taskType) {
        skipped.push({ node_id: node.id, reason: '该节点类型不参与生成' });
        continue;
      }
      if (activeTaskFor(database, 'node', node.id)) {
        skipped.push({ node_id: node.id, reason: '已有任务在进行' });
        continue;
      }
      if (node.status === 'stale' && !input.force_stale) {
        // stale 默认也执行（用户显式勾选批量），但记录提示
      }
      const data = safeJson<NodeData>(node.data_json, {});
      const prompt = nodePromptFromUpstream(projectId, node.id, String(data.prompt ?? node.title ?? '')).trim();
      if (!prompt) {
        skipped.push({ node_id: node.id, reason: '提示词为空' });
        continue;
      }
      candidates.push(node);
    }
    const tasks = [];
    for (const node of candidates) {
      const taskType = taskTypeForNode(node.type)!;
      const data = safeJson<NodeData>(node.data_json, {});
      const isVideo = taskType === 'video_gen';
      const modelKey = String(data.model_key ?? (isVideo ? project.default_video_model : project.default_image_model) ?? DEMO_MODEL.image);
      const taskParams = {
        node_id: node.id,
        node_type: node.type,
        prompt: nodePromptFromUpstream(projectId, node.id, String(data.prompt ?? node.title ?? '')).trim(),
        model_key: modelKey,
        ratio: data.ratio ?? project.aspect_ratio,
        duration_sec: isVideo ? Number(data.duration_sec ?? project.default_duration_sec ?? 5) : undefined,
        seed: data.seed ?? null,
        style_id: project.style_preset ?? null,
        source_asset_id: data.asset_id ?? upstreamVideo(projectId, node.id)?.asset_id ?? null,
        source_video_path: upstreamVideo(projectId, node.id)?.file_path ?? null,
        extract_at: data.extract_at ?? 'first',
        demo: modelOf(modelKey).status !== 'ready',
        submitted_at: now(),
      };
      const { task } = enqueueTask({
        projectId,
        type: taskType,
        targetType: 'node',
        targetId: node.id,
        params: taskParams,
        clientRequestId: `${input.client_request_id}:${node.id}`,
      });
      tasks.push(toTaskView(projectId, project.name, task));
    }
    return {
      quote: { ...estimateNodes(projectId, candidates), skipped: skipped.length },
      tasks,
      skipped,
    };
  });
}
