# 叙光 Studio · 本地 AIGC 短剧制片台

> 把「剧本 → 资产 → 分镜 → 画布 → 成片」装进一个本地应用。项目即文件夹，数据库只存指针，任务队列重启可对账。
> 基于《见述本地平台 · 设计包 v1.0》实现，是一个**可直接运行**的本地优先版本（AIGC-MGRTool）。

![工作台](docs/screenshots/home.png)

## 这是什么

一个**单人 / 小团队的本地制片台**，不是 SaaS：

- **项目 = 文件夹**：`project.json + drama.db + assets/ + renders/ + exports/`，拷到另一台机器就能打开。
- **四段式主链路**：剧本 → 资产 → 分镜 → 交付，每段都有明确产物与状态。
- **资产是一等实体**：分镜通过 `@资产` 引用，改图全链路生效；已生成版本冻结参数快照。
- **画布是发散区**：节点 + 数据流连线，产物可同步回资产库，供分镜引用。
- **任务队列持久化**：幂等提交、进度落库、强杀重开自动对账、失败可重试。
- **无需本机编译**：Node 内置 `node:sqlite`；媒体依赖使用预编译的 `sharp` 与静态 `ffmpeg`，不用装 Visual Studio / CUDA / ffmpeg。

> **关于生成内容**：默认使用内置「演示渲染引擎」，程序化生成电影感静帧，再经 `sharp` 栅格化 + `ffmpeg` 编码成**真实 mp4**，让整条链路在没有 API Key、没有显卡时也能跑通。到「设置 → 模型管理」配置本地 ComfyUI 或云端 API 后，同一套任务、版本与交付结构会直接写入真实模型产物；界面上的演示产物与真实产物均有明确标识。

## 直接下载（Releases）

不想装 Node？到 [Releases](https://github.com/YabaoziOffcial/AIGC-MGRTool/releases/latest) 下载：

| 产物 | 适用 | 说明 |
|---|---|---|
| `xuguang-studio-v0.8.0-win64.zip` | Windows 10 / 11 x64 | 内置 Node 运行时，解压后双击「启动叙光Studio.bat」即用 |
| `AIGC-MGRTool-v0.8.0-source.zip` | 任意平台 | 源码包，按下方「30 秒跑起来」使用 |
| `SHA256SUMS.txt` | — | 校验下载文件 |

便携版首次启动会在同目录创建 `data/`，并自动生成示例项目；关闭命令行窗口即停止服务。

## 桌面客户端（Electron 绿色版）

除了浏览器方式，也可以打包成**双击即用的桌面客户端**：独立窗口、托盘图标、菜单，内置 Node 运行时与 Electron，不需要用户装任何环境。

```bash
# 开发模式（用仓库里的 Electron 直接起窗口）
npm run desktop

# 打包绿色版
npm run package:desktop -- -Version 0.6.0
# 产物：_release/叙光Studio-v0.6.0-win64/  → 双击「叙光 Studio.exe」
#       _release/叙光Studio-v0.6.0-win64.zip
```

打包过程做了三件事：构建前端 → 把 `server / shared / dist / mcp` 和 `node.exe` 收进 `resources/app` → 用 `npm ci --omit=dev` 安装 sharp / ffmpeg 运行期依赖。

**主进程职责**（`desktop/main.cjs`）：拉起本地 API 服务 → 轮询 `/api/health` 就绪后再加载窗口 → 退出时用 `taskkill /T` 回收整个服务进程树；带单实例锁、托盘、`文件 / 视图 / 帮助` 菜单，日志写在 `data/logs/desktop.log`。

> 注意：绿色版没有做 exe 图标替换和安装包（那需要 electron-builder + rcedit）；应用窗口与托盘的图标已经用 `desktop/icon.png`。

## 30 秒跑起来

要求：**Node.js ≥ 22.13**（用到内置 `node:sqlite` 与原生 TypeScript 执行）。

```bash
npm install   # 首次会下载 sharp / ffmpeg 预编译包（约 120MB）
npm run dev
# 打开 http://127.0.0.1:5199
```

生产模式：

```bash
npm run build
npm start
# 打开 http://127.0.0.1:4317
```

首次启动会自动创建一个示例项目「雨夜追光」：2 集剧本、15 条分镜（含多版本、1 条失败）、7 个资产、1 张画布，方便直接体验完整链路。

## 界面

| 分镜工作台（卡片） | 无限画布 |
|---|---|
| ![分镜](docs/screenshots/storyboard-board.png) | ![画布](docs/screenshots/canvas.png) |

![节点助手](docs/screenshots/node-agent.png)

![工作流模板](docs/screenshots/workflow-templates.png)

| 剧本与结构体检 | 资产库 |
|---|---|
| ![剧本](docs/screenshots/script.png) | ![资产](docs/screenshots/assets.png) |

| 项目概览 | 交付 |
|---|---|
| ![概览](docs/screenshots/overview.png) | ![交付](docs/screenshots/delivery.png) |

## 功能清单

### 工作台 / 项目
- 继续上次、项目卡片（进度 / 资产 / 更新时间）、搜索、重命名、移入废纸篓
- 空白项目 / 示例项目两种起步方式；新项目自动建第 1 集与主画布
- 项目概览：四段式流水线、镜头墙、项目信息、最近任务、资产速览

### 剧本
- 剧集列表、自动保存（⌘S 立即保存）、字数 / 行数 / 预估分镜与时长
- **结构体检**：开场钩子 / 反转密度 / 节奏均衡打分 + 可执行建议
- **一键拆分**：按段落 / 按句子 / 按行 / 按目标时长，支持追加或替换现有分镜

### 分镜（一套内核，两种视图）
- 表格视图：编号 / 场景 / 台词 / 提示词 / 秒数 / 模式 / 状态 / 版本 / 操作，双击提示词行内编辑
- 卡片视图：大画面播放器、四类生成模式、`@` 资产引用、首帧尾帧槽位、参数条、版本胶片条
- 版本：多版本切换、收藏、同步并排对比（逐帧）、设为当前、加入资产库
- 批量：一键生视频、批量重试失败、选中生成、按顺序入队、报价（时长 / 预计耗时 / 成本或 GPU 秒）
- 编排：拖拽排序、上移 / 下移、重新编号 1..N、复制分镜、删除
- 快捷键：`J/K` 切镜头、`⌘↵` 生成、`D` 复制、`Del` 删除、`⌘↑↓` 调序

### 无限画布
- 节点：提示词 / 图片 / 视频 / 高清 / 局部重绘 / 视频抽帧 / 备注
- 平移缩放（光标锚点）、框选 / Shift 加选、多选拖动、对齐网格、聚焦适配
- 数据流连线：提示词→生成、图片→首帧/尾帧、视频→抽帧；服务端校验类型与成环
- 上游更新后下游标 `stale`（只提示、不自动重跑）
- 双击节点打开详情抽屉：提示词、模型 / 比例 / 时长 / 种子、版本胶片条、同步到资产
- 批量执行（拓扑排序 + 报价 + 强制重跑过期）、小地图、拖入资产 / 文件、`Ctrl+V` 粘贴图片
- **资产面板**：常驻右侧，支持名称 / 提示词搜索与分类筛选，拖到画布即建节点并记血缘，双击加入画布
- **多图组节点**：一次生成 1–4 张（三视图 / 九宫格），同批产物在节点里按网格并排展示，单击切换当前图
- **组内单图操作**：鼠标悬停每张图就有「超分 / 宫格切分 / 局部重绘」——超分与重绘会自动建下游节点并连好端口，宫格切分按 1×3 / 3×1 / 2×2 / 3×3 切开直接入库（打「切图」标签、记录父资产）
- **底部浮动工具条**：撤销 / 重做 / 缩放 / 适应视图常驻底部中央；小地图支持按住拖动跳转；节点标题前有类型色点
- **项目默认入口**：打开项目直接进画布，剧本 / 分镜 / 资产作为侧栏入口，不再先落在概览页
- **工作流模板**：漫剧生产线 / 角色定妆 / 场景空镜 / 图生视频，一键铺节点和连线，整套模板可一次性撤销
- **画布助手**：常驻右侧对话面板，说人话就能建节点、排队出图、改提示词、连线、删节点、入库、排版、打开节点；**执行前先列出动作清单让你确认**；配了云端对话模型走真实 LLM，没配则走本地规则并明确标注
- **节点级 Agent**：**双击任意节点**打开该节点的专属对话弹窗，只围绕这个节点改提示词 / 重新生成 / 出 N 张 / 打开详情；右侧助手负责全局规划，两层分工
- **黑白灰主题**：整体 UI 以黑 / 白 / 灰为主，去掉大面积紫色与青色渐变、光晕；主按钮改为白底黑字，状态色只保留低饱和语义提示
- **批量入库**：一键把画布（或选中的）节点产物同步进资产库，已入库的自动判重
- **血缘**：节点产物入库时记下「从哪个资产衍生」，资产详情可反查产出来源、上下游衍生链与被哪些画布节点 / 分镜引用
- 一键自动排版（按连线分层）+ 分组折叠 / 重命名 / 取消分组，均支持撤销
- 画布视口、节点位置、选中版本全部落库

### 真实模型接入
- 本地 ComfyUI：填地址 + API 格式工作流模板，支持 `{{prompt}} {{seed}} {{width}} {{height}} {{duration}}` 等占位符，服务端轮询历史并下载产物
- 云端：火山方舟（Seedream 图片 / Seedance 视频）或 OpenAI 兼容接口，填 API Key / Base URL / 模型 ID
- 连通性测试、生成前预检；未配置或关闭通道时自动回落演示引擎，配置后失败会明确报错而不是冒充真实产物
- **画布助手对话模型**：同一套云端通道复用 `/chat/completions`，在设置里填「对话模型 ID」（留空默认 `deepseek-chat`）；未配置时画布助手自动切换为本地规则模式
- Key 只保存在本机 `data/models.json`，不随项目或导出传播

### Agent / MCP
- 内置零依赖 **MCP stdio 服务**：`mcp/server.mjs`，Agent 可直接控制本地平台
- 18 个工具：项目 / 角色 / 资产、音色资产与角色绑定、AI 生成定妆照与场景道具、分镜先出图、图生视频、任务查询、文件导入、交付导出
- 生成类工具支持 `wait` 与 `include_images`，完成后直接返回资产 URL / 图片内容给多模态 Agent
- 配置与工具示例见 [mcp/README.md](mcp/README.md)

### 任务中心
- 全局常驻胶囊：`N 运行中 · M 排队 · K 失败`
- 分组列表、进度条、阶段文案、取消 / 重试 / 跳到产物、清空历史
- 状态机：`queued → running → done / failed / canceled → interrupted`
- 启动对账：`running` 但进程已死 → `interrupted`，可一键重试
- 幂等：`client_request_id` 唯一；同目标 + 同参数 5 分钟内自动复用

### 资产库 / 漫剧资产工作台
- **AI 生成入口**：角色定妆照、三视图、表情九宫格、场景设定、道具设定五类预设，支持张数 / 比例 / 模型 / 负向词
- **角色实体**：新建角色（描述 + 统一风格词），生成时绑定角色，第一张自动成为标准参考，可随时改设
- **TTS 音色资产**：新建音色（供应商 + voice_id + 语言/性别/描述），绑定到角色；音色作为项目级资产可复用，为后续配音做准备
- **资产分类**：角色 / 场景 / 道具 / 风格 / 音色 / 其他；按分类与角色筛选
- 大图卡片 / 紧凑视图、按类型与标签筛选、搜索
- **列表视图**：网格 / 列表一键切换；排序支持最近更新 / 最近创建 / 名称
- **使用次数**：卡片直接显示「已使用 N 次」（按分镜引用统计）
- 导入：拖文件、粘贴截图、文件选择；按内容 hash 去重
- 引用保护：删除前列出被哪些分镜引用；软删可恢复
- **血缘**：资产详情展示产出于哪个画布的哪个节点、上游衍生来源、衍生出的子资产、以及引用它的画布节点，可一键跳回画布
- 详情：大图预览、名称 / 提示词 / 标签 / 分类 / 角色绑定编辑、设为标准参考、被引用列表可跳转、在画布中使用
- 生成走现有任务队列：未配置真实模型时用演示引擎产出占位资产，配置后写入真实图片

### 交付
- 一键生成交付包：`成片.mp4`（拼接 + 字幕烧录）· `成片.html`（动态分镜播放器）· `分镜表.csv` · `字幕.srt` · `台词.txt` · `素材清单.json` · `shots/`
- 在页面内直接预览成片 mp4；历史记录可下载 / 打开 / 删除
- 文件名自动带项目名与日期；素材清单内含提示词与参数快照

### 全局体验
- `⌘K` 命令面板：跳项目 / 剧集 / 画布 / 资产，执行操作
- 侧栏三态（展开 / 收起 / 记住状态）、任务中心、Toast、ErrorBoundary
- 设置：并发、自动保存、模型管理、快捷键、日志、诊断包、路线图
- 撤销栈：画布与分镜支持 `⌘Z / ⌘⇧Z`，编辑 / 创建 / 复制 / 移动 / 连线 / 删除均可回退（会话内 50 步）
- 演示引擎：所有生成都有明确的「演示」标识，不伪装成真实模型

## 技术栈与取舍

| 层 | 选择 | 原因 |
|---|---|---|
| 运行时 | Node 24（原生 TypeScript） | 服务端零构建步骤，直接 `node server/index.ts` |
| 数据库 | 内置 `node:sqlite` | 无原生编译，Windows / macOS 开箱即用 |
| 前端 | React 19 + TypeScript + Vite | 成熟、快、类型共享 |
| 状态 | Zustand + 轻量 hooks | 不引入重型查询库，SSE 失效重拉 |
| 画布 | 自绘 DOM + SVG 连线 | 不依赖 React Flow，控制交互与性能 |
| 实时 | SSE | 单向事件足够，比 WebSocket 简单 |
| 媒体 | `sharp` + `@ffmpeg-installer/ffmpeg` | 预编译 / 静态二进制；栅格化、运镜、拼接、抽帧、字幕烧录 |
| 二进制 | 全部落盘，库只存相对路径 | 项目可整包迁移 |

## 目录结构

```
AIGC-MGRTool/
├─ server/                 # Node API + 数据层 + 任务引擎（.ts 直接运行）
│  ├─ index.ts             # 启动、路由注册、启动对账
│  ├─ schema.ts            # 统一 DDL（同步生成 docs/schema.sql）
│  ├─ db.ts                # node:sqlite 封装、项目统计、配置、延迟删除
│  ├─ tasks.ts             # 队列引擎、幂等、失败分类、落盘产物
│  ├─ render.ts            # 演示渲染引擎（程序化 SVG 静帧 / 动态预览）
│  ├─ media.ts             # sharp 栅格化 + ffmpeg 编码 / 抽帧 / 拼接 / 字幕
│  ├─ export.ts / zip.ts   # 交付包（含 mp4）与极简 ZIP
│  └─ api/                 # projects / storyboard / assets / canvas / system
├─ shared/                 # 前后端共享类型与常量（模型、画风、快捷键）
├─ src/                    # React 前端
│  ├─ components/          # 壳、播放器、任务中心、命令面板、UI 原语
│  ├─ features/            # home / project / script / storyboard / canvas / assets / delivery / settings
│  └─ lib/                 # api / router / store / hooks / format
├─ docs/                   # 架构、API、schema、截图
├─ scripts/                # dev、smoke、开发期截图 / UI 冒烟
└─ data/                   # 运行时生成：项目文件夹、日志、设置（已 gitignore）
```

一个项目文件夹：

```
data/projects/<project-id>/
  project.json      # 人类可读元信息（名称、画风、比例、默认模型）
  drama.db          # SQLite：剧本 / 资产 / 分镜 / 画布 / 任务 / 版本
  assets/           # 导入素材
  renders/          # 生成产物（按 shot / node 分目录，多版本）
  exports/          # 交付包（zip + 解包目录）
  thumbs/ backups/  # 缩略图缓存、迁移备份
```

## 核心约定

1. **引用是活的，快照是冻的**：`shot_asset_ref` 只存 `asset_id`；`shot_version.params_json` 冻结提交时的参数与资产版本，改图不会改变已生成结果。
2. **数据库只存指针**：二进制落盘，路径相对项目根，项目可整体搬迁。
3. **状态只存结果**：分镜 / 节点只存 `status` 与当前版本指针，进度在 `task` 表。
4. **序号整段重写**：排序在一次事务内重写 `order_index` 与 `no`，不用小数。
5. **时间戳 UTC 毫秒**：跨时区、排序、比较都简单。

详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)、[docs/schema.sql](docs/schema.sql)。

## 演示引擎与媒体流水线

| 产物 | 形式 | 说明 |
|---|---|---|
| 分镜 / 节点静帧 | `.svg` + `.png` | 按提示词关键词（雨夜 / 天台 / 海 / 室内…）+ 画风 + 种子程序化生成，sharp 栅格化为 PNG |
| 分镜视频 | `.mp4`（H.264 / 24fps） | 静帧经 ffmpeg 运镜编码；真实模型返回的视频直接规整到项目画幅与时长 |
| 节点抽帧 | `.png` | 上游为真实视频时用 ffmpeg 抽首帧 / 尾帧；演示视频回落到程序化静帧 |
| 交付成片 | `成片.mp4` + `成片.html` | 按分镜顺序拼接、统一尺寸、字幕烧录；HTML 播放器作为无 ffmpeg 时的兜底 |
| 失败任务 | 内置演示数据 | 覆盖 `MODERATION / PARAM / NETWORK / QUOTA` 四类错误展示 |

接入真实模型后，`server/render.ts` 会变成**未配置模型时的兜底渲染器**，任务参数、版本表与交付结构都不需要改。

## 常用脚本

```bash
npm run dev        # 同时起 API(4317) + Web(5199)
npm run build      # 构建前端
npm start          # 生产模式（需先 build）
npm run smoke      # 只读冒烟：检查数据、文件、画布、任务
npm run typecheck  # TypeScript 全量检查
pwsh scripts/package-release.ps1 -Version 0.1.0   # 生成 Releases 产物（便携版 + 源码包 + 校验和）
```

开发期辅助（可选）：

```bash
node scripts/shot.mjs <url> <out.png> [w] [h] [waitMs]   # CDP 截图
node scripts/ui-flow.mjs <projectId> <chapterId> <out>   # 生成流程 UI 冒烟
```

## 数据与隐私

- 全部数据在本地 `data/`（可用 `AIGC_DATA_DIR` 指向移动硬盘 / NAS）。
- 无登录、无遥测、无外部请求；模型接入后也只在你配置的通道出网。
- 删除项目时先隐藏并打删除标记（规避 Windows 下 SQLite 句柄占用），下次启动把文件夹移入 `data/trash/`，可手动恢复。

## 已知限制

- 默认演示引擎的画面是程序化生成的，不是真实拍摄 / AI 出图；真实生成需在「设置 → 模型管理」配置 ComfyUI 或云端 API。
- 参考图一致性依赖上游模型 / 工作流：ComfyUI 需要 `LoadImage` + `{{reference_image}}`（或 `{{first_frame}}`）占位符；云端走图生图接口，实际效果由厂商模型决定。
- 成片为 720p 档（16:9 为 1280×720，其他比例按短边 720 规整），暂未做 1080p、多轨混音与转场特效。
- 音色已作为资产管理并绑定角色，但 TTS 合成、台词音频轨与时间线尚未接入（下一批）。
- 暂无音频时间线、跨集移动、PDF 分镜表与客户审片批注。
- MCP 服务只走 stdio + 本机 API，没有额外鉴权；仅适合本机 Agent，不要暴露到公网。
- 单人本地使用，不包含多租户 / 权限 / 审批。

完整列表与下一批计划见 [TODO.md](TODO.md)。

## 文档索引

- [TODO.md](TODO.md) · 下一批要做什么、已知问题
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · 架构、数据流、任务引擎、扩展点
- [docs/API.md](docs/API.md) · 全部 REST / SSE 接口
- [mcp/README.md](mcp/README.md) · Agent MCP 配置、工具与示例
- [docs/schema.sql](docs/schema.sql) · 统一 DDL
- [docs/screenshots/](docs/screenshots/) · 界面截图

## License

MIT © 2026 YabaoziOffcial
