/**
 * AIGC管理工具 · 共享数据契约
 * server 与 client 共用同一份类型，字段命名与 docs/schema.sql 完全一致（snake_case）。
 * 原则：库只存指针，二进制落盘；引用是活的，快照是冻的；时间戳统一 UTC 毫秒。
 */

export type ID = string;
export type Millis = number;

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:3' | '3:4';
export type GenMode = 't2v' | 'first_frame' | 'first_last' | 'reference';
export type ShotStatus = 'draft' | 'queued' | 'generating' | 'generated' | 'failed' | 'final';
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'interrupted';
export type TaskErrorCode = 'PARAM' | 'MODERATION' | 'NETWORK' | 'QUOTA';
export type NodeType = 'text' | 'image' | 'video' | 'note' | 'upscale' | 'inpaint' | 'extract';
export type NodeStatus = 'idle' | 'queued' | 'running' | 'done' | 'failed' | 'stale';
export type AssetKind = 'image' | 'video' | 'audio' | 'frame' | 'text';
export type AssetCategory = 'character' | 'scene' | 'prop' | 'style' | 'voice' | 'other';
export type Channel = 'local' | 'cloud';
export type ModelKind = 'image' | 'video' | 'llm' | 'tts';
export type ModelStatus = 'ready' | 'demo' | 'not_installed' | 'needs_key';
export type ViewKind = 'table' | 'board';

/* ───────────────────────── 项目 ───────────────────────── */

export interface Project {
  id: ID;
  name: string;
  description: string;
  cover_path: string | null;
  style_preset: string | null;
  genre: string;
  aspect_ratio: AspectRatio;
  default_image_model: string;
  default_video_model: string;
  default_video_mode: GenMode;
  default_duration_sec: number;
  root_path: string;
  last_view_json: string | null;
  last_opened_at: Millis | null;
  created_at: Millis;
  updated_at: Millis;
}

export interface ProjectStats {
  chapter_count: number;
  shot_count: number;
  generated_count: number;
  final_count: number;
  asset_count: number;
  canvas_count: number;
  duration_sec: number;
  storage_bytes: number;
}

export interface ProjectSummary extends Project {
  stats: ProjectStats;
  last_chapter_id: ID | null;
  last_chapter_title: string | null;
  last_shot_id: ID | null;
  last_shot_no: number | null;
  cover_asset_id: ID | null;
}

/* ───────────────────────── 素材 ───────────────────────── */

export interface Asset {
  id: ID;
  project_id: ID;
  kind: AssetKind;
  name: string;
  file_path: string;
  thumb_path: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  file_size: number | null;
  content_hash: string | null;
  source: 'imported' | 'generated' | 'canvas' | 'screenshot';
  category: AssetCategory | null;
  role: string | null;
  character_id: ID | null;
  is_canonical: number;
  prompt: string | null;
  negative_prompt: string | null;
  model_key: string | null;
  params_json: string | null;
  parent_asset_id: ID | null;
  status: 'active' | 'deleted';
  created_at: Millis;
  updated_at: Millis;
  tags?: Tag[];
  /** 被多少个分镜引用（列表接口按 shot_asset_ref 统计） */
  usage_count?: number;
  /** 被多少个画布节点引用 */
  canvas_count?: number;
}

export interface Tag {
  id: ID;
  project_id: ID;
  name: string;
  color: string | null;
}

export interface Character {
  id: ID;
  project_id: ID;
  name: string;
  description: string;
  style_prompt: string | null;
  canonical_asset_id: ID | null;
  voice_asset_id: ID | null;
  created_at: Millis;
  updated_at: Millis;
}

export interface CharacterSummary extends Character {
  asset_count: number;
  canonical_asset: Asset | null;
  voice_asset: Asset | null;
}

export interface AssetUsage {
  shot_id: ID;
  shot_no: number;
  chapter_id: ID;
  chapter_no: number;
  role: string;
  chapter_title: string | null;
}

export interface GenerateAssetInput {
  name?: string;
  prompt: string;
  negative_prompt?: string;
  category: AssetCategory;
  role?: string;
  ratio?: AspectRatio;
  count?: number;
  model_key?: string;
  style_id?: string | null;
  character_id?: string | null;
  use_reference?: boolean;
  reference_asset_ids?: string[];
  tags?: string[];
  client_request_id?: string;
}

export interface GenerateAssetResult {
  tasks: { task_id: string; asset_id: string }[];
  count: number;
  name: string;
  model_key: string;
}

/** 资产由哪个画布节点产物入库而来 */
export interface AssetLineageSource {
  canvas_id: ID;
  canvas_name: string;
  node_id: ID;
  node_type: string;
  node_title: string | null;
  version_id: ID;
  created_at: Millis;
}

/** 画布上引用了某个资产的节点 */
export interface AssetLineageNode {
  canvas_id: ID;
  canvas_name: string;
  node_id: ID;
  node_type: string;
  node_title: string | null;
}

export interface AssetLineageRef {
  id: ID;
  name: string;
  kind: Asset['kind'];
  category: string | null;
  thumb_path: string | null;
  file_path: string;
}

/** 资产血缘：谁生了我、我生了谁、哪些节点引用我 */
export interface AssetLineage {
  source: AssetLineageSource | null;
  parents: AssetLineageRef[];
  children: AssetLineageRef[];
  canvas_nodes: AssetLineageNode[];
}

export interface AssetDetail extends Asset {
  usage: AssetUsage[];
  versions_count: number;
  lineage: AssetLineage;
}

/** 跨项目资产库：一个项目一组 */
export interface AssetLibraryGroup {
  project_id: ID;
  project_name: string;
  assets: Asset[];
  updated_at: Millis;
  counts: { total: number; by_kind: Record<string, number> };
}

export interface AssetLibrary {
  groups: AssetLibraryGroup[];
  total: number;
}

/* ───────────────────────── 剧集 / 分镜 ───────────────────────── */

export interface Chapter {
  id: ID;
  project_id: ID;
  no: number;
  title: string | null;
  content_text: string;
  order_index: number;
  status: 'draft' | 'writing' | 'done';
  created_at: Millis;
  updated_at: Millis;
}

export interface Shot {
  id: ID;
  chapter_id: ID;
  no: number;
  scene_name: string | null;
  dialogue: string | null;
  prompt: string;
  negative_prompt: string | null;
  gen_mode: GenMode;
  duration_sec: number;
  aspect_ratio: AspectRatio;
  model_key: string | null;
  camera_json: string | null;
  first_frame_asset_id: ID | null;
  last_frame_asset_id: ID | null;
  selected_version_id: ID | null;
  status: ShotStatus;
  order_index: number;
  created_at: Millis;
  updated_at: Millis;
}

export interface ShotVersion {
  id: ID;
  shot_id: ID;
  video_path: string | null;
  poster_path: string | null;
  thumb_path: string | null;
  params_json: string;
  model_key: string | null;
  seed: number | null;
  duration_sec: number | null;
  cost_amount: number | null;
  is_favorite: number;
  created_at: Millis;
}

export interface ShotRef {
  shot_id: ID;
  asset_id: ID;
  role: 'character' | 'scene' | 'prop' | 'frame' | string;
}

export interface ShotWithVersions extends Shot {
  versions: ShotVersion[];
  refs: (Asset & { role: string })[];
  first_frame: Asset | null;
  last_frame: Asset | null;
  active_task: Task | null;
}

export interface ChapterDetail extends Chapter {
  shots: ShotWithVersions[];
}

export interface ChapterListItem extends Chapter {
  shot_count: number;
  generated_count: number;
  failed_count: number;
}

export interface GenerateQuote {
  count: number;
  total_seconds: number;
  eta_sec: number;
  cost: number;
  gpu_sec: number;
  skipped: number;
  tasks?: TaskView[];
}

export interface ShotGenerateResult {
  task: TaskView;
  duplicate: boolean;
  quote: GenerateQuote;
}

export interface CameraSpec {
  move: 'static' | 'push_in' | 'pull_out' | 'pan_left' | 'pan_right' | 'tilt_up' | 'tilt_down' | 'orbit';
  speed: number;
}

/* ───────────────────────── 画布 ───────────────────────── */

export interface Canvas {
  id: ID;
  project_id: ID;
  name: string;
  kind: 'personal' | 'project';
  viewport_json: string | null;
  settings_json: string | null;
  created_at: Millis;
  updated_at: Millis;
}

export interface CanvasNode {
  id: ID;
  canvas_id: ID;
  type: NodeType;
  x: number;
  y: number;
  w: number | null;
  h: number | null;
  z: number;
  title: string | null;
  data_json: string;
  status: NodeStatus;
  group_id: ID | null;
  locked: number;
  created_at: Millis;
  updated_at: Millis;
  versions?: NodeVersion[];
  selected_version?: NodeVersion | null;
  /** 当前选中版本所属多图组里的全部图片（组内多于 1 张时按网格渲染） */
  batch_versions?: NodeVersion[];
  active_task?: Task | null;
  asset?: Asset | null;
}

export interface CanvasEdge {
  id: ID;
  canvas_id: ID;
  src_id: ID;
  src_port: string;
  dst_id: ID;
  dst_port: string;
  created_at: Millis;
}

export interface NodeGroup {
  id: ID;
  canvas_id: ID;
  name: string | null;
  color: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  collapsed: number;
}

export interface NodeVersion {
  id: ID;
  node_id: ID;
  kind: 'image' | 'video';
  file_path: string;
  thumb_path: string | null;
  params_json: string | null;
  asset_id: ID | null;
  /** 同一次生成的多张图共享同一个 batch_id（多图组） */
  batch_id: string | null;
  selected: number;
  created_at: Millis;
}

export interface CanvasGraph {
  canvas: Canvas;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups: NodeGroup[];
}

/** 节点 data_json 的可读结构（存在 data_json 里） */
export interface NodeData {
  prompt?: string;
  negative_prompt?: string;
  mode?: 'upload' | 'generate';
  text?: string;
  params?: Record<string, unknown>;
  source?: string;
  asset_id?: string;
  /** 衍生来源资产：本节点产物入库时记为 asset.parent_asset_id */
  source_asset_id?: string;
  /** 多图组：一次生成几张（1–4，仅图片节点生效） */
  count?: number;
  duration_sec?: number;
  ratio?: AspectRatio;
  model_key?: string;
  seed?: number | null;
  upscale?: number;
  extract_at?: 'first' | 'last';
  inpaint_notes?: string;
  collapsed?: boolean;
  color?: string;
}

/* ───────────────────────── 任务 ───────────────────────── */

export interface Task {
  id: ID;
  project_id: ID | null;
  type: 'image_gen' | 'video_gen' | 'upscale' | 'inpaint' | 'extract' | 'compose' | 'llm';
  target_type: 'shot' | 'node' | 'asset' | 'chapter' | 'project';
  target_id: ID;
  params_json: string;
  client_request_id: string | null;
  status: TaskStatus;
  progress: number;
  stage: string | null;
  error_code: TaskErrorCode | null;
  error_msg: string | null;
  attempt: number;
  max_attempt: number;
  created_at: Millis;
  started_at: Millis | null;
  finished_at: Millis | null;
}

export interface TaskView extends Task {
  target_label: string;
  project_name: string;
  thumb_path: string | null;
  eta_sec: number;
  target_chapter_id?: string | null;
  target_canvas_id?: string | null;
}

export interface TaskCounts {
  running: number;
  queued: number;
  failed: number;
  done: number;
}

/* ───────────────────────── 模型 / 设置 ───────────────────────── */

export interface ModelSpec {
  key: string;
  name: string;
  vendor: string;
  kind: ModelKind;
  channel: Channel;
  status: ModelStatus;
  size_gb: number | null;
  vram_gb: number | null;
  duration: [number, number] | null;
  ratios: AspectRatio[];
  eta_sec: number;
  price_per_sec: number | null;
  note: string;
  supports: string[];
}

export interface StylePreset {
  id: string;
  name: string;
  description: string;
  gradient: [string, string, string];
  prompt_suffix: string;
}

export interface AppSettings {
  theme: 'dark' | 'midnight';
  concurrency_video: number;
  concurrency_image: number;
  auto_save: boolean;
  reduce_motion: boolean;
  sidebar_collapsed: boolean;
  sidebar_width: number;
  demo_engine: boolean;
  default_aspect: AspectRatio;
  last_project_id: string | null;
}

export interface PublicModelConfig {
  comfy_url: string;
  comfy_enabled: boolean;
  comfy_workflow: string;
  cloud_provider: 'ark' | 'openai';
  cloud_base_url: string;
  cloud_enabled: boolean;
  cloud_image_model: string;
  cloud_video_model: string;
  cloud_chat_model: string;
  cloud_api_key_set: boolean;
  /** Tai CLI 通道（本机命令行出图） */
  tai_enabled: boolean;
  tai_command: string;
}

/* ───────────────────────── 画布 Agent ───────────────────────── */

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Agent 产出的可执行动作，由前端用现有画布 API 执行 */
export type AgentAction =
  | { type: 'create_node'; node_type: 'text' | 'image' | 'video'; title?: string; prompt?: string; count?: number }
  | { type: 'generate'; node_title?: string; node_id?: string; count?: number }
  | { type: 'update_prompt'; node_title?: string; node_id?: string; prompt: string }
  | { type: 'connect'; from_title?: string; to_title?: string; port?: string }
  | { type: 'delete_node'; node_title?: string; node_id?: string }
  | { type: 'sync_assets' }
  | { type: 'auto_layout' }
  | { type: 'open_node'; node_title?: string; node_id?: string };

export interface AgentReply {
  reply: string;
  actions: AgentAction[];
  mode: 'llm' | 'rule';
  error?: string;
}

export interface ModelsResponse {
  models: ModelSpec[];
  config: PublicModelConfig;
}

export interface AppBootstrap {
  app: {
    name: string;
    version: string;
    data_dir: string;
    node_version: string;
    started_at: Millis;
  };
  projects: ProjectSummary[];
  settings: AppSettings;
  models: ModelSpec[];
  styles: StylePreset[];
  task_counts: TaskCounts;
}

/* ───────────────────────── 请求 / 响应 ───────────────────────── */

export interface CreateProjectInput {
  name: string;
  description?: string;
  genre?: string;
  style_preset?: string;
  aspect_ratio?: AspectRatio;
  template?: 'blank' | 'demo' | 'novel';
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  genre?: string;
  style_preset?: string;
  aspect_ratio?: AspectRatio;
  default_image_model?: string;
  default_video_model?: string;
  default_video_mode?: GenMode;
  default_duration_sec?: number;
  last_view_json?: string;
  last_opened_at?: number;
}

export interface GenerateShotInput {
  client_request_id: string;
  model_key?: string;
  gen_mode?: GenMode;
  duration_sec?: number;
  aspect_ratio?: AspectRatio;
  seed?: number | null;
  prompt?: string;
  negative_prompt?: string;
  channel?: Channel;
  first_frame_version_id?: string;
}

export interface BatchGenerateInput {
  client_request_id: string;
  shot_ids: ID[];
  skip_generated?: boolean;
  retry_failed_only?: boolean;
}

export interface GenerateNodeInput {
  client_request_id: string;
  model_key?: string;
  seed?: number | null;
  prompt?: string;
  ratio?: AspectRatio;
  count?: number;
}

export interface CreateShotInput {
  scene_name?: string;
  dialogue?: string;
  prompt?: string;
  gen_mode?: GenMode;
  duration_sec?: number;
  aspect_ratio?: AspectRatio;
  model_key?: string;
}

export interface SplitScriptInput {
  mode: 'line' | 'sentence' | 'paragraph' | 'duration';
  target_seconds?: number;
  replace_existing?: boolean;
}

export interface ExportInput {
  items: ('animatic' | 'csv' | 'srt' | 'lines' | 'manifest' | 'html' | 'zip')[];
  chapter_ids?: ID[];
  subtitle_burn?: boolean;
}

export interface ExportRecord {
  id: ID;
  project_id: ID;
  label: string;
  path: string;
  folder_path: string | null;
  video_path: string | null;
  file_size: number;
  created_at: Millis;
  items: string[];
}

export interface ImportAssetInput {
  name: string;
  kind: AssetKind;
  filename: string;
  data_base64: string;
  tags?: string[];
  prompt?: string;
}

export interface StructureInsight {
  chars: number;
  lines: number;
  paragraphs: number;
  scenes: number;
  dialogues: number;
  est_shots: number;
  est_duration_sec: number;
  hook_score: number;
  reversal_score: number;
  pacing_score: number;
  notes: { level: 'ok' | 'warn' | 'bad'; text: string }[];
}

export interface ApiErrorBody {
  error: { code: string; message: string; field?: string; detail?: unknown };
}
