# API 参考 · 叙光 Studio

所有接口都以 `/api` 开头，返回 JSON。错误统一为：

```json
{ "error": { "code": "BAD_REQUEST", "message": "提示词不能为空", "field": "prompt" } }
```

常用状态码：`400` 参数错误、`404` 不存在、`409` 冲突（任务进行中 / 素材被引用 / 项目占用）、`500` 内部错误。
写操作会自动记录到 `data/logs/app-*.log`。时间戳均为 UTC 毫秒。

---

## 系统

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 存活检查，返回版本、项目数、数据目录 |
| GET | `/api/bootstrap` | 启动数据：app 信息、项目摘要、设置、模型清单、画风、任务计数 |
| GET | `/api/tasks/stream` | SSE 长连接，事件见下文 |
| GET | `/api/tasks?project_id&status&limit` | 跨项目任务列表（`TaskView` 含目标标题、缩略图、预计耗时） |
| GET | `/api/tasks/counts?project_id` | `{running, queued, failed, done}` |
| GET | `/api/tasks/:taskId?project_id` | 单任务 |
| POST | `/api/tasks/:taskId/cancel?project_id` | 取消（running 或 queued） |
| POST | `/api/tasks/:taskId/retry?project_id` | 重试（复用参数快照，不重复计费） |
| POST | `/api/tasks/clear-completed?project_id` | 清理 done / failed / canceled / interrupted |
| GET | `/api/settings` | app 设置 |
| PATCH | `/api/settings` | 部分更新（并发、自动保存、侧栏状态等） |
| GET | `/api/diagnostics/logs?lines=200` | 最近日志行 + 日志文件 |
| POST | `/api/diagnostics/bundle` | 生成诊断包 zip（设置 + project.json + 数据库快照 + 日志） |
| GET | `/api/diagnostics/download/:name` | 下载诊断包 |

### SSE 事件

```ts
type BusEvent =
  | { type: 'task'; project_id: string | null; task_id: string }
  | { type: 'shot'; project_id: string; chapter_id: string; shot_id: string }
  | { type: 'node'; project_id: string; canvas_id: string; node_id: string }
  | { type: 'asset'; project_id: string; asset_id: string }
  | { type: 'project'; project_id: string }
  | { type: 'toast'; message: string; tone: 'ok' | 'warn' | 'err' | 'info' };
```

客户端收到后做法：`task` → 重拉任务列表；`shot/node` → 对应页面失效重拉；`toast` → 弹出提示。

---

## 模型接入

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/models` | `{models, config}`；按配置动态标记 ready；config 不含明文 Key，仅 `cloud_api_key_set` |
| POST | `/api/models/config` | 保存 ComfyUI / 云端通道；`cloud_api_key` 省略则保留旧值，传空串清除 |
| POST | `/api/models/test` | `{channel: 'comfy' \| 'cloud'}` 连通性测试，返回 `{ok, message, latency_ms}` |
| GET | `/api/models/preflight?model_key=` | `{mode: 'real' \| 'demo', adapter, reason}`，生成前预检 |

配置保存在 `data/models.json`（POSIX 下 0600），不进入项目目录、不随导出传播。

ComfyUI 工作流模板为 API 格式 JSON，支持占位符：`{{prompt}} {{negative}} {{seed}} {{width}} {{height}} {{duration}} {{ratio}}`。服务端流程：`POST /prompt` → 轮询 `GET /history/:id` → `GET /view` 下载。

云端通道支持 `cloud_provider: 'ark'`（方舟 `/images/generations`、`/contents/generations/tasks`）与 `'openai'`（`/images/generations`、`/videos/generations` + 轮询）。

---
## 项目 / 剧集

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects` | 项目摘要列表（含统计、上次位置、封面） |
| POST | `/api/projects` | 创建：`{name, description?, genre?, style_preset?, aspect_ratio?, template?: 'blank'\|'demo'}` |
| GET | `/api/projects/:id` | 单个项目摘要 |
| PATCH | `/api/projects/:id` | 更新名称 / 简介 / 画风 / 比例 / 默认模型 / 默认模式 / 时长 |
| POST | `/api/projects/:id/open` | 记录 `last_opened_at` 与 `last_view_json` |
| DELETE | `/api/projects/:id` | 标记删除并立即隐藏；下次启动把文件夹移入 `data/trash/` |
| GET | `/api/projects/:id/chapters` | 剧集列表 + 分镜统计 |
| POST | `/api/projects/:id/chapters` | 新建一集 |
| GET | `/api/chapters/:chapterId` | 剧集详情 + 分镜 |
| PATCH | `/api/chapters/:chapterId` | 标题 / 正文 / 状态 / 序号 |
| DELETE | `/api/chapters/:chapterId` | 删除剧集（级联分镜与渲染目录） |
| GET | `/api/projects/:id/insights?chapter_id` | 结构体检：钩子/反转/节奏评分、预估分镜与时长、建议 |
| POST | `/api/chapters/:chapterId/split` | 拆分：`{mode: 'line'\|'sentence'\|'paragraph'\|'duration', target_seconds?, replace_existing?}` |

`mode: 'duration'` 时按 `target_seconds` 聚合句子。

---

## 分镜

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/chapters/:chapterId/shots` | `ShotWithVersions[]`（版本、引用资产、首尾帧、进行中任务） |

| POST | `/api/chapters/:chapterId/shots/restore` | 按快照恢复分镜（含版本 / 资产引用），撤销删除用 |
| PATCH | `/api/shots/:shotId` | 更新场景/台词/提示词/模式/时长/比例/模型/首尾帧/状态；支持 `ref_ids` |
| DELETE | `/api/shots/:shotId` | 删除分镜与渲染目录 |
| POST | `/api/shots/:shotId/duplicate` | 复制分镜（版本不复制） |
| POST | `/api/chapters/:chapterId/reorder` | `{shot_ids: string[]}`，整段重写序号 |
| POST | `/api/chapters/:chapterId/renumber` | 按当前顺序重排为 1..N |
| GET | `/api/shots/:shotId/versions` | 版本列表 |
| PATCH | `/api/shots/:shotId/versions/:versionId` | `{is_favorite?, select?}` |
| DELETE | `/api/shots/:shotId/versions/:versionId` | 删除版本文件与记录；自动补选 |
| POST | `/api/shots/:shotId/versions/:versionId/sync-asset` | 版本加入资产库 |
| POST | `/api/shots/:shotId/generate` | 提交生成（见下） |
| POST | `/api/shots/:shotId/generate-image` | 分镜先出图（静帧）：`{client_request_id, prompt?, model_key?, aspect_ratio?, seed?}` |
| POST | `/api/chapters/:chapterId/quote` | 报价：`{shot_ids?}` → `{count,total_seconds,eta_sec,cost,gpu_sec}` |
| POST | `/api/chapters/:chapterId/generate` | 批量生成（见下） |

### 生成单个分镜

```http
POST /api/shots/:shotId/generate
{
  "client_request_id": "uuid",       // 必填，幂等键
  "model_key": "demo-vid",
  "gen_mode": "t2v | first_frame | first_last | reference",
  "duration_sec": 5,
  "aspect_ratio": "16:9",
  "seed": 88213,                      // 可空
  "prompt": "覆盖提示词，可省略",
  "first_frame_version_id": "ver_xxx" // 可选：用该分镜的静帧版本作首帧（图生视频）
}
→ 200
{
  "task": TaskView,
  "duplicate": false,
  "quote": { "count": 1, "total_seconds": 5, "eta_sec": 12, "cost": 0, "gpu_sec": 5 }
}
```

校验：首帧模式必须有首帧；首尾帧模式需要两帧且比例一致；全能参考模式至少引用一个资产；提示词不能为空。正在生成中返回 `409 TASK_RUNNING`。

传入 `first_frame_version_id` 时，服务端读取该版本文件作为首帧并强制 `first_frame` 模式，用于「先出图、确认后再图生视频」。

### 批量生成

```http
POST /api/chapters/:chapterId/generate
{
  "client_request_id": "uuid",
  "shot_ids": ["..."],        // 可省略 = 本集全部
  "skip_generated": true,
  "retry_failed_only": false
}
→ { "quote": {...}, "tasks": TaskView[], "skipped": [{ "shot_id": "...", "reason": "..." }] }
```

按顺序入队；命中相同参数且 5 分钟内的任务会复用。

---

## 资产

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/tags` | 标签列表 |
| GET | `/api/projects/:id/assets?kind&q&tag&category&character_id` | 资产列表（含 tags / 分类 / 角色绑定 / 标准参考） |
| POST | `/api/projects/:id/assets/upload?name&kind&tags&display_name&prompt` | **raw body** 上传文件；按 hash 去重 |
| GET | `/api/assets/:assetId` | 详情：标签、被引用分镜、画布版本数 |
| POST | `/api/projects/:id/assets/generate` | AI 生成资产：`{name,prompt,negative_prompt,category,role,ratio,count,model_key,character_id,use_reference,client_request_id}`，返回任务与预分配 asset_id |
| PATCH | `/api/assets/:assetId` | 名称 / 提示词 / 标签数组 / `category` / `role` / `character_id` / `is_canonical` |
| DELETE | `/api/assets/:assetId?force=1` | 软删；被引用时 409 并返回 usage，需 `force=1` |
| GET | `/api/projects/:id/characters` | 角色列表：含资产数、标准参考缩略图 |
| POST | `/api/projects/:id/characters` | `{name,description?,style_prompt?}` 新建角色 |
| PATCH | `/api/characters/:characterId` | 角色名 / 描述 / 风格词 / `voice_asset_id`（绑定主音色） |
| DELETE | `/api/characters/:characterId` | 删除角色，解绑资产 |
| POST | `/api/characters/:characterId/canonical` | `{asset_id}` 设为该角色标准参考（定妆照） |
| GET | `/api/projects/:id/voices` | TTS 音色资产列表（含 tags / provider / voice_id） |
| POST | `/api/projects/:id/voices` | 新建音色：`{name,provider,voice_id,language,gender,description,sample_asset_id?}` |

上传示例：

```js
await fetch(`/api/projects/${pid}/assets/upload?name=${encodeURIComponent(file.name)}`, {
  method: 'POST',
  headers: { 'Content-Type': file.type || 'application/octet-stream' },
  body: file,
});
```


图片会生成 JPG 缩略图与尺寸；视频会探测时长 / 分辨率并抽帧生成缩略图。

---

## 画布

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/projects/:id/canvases` | 画布列表 + 节点数 |
| POST | `/api/projects/:id/canvases` | 新建画布 |
| GET | `/api/canvases/:canvasId` | 图：`{canvas, nodes, edges, groups}`，节点含版本、选中版本、进行中任务、关联资产 |
| PATCH | `/api/canvases/:canvasId` | 名称 / 视口 / 设置 |
| DELETE | `/api/canvases/:canvasId` | 删除画布（级联节点与连线） |
| POST | `/api/canvases/:canvasId/nodes` | 新建节点 |
| PATCH | `/api/canvases/:canvasId/nodes` | 批量落库位置：`{nodes:[{id,x,y}]}` |
| PATCH | `/api/nodes/:nodeId` | 标题 / 数据 / 位置 / 锁定 / 分组 |
| DELETE | `/api/nodes/:nodeId` | 删除节点（级联连线） |
| POST | `/api/canvases/:canvasId/nodes/restore` | 按快照恢复节点（含版本 / 连线），撤销删除用 |
| POST | `/api/canvases/:canvasId/groups` | 选中节点成组：`{name?,color?,node_ids}`，返回分组与成员 |
| PATCH | `/api/groups/:groupId` | 重命名 / 颜色 / 折叠：`{name?,color?,collapsed?}` |
| DELETE | `/api/groups/:groupId` | 取消分组（节点保留，`group_id` 置空） |
| POST | `/api/canvases/:canvasId/edges` | 连线：`{src_id, dst_id, dst_port}`；校验类型、去重同端口、阻止成环 |
| DELETE | `/api/edges/:edgeId` | 断开连线 |
| POST | `/api/nodes/:nodeId/generate` | 生成节点产物 |
| POST | `/api/nodes/:nodeId/select-version` | `{version_id}` 切换当前版本 |
| POST | `/api/nodes/:nodeId/sync-asset` | 当前版本写入资产库并回填 `asset_id` |
| POST | `/api/canvases/:canvasId/batch` | 批量执行：`{node_ids?, client_request_id, force_stale?}`，按拓扑排序 |

端口约束（`dst_port`）：

| 端口 | 允许源 → 目标 |
|---|---|
| `prompt` | text / note → image / video / inpaint |
| `first_frame` / `last_frame` | image / extract → video |
| `image` | image → upscale / inpaint / video |
| `video` | video → extract |

节点生成时，上游 `prompt` 节点的文本会自动拼接到目标提示词前（FLORA 式数据流）。

---

## 画布 Agent

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/agent/status` | `{mode: 'llm' \| 'rule'}`：是否已配置云端对话模型 |
| POST | `/api/projects/:id/agent/chat` | `{messages: AgentMessage[], canvas_id?: string, node_id?: string}` → `{reply, actions, mode, error?}` |

- 不传 `node_id`：全局画布助手，动作面向整张画布。
- 传 `node_id`：节点级助手，规则模式默认只改/生成当前节点；前端会把缺省动作补上该 `node_id`。
- 动作由前端用现有画布 API 执行，服务端只做理解与规划；`generate.count` 支持 1–4 张多图组。

---
## 交付

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/projects/:id/exports` | `{items: ('animatic'|'csv'|'srt'|'lines'|'manifest')[], chapter_ids?}`；会同步用 ffmpeg 合成 `成片.mp4`（约 10–60s） |
| GET | `/api/projects/:id/exports` | 历史交付记录 |
| DELETE | `/api/exports/:exportId?project_id` | 删除记录与 zip |

返回 `ExportRecord`：

```json
{
  "id": "dl_...",
  "label": "雨夜追光-20261130-1237-交付包.zip",
  "path": "exports/雨夜追光-20261130-1237-交付包.zip",
  "folder_path": "exports/20261130-1237-雨夜追光",
  "video_path": "exports/20261130-1237-雨夜追光/成片.mp4",
  "file_size": 710743,
  "items": ["animatic", "csv", "srt", "lines", "manifest"],
  "created_at": 1796013464460
}
```

---

## 媒体文件

```
GET /files/:projectId/<项目内相对路径>[?download=1]
```

- 严格限制在项目目录内；`download=1` 时带 `Content-Disposition`。
- SVG / PNG / 视频按扩展名返回正确 Content-Type，可被 `<img>`、`<video>`、`<iframe>` 直接使用。

## 媒体 / 时间格式约定

- 时长：秒（整数，生成时按模型范围截断）。
- 时间戳：UTC 毫秒整数。
- 成本：`shot_version.cost_amount`，本地模型为 0，云端为估算金额；UI 用「¥ 或 GPU 秒」区分。
