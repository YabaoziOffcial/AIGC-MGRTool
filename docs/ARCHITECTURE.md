# 架构说明 · 叙光 Studio

> 目标：单人 / 小团队的**本地**短剧制片台。可用性优先于分布式复杂度；单机单用户，项目可整体迁移。

## 1. 目标与非目标

**目标**

- 完整创作链路：剧本 → 资产 → 分镜 → 画布 → 交付，每一步都有产物与状态。
- 项目 = 文件夹：数据库只存相对指针，二进制落盘，换机器可打开。
- 长任务不阻塞 UI：任务持久化、进度可恢复、重启可对账。
- 零原生依赖启动：不需要 GPU、API Key、ffmpeg 也能跑通全链路（演示引擎）。

**非目标（本版）**

- 多租户 / 子账号 / 审批流 / 计费（设计包已明确砍掉）。
- 分布式任务队列（本地单进程、单卡串行足够）。
- 真实模型推理与视频编码（下一批，见 TODO）。

## 2. 技术选择与理由

| 选择 | 原因 |
|---|---|
| Node ≥ 22.13 + 原生 TypeScript | 服务端直接 `node server/index.ts`，无需 ts-node / 构建；类型与前端共享 |
| `node:sqlite`（内置） | 免去 better-sqlite3 的 node-gyp / 预编译问题；单文件数据库随项目走 |
| 纯 `node:http` 微路由 | 依赖少、行为可控；路由表 + JSON + SSE + 静态文件 |
| Vite + React 19 | 快速开发；构建产物由 Node 直接托管 |
| Zustand + 显式 hooks | 不引入查询库；SSE 事件驱动的「版本号失效重拉」足够 |
| 自绘画布（DOM + SVG） | 完全掌控拖拽 / 连线 / 框选 / 小地图；避免 React Flow 的心智与性能负担 |
| SSE | 服务端 → 客户端单向推送即可，断线自动重连 |
| 媒体 | sharp + @ffmpeg-installer/ffmpeg | 预编译 / 静态二进制；栅格化、运镜、拼接、抽帧、字幕烧录 |

## 3. 运行时拓扑

```
浏览器 (React SPA)
  │  fetch /api/*           ┌──────────────────────────────┐
  ├────────────────────────▶│ Node 进程 (server/index.ts)  │
  │  EventSource /api/tasks │  ├─ HTTP 路由 + 静态文件      │
  │◀────────────────────────┤  ├─ SQLite (每个项目一个 db)   │
  │                         │  ├─ 任务引擎 (450ms tick)    │
  │  <img>/<video>/<iframe> │  └─ 演示渲染器 / 媒体 / 导出器 │
  └────────────────────────▶│                              │
                            └──────────────┬───────────────┘
                                           │
                            data/projects/<id>/{project.json,drama.db,assets,renders,exports}
```

- 开发：Vite 5199 代理 `/api`、`/files` 到 4317。
- 生产：`npm run build` 后，Node 4317 直接托管 `dist/` + API + 媒体文件。

## 4. 服务端分层

| 文件 | 职责 |
|---|---|
| `server/index.ts` | 启动、注册路由、启动对账与任务引擎、优雅退出 |
| `server/http.ts` | 方法+路径路由、JSON 请求体、错误封装、静态文件、SPA fallback |
| `server/config.ts` | 数据根目录、项目子目录、安全路径解析、文件 URL |
| `server/schema.ts` | 统一 DDL（唯一真源，`docs/schema.sql` 由它生成） |
| `server/db.ts` | 连接缓存、迁移、事务助手、项目统计、app 设置、延迟删除 |
| `server/tasks.ts` | 队列引擎、幂等、进度阶段、失败分类、产物落盘（含 mp4 编码）、对账、取消/重试 |
| `server/media.ts` | sharp 栅格化、ffmpeg 运镜编码 / 拼接 / 抽帧 / 字幕烧录 / 视频探测 |
| `server/export.ts` | 交付包：mp4 成片 / HTML 播放器 / CSV / SRT / 台词 / 素材清单 / ZIP |
| `server/zip.ts` | 极简 store-only ZIP（无依赖） |
| `server/refs.ts` | `@资产` 解析与引用同步 |
| `server/events.ts` | SSE 广播（task / shot / node / asset / project / toast） |
| `server/insights.ts` | 剧本结构体检与拆分启发式 |
| `server/seed.ts` | 示例项目（2 集 / 15 分镜 / 7 资产 / 画布） |
| `server/api/*` | 领域路由：projects、storyboard、assets、canvas、system |

## 5. 数据模型与不变量

实体关系见 `docs/schema.sql`：

```
project ─< chapter ─< shot ─< shot_version
   │                    └─< shot_asset_ref >─ asset ─< asset_tag >─ tag
   ├─< canvas ─< node ─< node_version
   │              └─< edge / node_group
   ├─< task (target_type + target_id 指向 shot / node / asset)
   ├─< character ── canonical_asset_id / voice_asset_id ─> asset
   ├─< asset（category / role / character_id / is_canonical）
   └─< delivery
```

**五条不变量**

1. **引用是活的**：`shot_asset_ref` 只存 `asset_id`；资产改名 / 换文件后分镜的 `@角色` 自动生效。
2. **快照是冻的**：生成时把参数、`asset_id`、`asset.updated_at` 写入 `shot_version.params_json`；已生成版本永不因资产更新而改变。UI 上区分「引用已更新（可重跑）」与「已用旧版生成」。
3. **库只存指针**：`asset.file_path` / `shot_version.video_path` 都是相对项目根；运行时拼 `projectRoot + path`。
4. **状态只存结果**：`shot.status` / `node.status` 表示当前结果；过程进度在 `task.progress / task.stage`。
5. **排序整段重写**：拖拽后在一个事务内把 `order_index` 与 `no` 重写为 1..N。

## 6. 任务引擎

### 6.1 生命周期

```
enqueue → queued → running → done
                     │
                     ├─ 失败 → failed（error_code: PARAM | MODERATION | NETWORK | QUOTA）
                     ├─ 取消 → canceled
                     └─ 进程死亡 → 启动时 running 置为 interrupted（可重试）
```

- 引擎每 **450ms** tick 一次；从最早 `queued` 取任务，按 `concurrency_video / concurrency_image` 控制并发（全局，不按项目）。
- 计划耗时来自模型 `eta_sec` + 时长系数（演示模型 4–9s）。
- 进度每约 1% 落库：`请求中 → 渲染中 x% → 下载中 → 落盘 → 完成`。
- 成功后写入 `shot_version` / `node_version`，回写 `shot.selected_version_id` / `node.selected = 1`，并把下游节点标为 `stale`（不自动重跑）。
- 失败保留参数快照，`retry` 复用同一行任务（不重复计费）。

### 6.2 幂等

- `client_request_id` 唯一；重复提交返回已有任务并标记 `duplicate`。
- 同目标 + 同 `params_json` 且 5 分钟内已有 queued/running 任务 → 直接复用。

### 6.3 启动对账

`reconcileOnBoot()` 把 `running` 任务置为 `interrupted`，目标状态回退为 `failed`，UI 可一键重试；`queued` 任务保留并继续执行。草稿项目 / 被删任务不会产生孤儿版本。

## 6.5 模型接入

- 配置存在 `data/models.json`（不进入项目、不随导出传播）；`publicModelConfig()` 对 UI 隐藏明文 Key，只暴露 `cloud_api_key_set`。
- `resolveModelAdapter(modelKey)` 根据通道开关、地址、工作流模板、Key 与模型 ID 决定是否返回适配器；**返回 null = 演示引擎**，这是回落边界的唯一判定。
- 任务落盘时 `finalizeTask` 先尝试适配器：真实字节写入 `renders/`，图片走 sharp 缩略图，视频抽帧做海报；失败按 `AdapterError.code` 归为 PARAM / MODERATION / NETWORK / QUOTA 并标记失败，不静默伪装成功。
- ComfyUI：提交 API 格式工作流（占位符注入）→ 轮询 `/history` → `/view` 下载；云端：方舟或 OpenAI 兼容的提交 + 轮询 + 下载。
## 7. 演示渲染与媒体流水线

`renderScene({ prompt, ratio, seed, styleId, animated, durationSec, camera })`

1. 关键词识别场景主题：雨夜 / 黄昏 / 雾山 / 海 / 室内 / 人物 → 调色板与构图。
2. 分层绘制：天空渐变、光晕、云、山脊 / 城市天际线、湿地面反光、路灯、主体剪影、雨线 / 光斑、胶片颗粒、暗角。
3. 生成 `1280×720` / `720×1280` 等比例 SVG；种子来自 `shot_id + 版本号`，可复现。
4. **媒体流水线**（`server/media.ts`）：sharp 把静帧栅格化为 PNG → ffmpeg 用 `zoompan` 生成 24fps H.264 片段（推近 / 拉远 / 摇移 / 环绕）→ 版本落 `video_path=.mp4`、`poster_path=.png`。
5. 生成任务在 95% 阶段切到「编码中」，编码完成后才写版本并置为 done；编码失败会自动回落到 SVG 版本，不阻断任务。
6. 真实视频上传会探测时长 / 尺寸并抽帧生成缩略图；画布「视频抽帧」节点可直接从上游真实视频取首 / 尾帧。

`render.ts` 是**可替换的边界**：接入真实模型时保持 `file_path` + `params_json` 语义，任务、版本、交付结构不变。失败注入通过提示词标记 `[fail:MODERATION]` 等，仅用于演示错误形态。

## 8. 前端结构

```
src/
  App.tsx                # 启动 / 错误态 / 路由分发
  components/            # AppShell、Sidebar/TopBar、TaskCenter、CommandPalette、Player、ErrorBoundary、UI 原语
  lib/                   # api（typed fetch + SSE）、router（hash）、store（zustand）、hooks、format
  features/
    home/                # 工作台
    project/             # 项目壳 + 概览
    script/              # 剧本 + 结构体检 + 拆分
    storyboard/          # 一套内核（TableView / BoardView / GenerateDialog / VersionCompare）
    canvas/              # CanvasStage（交互）+ CanvasPage（数据 / 面板 / 抽屉）+ NodeDrawer
    assets/              # 资产网格 + 导入 + 详情
    delivery/            # 交付选项 + 预览 + 历史
    settings/            # 全局设置 + 项目设置
```

- **路由**：`#/`、`#/settings`、`#/p/:id/{overview|script|storyboard|canvas|assets|delivery|settings}`，查询参数承载 `chapter/canvas/asset/shot` 深链。
- **状态**：单一 `useApp` store 存 bootstrap / 项目 / 设置 / 任务 / Toast，以及对各领域的 `versions` 失效计数；SSE 事件只更新计数，页面 hooks 依赖计数重新拉取。
- **分镜内核**：一份 `shots + commands`，表格与卡片只是渲染层；切换视图保留选中项。
- **画布**：交互完全在 `CanvasStage`（平移 / 缩放 / 拖动 / 框选 / 连线 / 小地图），页面只做持久化与面板，拖动结束才写库。`n- **撤销栈**：`useHistory` 保存 50 条命令（undo/redo 闭包），画布与分镜的编辑、创建、复制、移动、连线、删除各自包成命令；删除走快照恢复端点，文件保留。`n- **自动排版 / 分组**：前端按连线做最长路径分层后批量 `moveNodes`；分组框由成员节点实时包围盒计算，折叠时隐藏成员与连线；分组增删改与排版都包成撤销命令。

## 9. 交付包

`POST /api/projects/:id/exports` 生成：

```
exports/<时间戳>-<项目名>/
  成片.mp4         按分镜顺序拼接、统一 720p / 24fps、字幕烧录（无音轨）
  成片.html        动态分镜播放器（内联样式与脚本，双击可看）
  分镜表.csv        UTF-8 BOM，Excel 可直接打开
  字幕.srt          按分镜时长累计生成
  台词.txt
  素材清单.json     素材来源、提示词、参数快照、分镜映射
  shots/E01-S01.svg 每条分镜的当前版本/兜底画面
  README.txt
exports/<项目名>-<时间戳>-交付包.zip
```

合成策略：已有 mp4 版本直接 `normalizeClip` 规整；SVG/PNG 版本栅格化后走 `makeKenBurnsClip`；三条并发编码，再 `concat` 并对整体烧字幕。较老演示版本的静帧栅格化结果会缓存到 `thumbs/<version>.png`，二次导出显著更快（实测 15 条分镜首导 ~26s，二次更快）。
ZIP 使用 store-only 实现（`server/zip.ts`），避免引入 archiver 依赖（mp4 本身已压缩）。

## 10. 安全与边界

- 仅监听 `127.0.0.1`；无鉴权，适合本机使用。不要直接暴露到公网。
- `/files` 严格限制在项目目录内（路径规范化 + 相对路径校验）。
- 上传限制 60MB，扩展名白名单；按内容 hash 去重。
- 删除项目采用「先标记隐藏、下个进程启动再移动」策略，规避 Windows 下 SQLite 句柄未释放导致的 rename 失败。

## 11. 扩展点

| 要做的事 | 改哪里 |
|---|---|
| 接真实图片 / 视频模型 | `server/tasks.ts` 的 `finalizeTask`：按 `params.model_key` 分派到适配器；保留写 `shot_version` / `node_version` |
| ffmpeg 合成 / 抽帧 / 烧字幕 | 新增 `server/media.ts`，在 `compose` / `extract` 任务中调用；交付包改用 mp4 |
| 新节点类型 | `shared/constants.ts` 的 `NODE_TYPES` + `CanvasStage` 渲染 + `taskTypeForNode` |
| 新交付物（PDF / xlsx） | `server/export.ts` 增加 item 与生成逻辑 |
| 撤销栈 | `src/lib/history.ts` + 各页面命令包装；删除恢复走 `/api/.../restore`，新增可撤销动作时补 `undo/redo` 闭包 |

## 12. Agent / MCP

- `mcp/server.mjs` 是零依赖 MCP stdio 服务，不直接访问数据库，只调用本机 REST API；因此 Agent 操作与 UI 完全同源。
- 支持 `initialize / tools/list / tools/call`；工具覆盖项目、角色、资产、资产生成、分镜查询/创建/修改、分镜静帧、图生视频、任务等待、文件导入、交付导出。
- 生成类工具内部轮询 `/api/tasks/:id`，完成后返回 `/files/<project>/<path>` URL；`include_images` 时把图片以 MCP image content 返回。
- 可通过 `AIGC_BASE_URL` 与 `AIGC_PROJECT_ID` 配置；便携包内置 `node.exe` 与 `mcp/`，见 `mcp/README.md`。
