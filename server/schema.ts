/**
 * 统一 DDL（与 docs/schema.sql 保持一致）
 * 设计原则见 docs/ARCHITECTURE.md：
 *  1. 库只存指针，二进制落盘
 *  2. 引用是活的，快照是冻的
 *  3. 状态只存结果，过程交给 task 表
 *  4. 排序用整数，重排整段重写
 *  5. 一切时间戳为 UTC 毫秒
 */
export const SCHEMA_VERSION = 1;

export const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_migration (
  version    INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

-- ───────────────────────── 项目 ─────────────────────────
CREATE TABLE IF NOT EXISTS project (
  id                   TEXT PRIMARY KEY,
  name                 TEXT NOT NULL,
  description          TEXT NOT NULL DEFAULT '',
  cover_path           TEXT,
  style_preset         TEXT,
  genre                TEXT NOT NULL DEFAULT '都市',
  aspect_ratio         TEXT NOT NULL DEFAULT '16:9',
  default_image_model  TEXT,
  default_video_model  TEXT,
  default_video_mode   TEXT NOT NULL DEFAULT 'first_frame',
  default_duration_sec INTEGER NOT NULL DEFAULT 5,
  root_path            TEXT NOT NULL DEFAULT '',
  last_view_json       TEXT,
  last_opened_at       INTEGER,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

-- ───────────────────────── 角色 ─────────────────────────
CREATE TABLE IF NOT EXISTS character (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  style_prompt       TEXT,
  canonical_asset_id TEXT,
  voice_asset_id     TEXT,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_character_project ON character(project_id, created_at);

-- ───────────────────────── 素材 ─────────────────────────
CREATE TABLE IF NOT EXISTS asset (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,
  name            TEXT NOT NULL,
  file_path       TEXT NOT NULL,
  thumb_path      TEXT,
  width           INTEGER,
  height          INTEGER,
  duration_ms     INTEGER,
  file_size       INTEGER,
  content_hash    TEXT,
  source          TEXT NOT NULL DEFAULT 'imported',
  category        TEXT,
  role            TEXT,
  character_id    TEXT REFERENCES character(id) ON DELETE SET NULL,
  is_canonical    INTEGER NOT NULL DEFAULT 0,
  prompt          TEXT,
  negative_prompt TEXT,
  model_key       TEXT,
  params_json     TEXT,
  parent_asset_id TEXT REFERENCES asset(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_project ON asset(project_id, status, kind);
CREATE INDEX IF NOT EXISTS idx_asset_hash    ON asset(project_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_asset_parent  ON asset(parent_asset_id);

CREATE TABLE IF NOT EXISTS tag (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  color      TEXT,
  UNIQUE(project_id, name)
);
CREATE TABLE IF NOT EXISTS asset_tag (
  asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  tag_id   TEXT NOT NULL REFERENCES tag(id)   ON DELETE CASCADE,
  PRIMARY KEY (asset_id, tag_id)
);

-- ───────────────────────── 剧集 ─────────────────────────
CREATE TABLE IF NOT EXISTS chapter (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  no           INTEGER NOT NULL,
  title        TEXT,
  content_text TEXT NOT NULL DEFAULT '',
  order_index  INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'draft',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE(project_id, no)
);
CREATE INDEX IF NOT EXISTS idx_chapter_order ON chapter(project_id, order_index);

-- ───────────────────────── 分镜 ─────────────────────────
CREATE TABLE IF NOT EXISTS shot (
  id                   TEXT PRIMARY KEY,
  chapter_id           TEXT NOT NULL REFERENCES chapter(id) ON DELETE CASCADE,
  no                   INTEGER NOT NULL,
  scene_name           TEXT,
  dialogue             TEXT,
  prompt               TEXT NOT NULL DEFAULT '',
  negative_prompt      TEXT,
  gen_mode             TEXT NOT NULL DEFAULT 'first_frame',
  duration_sec         INTEGER NOT NULL DEFAULT 5,
  aspect_ratio         TEXT NOT NULL DEFAULT '16:9',
  model_key            TEXT,
  camera_json          TEXT,
  first_frame_asset_id TEXT REFERENCES asset(id) ON DELETE SET NULL,
  last_frame_asset_id  TEXT REFERENCES asset(id) ON DELETE SET NULL,
  selected_version_id  TEXT,
  status               TEXT NOT NULL DEFAULT 'draft',
  order_index          INTEGER NOT NULL,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  UNIQUE(chapter_id, no)
);
CREATE INDEX IF NOT EXISTS idx_shot_order  ON shot(chapter_id, order_index);
CREATE INDEX IF NOT EXISTS idx_shot_status ON shot(status);

CREATE TABLE IF NOT EXISTS shot_version (
  id           TEXT PRIMARY KEY,
  shot_id      TEXT NOT NULL REFERENCES shot(id) ON DELETE CASCADE,
  video_path   TEXT,
  poster_path  TEXT,
  thumb_path   TEXT,
  params_json  TEXT NOT NULL,
  model_key    TEXT,
  seed         INTEGER,
  duration_sec INTEGER,
  cost_amount  REAL,
  is_favorite  INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shotver_shot ON shot_version(shot_id, created_at);

CREATE TABLE IF NOT EXISTS shot_asset_ref (
  shot_id  TEXT NOT NULL REFERENCES shot(id)  ON DELETE CASCADE,
  asset_id TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  role     TEXT NOT NULL,
  PRIMARY KEY (shot_id, asset_id, role)
);
CREATE INDEX IF NOT EXISTS idx_shotref_asset ON shot_asset_ref(asset_id);

-- ───────────────────────── 画布 ─────────────────────────
CREATE TABLE IF NOT EXISTS canvas (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  name          TEXT NOT NULL DEFAULT '未命名画布',
  kind          TEXT NOT NULL DEFAULT 'project',
  viewport_json TEXT,
  settings_json TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canvas_project ON canvas(project_id, created_at);

CREATE TABLE IF NOT EXISTS node_group (
  id        TEXT PRIMARY KEY,
  canvas_id TEXT NOT NULL REFERENCES canvas(id) ON DELETE CASCADE,
  name      TEXT,
  color     TEXT,
  x REAL, y REAL, w REAL, h REAL,
  collapsed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS node (
  id         TEXT PRIMARY KEY,
  canvas_id  TEXT NOT NULL REFERENCES canvas(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  w REAL, h REAL,
  z INTEGER NOT NULL DEFAULT 0,
  title      TEXT,
  data_json  TEXT NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'idle',
  group_id   TEXT REFERENCES node_group(id) ON DELETE SET NULL,
  locked     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_node_canvas ON node(canvas_id);
CREATE INDEX IF NOT EXISTS idx_node_status ON node(status);

CREATE TABLE IF NOT EXISTS edge (
  id        TEXT PRIMARY KEY,
  canvas_id TEXT NOT NULL REFERENCES canvas(id) ON DELETE CASCADE,
  src_id    TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  src_port  TEXT NOT NULL DEFAULT 'out',
  dst_id    TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  dst_port  TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_edge_canvas ON edge(canvas_id);

CREATE TABLE IF NOT EXISTS node_version (
  id         TEXT PRIMARY KEY,
  node_id    TEXT NOT NULL REFERENCES node(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  file_path  TEXT NOT NULL,
  thumb_path TEXT,
  params_json TEXT,
  asset_id   TEXT REFERENCES asset(id) ON DELETE SET NULL,
  batch_id   TEXT,
  selected   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_nodever_node ON node_version(node_id, created_at);
-- idx_nodever_batch 在 db.ts 的补列迁移之后创建（旧库没有 batch_id 列时不能先建索引）

-- ───────────────────────── 任务 ─────────────────────────
CREATE TABLE IF NOT EXISTS task (
  id                TEXT PRIMARY KEY,
  project_id        TEXT REFERENCES project(id) ON DELETE CASCADE,
  type              TEXT NOT NULL,
  target_type       TEXT NOT NULL,
  target_id         TEXT NOT NULL,
  params_json       TEXT NOT NULL,
  client_request_id TEXT UNIQUE,
  status            TEXT NOT NULL DEFAULT 'queued',
  progress          REAL NOT NULL DEFAULT 0,
  stage             TEXT,
  error_code        TEXT,
  error_msg         TEXT,
  attempt           INTEGER NOT NULL DEFAULT 0,
  max_attempt       INTEGER NOT NULL DEFAULT 3,
  created_at        INTEGER NOT NULL,
  started_at        INTEGER,
  finished_at       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_task_status ON task(status, created_at);
CREATE INDEX IF NOT EXISTS idx_task_target ON task(target_type, target_id);

-- ───────────────────────── 交付记录 ─────────────────────────
CREATE TABLE IF NOT EXISTS delivery (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  path       TEXT NOT NULL,
  folder_path TEXT,
  video_path TEXT,
  file_size  INTEGER NOT NULL DEFAULT 0,
  items      TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delivery_project ON delivery(project_id, created_at);

-- ───────────────────────── 配置 ─────────────────────────
CREATE TABLE IF NOT EXISTS setting (
  scope      TEXT NOT NULL,
  scope_id   TEXT NOT NULL DEFAULT '',
  key        TEXT NOT NULL,
  value_json TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, scope_id, key)
);
`;
