import type {
  AgentMessage,
  AgentReply,
  AppBootstrap,
  AppSettings,
  Asset,
  AssetCategory,
  AssetDetail,
  AssetLibrary,
  AssetLineage,
  CharacterSummary,
  GenerateAssetInput,
  GenerateAssetResult,
  BatchGenerateInput,
  Canvas,
  CanvasGraph,
  CanvasNode,
  Chapter,
  ChapterListItem,
  CreateProjectInput,
  CreateShotInput,
  ExportInput,
  ExportRecord,
  GenerateNodeInput,
  GenerateShotInput,
  ModelsResponse,
  NodeGroup,
  ProjectSummary,
  PublicModelConfig,
  Shot,
  ShotGenerateResult,
  ShotVersion,
  ShotWithVersions,
  SplitScriptInput,
  StructureInsight,
  Tag,
  Task,
  TaskCounts,
  TaskView,
  UpdateProjectInput,
} from '../../shared/types.ts';

export class ApiError extends Error {
  code: string;
  field?: string;
  detail?: unknown;
  status: number;

  constructor(status: number, code: string, message: string, field?: string, detail?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.field = field;
    this.detail = detail;
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string; field?: string; detail?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `请求失败（${res.status}）`, err?.field, err?.detail);
  }
  return data as T;
}

function query(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === '') continue;
    search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  bootstrap: () => request<AppBootstrap>('GET', '/api/bootstrap'),

  health: () => request<{ ok: boolean; version: string }>('GET', '/api/health'),

  projects: {
    list: () => request<ProjectSummary[]>('GET', '/api/projects'),
    get: (projectId: string) => request<ProjectSummary>('GET', `/api/projects/${projectId}`),
    create: (input: CreateProjectInput) => request<ProjectSummary>('POST', '/api/projects', input),
    update: (projectId: string, input: UpdateProjectInput) => request<ProjectSummary>('PATCH', `/api/projects/${projectId}`, input),
    remove: (projectId: string, purge = false) => request<{ ok: boolean }>('DELETE', `/api/projects/${projectId}${query({ purge: purge ? 1 : undefined })}`),
    open: (projectId: string, lastView?: string) => request<{ ok: boolean }>('POST', `/api/projects/${projectId}/open`, { last_view_json: lastView }),
    insights: (projectId: string, chapterId?: string) => request<StructureInsight>('GET', `/api/projects/${projectId}/insights${query({ chapter_id: chapterId })}`),
  },

  chapters: {
    list: (projectId: string) => request<ChapterListItem[]>('GET', `/api/projects/${projectId}/chapters`),
    create: (projectId: string, title?: string) => request<Chapter>('POST', `/api/projects/${projectId}/chapters`, { title }),
    update: (chapterId: string, input: Partial<Pick<Chapter, 'title' | 'content_text' | 'status' | 'no' | 'order_index'>>) =>
      request<Chapter>('PATCH', `/api/chapters/${chapterId}`, input),
    remove: (chapterId: string) => request<{ ok: boolean }>('DELETE', `/api/chapters/${chapterId}`),
    split: (chapterId: string, input: SplitScriptInput) =>
      request<{ created: number; mode: string; shots: ShotWithVersions[] }>('POST', `/api/chapters/${chapterId}/split`, input),
    get: (chapterId: string) => request<{ chapter: Chapter; shots: ShotWithVersions[] }>('GET', `/api/chapters/${chapterId}`),
  },

  shots: {
    list: (chapterId: string) => request<ShotWithVersions[]>('GET', `/api/chapters/${chapterId}/shots`),
    create: (chapterId: string, input: CreateShotInput = {}) => request<ShotWithVersions>('POST', `/api/chapters/${chapterId}/shots`, input),
    update: (shotId: string, input: Record<string, unknown>) => request<ShotWithVersions>('PATCH', `/api/shots/${shotId}`, input),
    remove: (shotId: string) => request<{ ok: boolean }>('DELETE', `/api/shots/${shotId}`),
    duplicate: (shotId: string) => request<ShotWithVersions>('POST', `/api/shots/${shotId}/duplicate`, {}),
    restoreShot: (chapterId: string, payload: unknown) => request<ShotWithVersions>('POST', `/api/chapters/${chapterId}/shots/restore`, payload),
    reorder: (chapterId: string, shotIds: string[]) => request<ShotWithVersions[]>('POST', `/api/chapters/${chapterId}/reorder`, { shot_ids: shotIds }),
    renumber: (chapterId: string) => request<ShotWithVersions[]>('POST', `/api/chapters/${chapterId}/renumber`, {}),
    quote: (chapterId: string, shotIds?: string[]) => request<{ count: number; total_seconds: number; eta_sec: number; cost: number; gpu_sec: number; skipped: number }>('POST', `/api/chapters/${chapterId}/quote`, { shot_ids: shotIds }),
    versions: (shotId: string) => request<ShotVersion[]>('GET', `/api/shots/${shotId}/versions`),
    updateVersion: (shotId: string, versionId: string, input: { is_favorite?: boolean; select?: boolean }) =>
      request<ShotWithVersions>('PATCH', `/api/shots/${shotId}/versions/${versionId}`, input),
    deleteVersion: (shotId: string, versionId: string) => request<ShotWithVersions>('DELETE', `/api/shots/${shotId}/versions/${versionId}`),
    syncVersionAsset: (shotId: string, versionId: string) =>
      request<{ asset: Asset; duplicate: boolean }>('POST', `/api/shots/${shotId}/versions/${versionId}/sync-asset`, {}),
    generate: (shotId: string, input: GenerateShotInput) => request<ShotGenerateResult>('POST', `/api/shots/${shotId}/generate`, input),
    generateImage: (shotId: string, input: GenerateShotInput) => request<{ task: TaskView; duplicate: boolean }>('POST', `/api/shots/${shotId}/generate-image`, input),
    generateBatch: (chapterId: string, input: BatchGenerateInput) =>
      request<{ quote: { count: number; eta_sec: number; cost: number; gpu_sec: number; total_seconds: number; skipped: number }; tasks: TaskView[]; skipped: { shot_id: string; reason: string }[] }>(
        'POST',
        `/api/chapters/${chapterId}/generate`,
        input,
      ),
  },

  tasks: {
    list: (params: { project_id?: string; status?: string; limit?: number } = {}) => request<TaskView[]>('GET', `/api/tasks${query(params)}`),
    counts: (projectId?: string) => request<TaskCounts>('GET', `/api/tasks/counts${query({ project_id: projectId })}`),
    cancel: (taskId: string, projectId: string) => request<Task>('POST', `/api/tasks/${taskId}/cancel${query({ project_id: projectId })}`, {}),
    retry: (taskId: string, projectId: string) => request<Task>('POST', `/api/tasks/${taskId}/retry${query({ project_id: projectId })}`, {}),
    clearCompleted: (projectId?: string) => request<{ removed: number }>('POST', `/api/tasks/clear-completed${query({ project_id: projectId })}`, {}),
  },

  assets: {
    list: (projectId: string, params: { kind?: string; q?: string; tag?: string; category?: string; character_id?: string } = {}) =>
      request<Asset[]>('GET', `/api/projects/${projectId}/assets${query(params)}`),
    library: (params: { kind?: string; q?: string; tag?: string; category?: string; character_id?: string } = {}) =>
      request<AssetLibrary>('GET', `/api/asset-library${query(params)}`),
    detail: (assetId: string) => request<AssetDetail>('GET', `/api/assets/${assetId}`),
    lineage: (assetId: string) => request<AssetLineage>('GET', `/api/assets/${assetId}/lineage`),
    update: (
      assetId: string,
      input: { name?: string; prompt?: string; tags?: string[]; category?: AssetCategory | null; role?: string | null; character_id?: string | null; is_canonical?: boolean },
    ) => request<Asset>('PATCH', `/api/assets/${assetId}`, input),
    generate: (projectId: string, input: GenerateAssetInput) => request<GenerateAssetResult>('POST', `/api/projects/${projectId}/assets/generate`, input),
    remove: (assetId: string, force = false) => request<{ ok: boolean }>('DELETE', `/api/assets/${assetId}${query({ force: force ? 1 : undefined })}`),
    tags: (projectId: string) => request<Tag[]>('GET', `/api/projects/${projectId}/tags`),
    upload: async (projectId: string, file: File, options: { kind?: string; tags?: string[]; name?: string; prompt?: string } = {}) => {
      const params = query({
        name: file.name,
        kind: options.kind,
        tags: options.tags?.join(','),
        display_name: options.name,
        prompt: options.prompt,
      });
      const res = await fetch(`/api/projects/${projectId}/assets/upload${params}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? 'UPLOAD_FAILED', data?.error?.message ?? '上传失败');
      return data as Asset & { duplicate: boolean };
    },
  },

  voices: {
    list: (projectId: string) => request<Asset[]>('GET', `/api/projects/${projectId}/voices`),
    create: (
      projectId: string,
      input: { name: string; provider: string; voice_id: string; language?: string; gender?: string; description?: string; sample_asset_id?: string },
    ) => request<Asset>('POST', `/api/projects/${projectId}/voices`, input),
  },

  characters: {
    list: (projectId: string) => request<CharacterSummary[]>('GET', `/api/projects/${projectId}/characters`),
    create: (projectId: string, input: { name: string; description?: string; style_prompt?: string; voice_asset_id?: string | null }) =>
      request<CharacterSummary>('POST', `/api/projects/${projectId}/characters`, input),
    update: (characterId: string, input: { name?: string; description?: string; style_prompt?: string; voice_asset_id?: string | null }) =>
      request<CharacterSummary>('PATCH', `/api/characters/${characterId}`, input),
    remove: (characterId: string) => request<{ ok: boolean }>('DELETE', `/api/characters/${characterId}`),
    setCanonical: (characterId: string, assetId: string) =>
      request<CharacterSummary>('POST', `/api/characters/${characterId}/canonical`, { asset_id: assetId }),
  },

  canvases: {
    list: (projectId: string) => request<(Canvas & { node_count: number })[]>('GET', `/api/projects/${projectId}/canvases`),
    create: (projectId: string, name?: string) => request<Canvas>('POST', `/api/projects/${projectId}/canvases`, { name }),
    graph: (canvasId: string) => request<CanvasGraph>('GET', `/api/canvases/${canvasId}`),
    update: (canvasId: string, input: { name?: string; viewport_json?: string; settings_json?: string }) => request<Canvas>('PATCH', `/api/canvases/${canvasId}`, input),
    remove: (canvasId: string) => request<{ ok: boolean }>('DELETE', `/api/canvases/${canvasId}`),
    createNode: (canvasId: string, input: { type: string; x: number; y: number; w?: number; h?: number; title?: string; data_json?: unknown }) =>
      request<CanvasNode>('POST', `/api/canvases/${canvasId}/nodes`, input),
    moveNodes: (canvasId: string, nodes: { id: string; x: number; y: number }[]) => request<{ ok: boolean }>('PATCH', `/api/canvases/${canvasId}/nodes`, { nodes }),
    updateNode: (nodeId: string, input: Record<string, unknown>) => request<CanvasNode>('PATCH', `/api/nodes/${nodeId}`, input),
    deleteNode: (nodeId: string) => request<{ ok: boolean }>('DELETE', `/api/nodes/${nodeId}`),
    duplicateNode: (nodeId: string) => request<CanvasNode>('POST', `/api/nodes/${nodeId}/duplicate`, {}),
    restoreNode: (canvasId: string, payload: unknown) => request<CanvasNode>('POST', `/api/canvases/${canvasId}/nodes/restore`, payload),
    createGroup: (canvasId: string, payload: { name?: string; color?: string; node_ids: string[] }) =>
      request<{ group: NodeGroup; node_ids: string[] }>('POST', `/api/canvases/${canvasId}/groups`, payload),
    updateGroup: (groupId: string, payload: { name?: string; color?: string; collapsed?: boolean }) =>
      request<NodeGroup>('PATCH', `/api/groups/${groupId}`, payload),
    deleteGroup: (groupId: string) => request<{ ok: boolean }>('DELETE', `/api/groups/${groupId}`),
    connect: (canvasId: string, srcId: string, dstId: string, dstPort: string) =>
      request<{ edge: { id: string }; replaced: number }>('POST', `/api/canvases/${canvasId}/edges`, { src_id: srcId, dst_id: dstId, dst_port: dstPort }),
    disconnect: (edgeId: string) => request<{ ok: boolean }>('DELETE', `/api/edges/${edgeId}`),
    generate: (nodeId: string, input: GenerateNodeInput) =>
      request<{
        task: TaskView;
        tasks: TaskView[];
        batch_id: string | null;
        duplicate: boolean;
        quote: { count: number; eta_sec: number; cost: number; gpu_sec: number };
      }>('POST', `/api/nodes/${nodeId}/generate`, input),
    selectVersion: (nodeId: string, versionId: string) => request<CanvasNode>('POST', `/api/nodes/${nodeId}/select-version`, { version_id: versionId }),
    syncAsset: (nodeId: string) => request<{ asset: Asset; node: CanvasNode; duplicate: boolean }>('POST', `/api/nodes/${nodeId}/sync-asset`, {}),
    splitGrid: (versionId: string, rows: number, cols: number) =>
      request<{ created: Asset[]; rows: number; cols: number; cell_size: { width: number; height: number } }>(
        'POST',
        `/api/node-versions/${versionId}/split-grid`,
        { rows, cols },
      ),
    syncAssets: (canvasId: string, nodeIds?: string[]) =>
      request<{ created: Asset[]; duplicated: number; skipped: { node_id: string; title: string | null; reason: string }[]; total: number }>(
        'POST',
        `/api/canvases/${canvasId}/sync-assets`,
        { node_ids: nodeIds },
      ),
    batch: (canvasId: string, nodeIds: string[], clientRequestId: string, forceStale = false) =>
      request<{ quote: { count: number; eta_sec: number; cost: number; gpu_sec: number; skipped: number }; tasks: TaskView[]; skipped: { node_id: string; reason: string }[] }>(
        'POST',
        `/api/canvases/${canvasId}/batch`,
        { node_ids: nodeIds, client_request_id: clientRequestId, force_stale: forceStale },
      ),
  },

  agent: {
    status: () => request<{ mode: 'llm' | 'rule' }>('GET', '/api/agent/status'),
    chat: (projectId: string, input: { messages: AgentMessage[]; canvas_id?: string | null; node_id?: string | null }) =>
      request<AgentReply>('POST', `/api/projects/${projectId}/agent/chat`, input),
  },

  exports: {
    create: (projectId: string, input: ExportInput) => request<ExportRecord>('POST', `/api/projects/${projectId}/exports`, input),
    list: (projectId: string) => request<ExportRecord[]>('GET', `/api/projects/${projectId}/exports`),
    remove: (exportId: string, projectId: string) => request<{ ok: boolean }>('DELETE', `/api/exports/${exportId}${query({ project_id: projectId })}`),
  },

  settings: {
    get: () => request<AppSettings>('GET', '/api/settings'),
    update: (patch: Partial<AppSettings>) => request<AppSettings>('PATCH', '/api/settings', patch),
  },

  models: {
    list: () => request<ModelsResponse>('GET', '/api/models'),
    saveConfig: (patch: Partial<PublicModelConfig> & { cloud_api_key?: string }) => request<ModelsResponse>('POST', '/api/models/config', patch),
    test: (channel: 'comfy' | 'cloud') => request<{ ok: boolean; message: string; latency_ms: number; detail?: string }>('POST', '/api/models/test', { channel }),
    preflight: (modelKey: string) =>
      request<{ model_key: string; mode: 'real' | 'demo'; adapter: string | null; reason: string | null }>(
        'GET',
        `/api/models/preflight?model_key=${encodeURIComponent(modelKey)}`,
      ),
  },

  diagnostics: {
    logs: (lines = 200) => request<{ lines: string[]; files: { name: string; size: number }[]; log_dir: string }>('GET', `/api/diagnostics/logs${query({ lines })}`),
    bundle: () => request<{ name: string; size: number; url: string }>('POST', '/api/diagnostics/bundle', {}),
  },
};

export type SseEvent =
  | { type: 'task'; project_id: string | null; task_id: string }
  | { type: 'shot'; project_id: string; chapter_id: string; shot_id: string }
  | { type: 'node'; project_id: string; canvas_id: string; node_id: string }
  | { type: 'asset'; project_id: string; asset_id: string }
  | { type: 'project'; project_id: string }
  | { type: 'toast'; project_id: string | null; message: string; tone: 'ok' | 'warn' | 'err' | 'info' };

export function openTaskStream(onEvent: (event: SseEvent) => void): () => void {
  let source: EventSource | null = null;
  let closed = false;
  let retry = 0;

  const connect = () => {
    if (closed) return;
    source = new EventSource('/api/tasks/stream');
    source.addEventListener('open', () => {
      retry = 0;
    });
    source.addEventListener('message', (event) => {
      try {
        onEvent(JSON.parse((event as MessageEvent).data) as SseEvent);
      } catch {
        /* ignore malformed event */
      }
    });
    source.addEventListener('error', () => {
      source?.close();
      source = null;
      if (closed) return;
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 600 * retry);
    });
  };
  connect();
  return () => {
    closed = true;
    source?.close();
  };
}
