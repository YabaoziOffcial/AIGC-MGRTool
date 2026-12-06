import type {
  AppSettings,
  AspectRatio,
  GenMode,
  ModelSpec,
  NodeType,
  StylePreset,
} from './types.ts';

export const APP_NAME = 'AIGC管理工具';
export const APP_TAGLINE = '本地 AIGC 短剧制片台';
export const APP_VERSION = '0.8.0';

/** 演示引擎默认值：没有接入真实模型/API Key 时，也能把全链路跑通。 */
export const DEMO_MODEL = {
  image: 'demo-img',
  video: 'demo-vid',
} as const;

export const MODELS: ModelSpec[] = [
  {
    key: 'demo-img',
    name: '演示分镜图引擎',
    vendor: 'AIGC 内置',
    kind: 'image',
    channel: 'local',
    status: 'demo',
    size_gb: null,
    vram_gb: null,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 4,
    price_per_sec: null,
    note: '程序化生成电影感分镜静帧，无需下载模型、不消耗额度，用于验证全链路。',
    supports: ['t2i', 'reference'],
  },
  {
    key: 'seedream-5',
    name: 'Seedream 5.0',
    vendor: '即梦 · 云端',
    kind: 'image',
    channel: 'cloud',
    status: 'needs_key',
    size_gb: null,
    vram_gb: null,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 12,
    price_per_sec: 0.2,
    note: '接入云端 API 前，将由演示引擎产出占位分镜图；参数与快照照常记录。',
    supports: ['t2i', 'reference', 'upscale'],
  },
  {
    key: 'tai-gpt-image-2.5',
    name: 'GPT Image 2.5（Tai）',
    vendor: 'Tai · 本机 CLI',
    kind: 'image',
    channel: 'cloud',
    status: 'needs_key',
    size_gb: null,
    vram_gb: null,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 25,
    price_per_sec: null,
    note: '通过本机 Tai CLI 调用 gpt-image-2.5-flare；支持图生图 / 多参考图。需在设置里启用 Tai 通道。',
    supports: ['t2i', 'reference'],
  },
  {
    key: 'tai-wan2.7',
    name: '万相 2.7（Tai）',
    vendor: 'Tai · 本机 CLI',
    kind: 'image',
    channel: 'cloud',
    status: 'needs_key',
    size_gb: null,
    vram_gb: null,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 30,
    price_per_sec: null,
    note: '通过本机 Tai CLI 调用 wan2.7-image；竖版尺寸准确，最多 9 张参考图，适合角色一致性。',
    supports: ['t2i', 'reference'],
  },
  {
    key: 'flux-1-dev',
    name: 'FLUX.1 dev',
    vendor: '本地 · ComfyUI',
    kind: 'image',
    channel: 'local',
    status: 'not_installed',
    size_gb: 23.8,
    vram_gb: 16,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 18,
    price_per_sec: null,
    note: '需要 16GB 显存与 ComfyUI 服务；未就绪时自动回落到演示引擎。',
    supports: ['t2i', 'reference', 'inpaint'],
  },
  {
    key: 'sdxl-turbo',
    name: 'SDXL Turbo',
    vendor: '本地 · ComfyUI',
    kind: 'image',
    channel: 'local',
    status: 'not_installed',
    size_gb: 6.9,
    vram_gb: 8,
    duration: null,
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 6,
    price_per_sec: null,
    note: '轻量本地模型，适合草稿迭代；未就绪时自动回落到演示引擎。',
    supports: ['t2i', 'reference'],
  },
  {
    key: 'demo-vid',
    name: '演示动态引擎',
    vendor: 'AIGC 内置',
    kind: 'video',
    channel: 'local',
    status: 'demo',
    size_gb: null,
    vram_gb: null,
    duration: [3, 30],
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 9,
    price_per_sec: null,
    note: '输出可播放的动态分镜预览（SVG 动画），带镜头运动与光线变化，用于验证分镜闭环。',
    supports: ['t2v', 'first_frame', 'first_last', 'reference'],
  },
  {
    key: 'seedance-2.5',
    name: 'Seedance 2.5',
    vendor: '即梦 · 云端',
    kind: 'video',
    channel: 'cloud',
    status: 'needs_key',
    size_gb: null,
    vram_gb: null,
    duration: [4, 30],
    ratios: ['16:9', '9:16', '1:1', '4:3', '3:4'],
    eta_sec: 45,
    price_per_sec: 0.326,
    note: '支持首帧 / 首尾帧 / 全能参考。接入 API 前由演示引擎产出占位片段。',
    supports: ['t2v', 'first_frame', 'first_last', 'reference'],
  },
  {
    key: 'kling-3.0',
    name: '可灵 3.0',
    vendor: '可灵 · 云端',
    kind: 'video',
    channel: 'cloud',
    status: 'needs_key',
    size_gb: null,
    vram_gb: null,
    duration: [5, 10],
    ratios: ['16:9', '9:16', '1:1'],
    eta_sec: 60,
    price_per_sec: 0.5,
    note: '运镜与首尾帧约束较强。接入 API 前由演示引擎产出占位片段。',
    supports: ['t2v', 'first_frame', 'first_last', 'reference'],
  },
  {
    key: 'ltx-video',
    name: 'LTX-Video 13B',
    vendor: '本地 · ComfyUI',
    kind: 'video',
    channel: 'local',
    status: 'not_installed',
    size_gb: 28.4,
    vram_gb: 12,
    duration: [4, 8],
    ratios: ['16:9', '9:16'],
    eta_sec: 180,
    price_per_sec: null,
    note: '本地视频模型，需要 12GB 显存；未就绪时自动回落到演示引擎。',
    supports: ['t2v', 'first_frame'],
  },
];

export const STYLES: StylePreset[] = [
  {
    id: 'rain-neon',
    name: '雨夜霓虹',
    description: '高对比冷调 · 湿地面反光 · 赛博街景',
    gradient: ['#0a0f1e', '#23406b', '#ff4d8d'],
    prompt_suffix: '雨夜，霓虹反光，浅景深，35mm 胶片质感，冷调高对比',
  },
  {
    id: 'warm-film',
    name: '暖阳胶片',
    description: '柔暖日光 · 胶片颗粒 · 生活流',
    gradient: ['#1a110c', '#7a4a2c', '#ffcf8a'],
    prompt_suffix: '午后暖光，胶片颗粒，柔和阴影，生活流纪实',
  },
  {
    id: 'ink-wash',
    name: '水墨留白',
    description: '低饱和 · 雾气层次 · 东方留白',
    gradient: ['#0c1414', '#2c4a44', '#e8d9a8'],
    prompt_suffix: '水墨留白，雾气层次，低饱和，东方美学',
  },
  {
    id: 'cyber-cold',
    name: '赛博冷调',
    description: '青蓝主色 · 硬光 · 高科技感',
    gradient: ['#050912', '#123a4a', '#22d3ee'],
    prompt_suffix: '赛博冷调，青蓝主色，硬边光，未来城市',
  },
  {
    id: 'fairy-soft',
    name: '童话柔光',
    description: '粉紫柔光 · 梦幻粒子 · 低反差',
    gradient: ['#150f1e', '#5b3a6e', '#ffc2e2'],
    prompt_suffix: '童话柔光，粉紫梦幻，粒子光斑，低反差',
  },
  {
    id: 'documentary',
    name: '纪实灰',
    description: '中性灰 · 自然光 · 纪录片质感',
    gradient: ['#101214', '#3a3f44', '#c9c3b6'],
    prompt_suffix: '纪录片质感，中性灰，自然光，手持轻微晃动感',
  },
];

export const GEN_MODES: { key: GenMode; name: string; short: string; description: string; needs: 'none' | 'first' | 'both' | 'refs' }[] = [
  { key: 't2v', name: '文生视频', short: '文生', description: '只用提示词，适合空镜、氛围与转场', needs: 'none' },
  { key: 'first_frame', name: '首帧模式', short: '首帧', description: '以一张图作为首帧，最常用的常规镜头', needs: 'first' },
  { key: 'first_last', name: '首尾帧模式', short: '首尾帧', description: '给定起止构图，控制镜头落点', needs: 'both' },
  { key: 'reference', name: '全能参考', short: '参考', description: '多张角色 / 场景 / 道具图约束形象一致性', needs: 'refs' },
];

export const ASPECT_RATIOS: { key: AspectRatio; label: string; w: number; h: number }[] = [
  { key: '16:9', label: '16:9 横屏', w: 16, h: 9 },
  { key: '9:16', label: '9:16 竖屏', w: 9, h: 16 },
  { key: '1:1', label: '1:1 方屏', w: 1, h: 1 },
  { key: '4:3', label: '4:3 经典', w: 4, h: 3 },
  { key: '3:4', label: '3:4 竖构图', w: 3, h: 4 },
];

export const CAMERA_MOVES: { key: string; name: string }[] = [
  { key: 'static', name: '固定机位' },
  { key: 'push_in', name: '推近' },
  { key: 'pull_out', name: '拉远' },
  { key: 'pan_left', name: '左摇' },
  { key: 'pan_right', name: '右摇' },
  { key: 'tilt_up', name: '上摇' },
  { key: 'tilt_down', name: '下摇' },
  { key: 'orbit', name: '环绕' },
];

export const NODE_TYPES: {
  type: NodeType;
  name: string;
  description: string;
  accent: string;
  icon: string;
  w: number;
  h: number;
  shortcut?: string;
}[] = [
  { type: 'text', name: '提示词', description: '写好提示词，驱动下游出图/出片', accent: '#b8b8c2', icon: 'Type', w: 280, h: 150, shortcut: 'T' },
  { type: 'image', name: '图片', description: '上传或 AI 生成图片，可切多版本', accent: '#e2e2e8', icon: 'Image', w: 264, h: 260, shortcut: 'I' },
  { type: 'video', name: '视频', description: '上传或 AI 生成视频片段', accent: '#a8a8b4', icon: 'Video', w: 272, h: 250, shortcut: 'V' },
  { type: 'upscale', name: '图片高清', description: '放大 2×/4×，细节增强', accent: '#cfcfd8', icon: 'Sparkles', w: 250, h: 240 },
  { type: 'inpaint', name: '局部重绘', description: '涂抹区域按提示词重画', accent: '#9a9aa6', icon: 'Brush', w: 260, h: 240 },
  { type: 'extract', name: '视频抽帧', description: '取首帧/尾帧，回填分镜', accent: '#c4c4cc', icon: 'Scissors', w: 250, h: 240 },
  { type: 'note', name: '备注', description: '画布上的便签，不参与生成', accent: '#8b8b9a', icon: 'StickyNote', w: 240, h: 140 },
];

export const ASSET_KIND_META: Record<string, { name: string; icon: string; accent: string }> = {
  image: { name: '图片', icon: 'Image', accent: '#e2e2e8' },
  video: { name: '视频', icon: 'Video', accent: '#a8a8b4' },
  audio: { name: '声音', icon: 'AudioLines', accent: '#c4c4cc' },
  frame: { name: '帧图', icon: 'Film', accent: '#b8b8c2' },
  text: { name: '文本', icon: 'FileText', accent: '#8b8b9a' },
};

export const SHOT_STATUS_META: Record<string, { name: string; tone: 'ok' | 'warn' | 'err' | 'run' | 'idle'; icon: string }> = {
  draft: { name: '未生成', tone: 'idle', icon: 'Circle' },
  queued: { name: '排队中', tone: 'warn', icon: 'Clock' },
  generating: { name: '生成中', tone: 'run', icon: 'Loader' },
  generated: { name: '已生成', tone: 'ok', icon: 'Check' },
  failed: { name: '失败', tone: 'err', icon: 'X' },
  final: { name: '已定稿', tone: 'ok', icon: 'BadgeCheck' },
};

export const TASK_STATUS_META: Record<string, { name: string; tone: 'ok' | 'warn' | 'err' | 'run' | 'idle' }> = {
  queued: { name: '排队中', tone: 'warn' },
  running: { name: '运行中', tone: 'run' },
  done: { name: '已完成', tone: 'ok' },
  failed: { name: '失败', tone: 'err' },
  canceled: { name: '已取消', tone: 'idle' },
  interrupted: { name: '已中断', tone: 'warn' },
};

export const TASK_TYPE_META: Record<string, { name: string; icon: string }> = {
  image_gen: { name: '图片生成', icon: 'Image' },
  video_gen: { name: '视频生成', icon: 'Video' },
  upscale: { name: '图片高清', icon: 'Sparkles' },
  inpaint: { name: '局部重绘', icon: 'Brush' },
  extract: { name: '视频抽帧', icon: 'Scissors' },
  compose: { name: '成片合成', icon: 'Clapperboard' },
  llm: { name: '文本处理', icon: 'Type' },
};

export const ERROR_CODE_META: Record<string, { name: string; hint: string; tone: 'err' | 'warn'; retry: boolean }> = {
  PARAM: { name: '参数错误', hint: '检查提示词长度、首帧是否缺失', tone: 'warn', retry: false },
  MODERATION: { name: '审核未通过', hint: '换一张参考图或调整用词后重试', tone: 'err', retry: false },
  NETWORK: { name: '网络异常', hint: '可直接重试，不会重复计费', tone: 'warn', retry: true },
  QUOTA: { name: '额度 / 显存不足', hint: '降低分辨率或卸载其他模型后重试', tone: 'err', retry: true },
};

export const EDGE_PORTS: { key: string; name: string; acceptFrom: NodeType[]; acceptTo: NodeType[] }[] = [
  { key: 'prompt', name: '提示词', acceptFrom: ['text', 'note'], acceptTo: ['image', 'video', 'inpaint'] },
  { key: 'first_frame', name: '首帧', acceptFrom: ['image', 'extract'], acceptTo: ['video'] },
  { key: 'last_frame', name: '尾帧', acceptFrom: ['image', 'extract'], acceptTo: ['video'] },
  { key: 'image', name: '图片', acceptFrom: ['image'], acceptTo: ['upscale', 'inpaint', 'video'] },
  { key: 'video', name: '视频', acceptFrom: ['video'], acceptTo: ['extract'] },
];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  concurrency_video: 1,
  concurrency_image: 2,
  auto_save: true,
  reduce_motion: false,
  sidebar_collapsed: false,
  sidebar_width: 236,
  demo_engine: true,
  default_aspect: '16:9',
  last_project_id: null,
};

export const SHORTCUTS: { group: string; items: { keys: string; desc: string }[] }[] = [
  {
    group: '全局',
    items: [
      { keys: 'Ctrl/⌘ K', desc: '命令面板（跳项目 / 分镜 / 资产）' },
      { keys: 'Ctrl/⌘ ,', desc: '打开设置' },
      { keys: 'Ctrl/⌘ B', desc: '收起 / 展开侧栏' },
      { keys: 'Esc', desc: '关闭弹窗 / 退出编辑' },
    ],
  },
  {
    group: '分镜',
    items: [
      { keys: 'J / K · ↑ / ↓', desc: '上一条 / 下一条' },
      { keys: 'Enter', desc: '编辑提示词' },
      { keys: 'Ctrl/⌘ Enter', desc: '生成当前分镜' },
      { keys: 'Ctrl/⌘ Shift Enter', desc: '生成选中分镜' },
      { keys: 'Space', desc: '预览播放 / 暂停' },
      { keys: 'D', desc: '复制分镜' },
      { keys: 'Ctrl/⌘ ↑ ↓', desc: '调整顺序' },
      { keys: 'Delete', desc: '删除分镜' },
    ],
  },
  {
    group: '画布',
    items: [
      { keys: '空格 + 拖拽', desc: '平移画布' },
      { keys: '滚轮', desc: '以光标为锚点缩放' },
      { keys: 'Ctrl/⌘ 0', desc: '适应视图' },
      { keys: 'Ctrl/⌘ C / V', desc: '复制 / 粘贴节点' },
      { keys: 'Ctrl/⌘ D', desc: '直接复制节点' },
      { keys: 'Delete', desc: '删除选中节点与连线' },
      { keys: 'Ctrl/⌘ Z', desc: '撤销' },
      { keys: '方向键', desc: '微移 1px（Shift 为 10px）' },
    ],
  },
];
