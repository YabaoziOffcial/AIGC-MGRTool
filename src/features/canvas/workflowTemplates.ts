import type { NodeType } from '../../../shared/types.ts';

export interface TemplateNodeSpec {
  key: string;
  type: NodeType;
  title: string;
  prompt?: string;
  x: number;
  y: number;
  count?: number;
  duration?: number;
  upscale?: number;
}

export interface TemplateEdgeSpec {
  from: string;
  to: string;
  port: string;
}

export interface WorkflowTemplate {
  key: string;
  name: string;
  description: string;
  tag: string;
  nodes: TemplateNodeSpec[];
  edges: TemplateEdgeSpec[];
}

/** 漫剧生产常用工作流模板：只铺节点和连线，不自动提交任务。 */
export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    key: 'drama-line',
    name: '漫剧生产线',
    description: '剧本描述 → 分镜静帧 → 图生视频 → 尾帧参考，一条链路先跑通。',
    tag: '推荐',
    nodes: [
      { key: 'script', type: 'text', title: '剧本 / 场景描述', prompt: '雨夜，老城区巷口，霓虹在湿地面反光；林见夏撑透明伞回头，浅景深，35mm 胶片质感，冷调高对比。', x: 40, y: 80 },
      { key: 'still', type: 'image', title: '分镜静帧', prompt: '雨夜老城巷口，霓虹倒影，中景，电影感构图', x: 400, y: 60 },
      { key: 'clip', type: 'video', title: '镜头视频', prompt: '镜头缓慢推近，雨线飘落，人物回头，轻微呼吸感', x: 760, y: 60, duration: 5 },
      { key: 'tail', type: 'extract', title: '尾帧参考', x: 1120, y: 60 },
      { key: 'hint', type: 'note', title: '提示', prompt: '先生成静帧审图；定稿后用「图生视频」；尾帧可继续做下一个镜头。', x: 40, y: 360 },
    ],
    edges: [
      { from: 'script', to: 'still', port: 'prompt' },
      { from: 'still', to: 'clip', port: 'first_frame' },
      { from: 'clip', to: 'tail', port: 'video' },
    ],
  },
  {
    key: 'character',
    name: '角色定妆',
    description: '角色描述 → 定妆照（多张候选）→ 高清，适合先建立标准参考。',
    tag: '资产',
    nodes: [
      { key: 'desc', type: 'text', title: '角色描述', prompt: '27 岁女性，黑长直，冷白皮，深色风衣，克制疏离，电影感柔光，干净背景', x: 40, y: 80 },
      { key: 'look', type: 'image', title: '定妆照候选', prompt: '角色定妆照，全身正面站姿，干净背景，清晰五官，稳定服装设定', x: 400, y: 60, count: 2 },
      { key: 'hd', type: 'upscale', title: '定妆高清', prompt: '', x: 780, y: 60 },
      { key: 'hint', type: 'note', title: '提示', prompt: '选中满意的一张，在节点操作里「同步到资产」并设为角色标准参考。', x: 40, y: 360 },
    ],
    edges: [
      { from: 'desc', to: 'look', port: 'prompt' },
      { from: 'look', to: 'hd', port: 'image' },
    ],
  },
  {
    key: 'scene',
    name: '场景空镜',
    description: '场景描述 → 场景静帧 → 空镜视频，适合做环境铺垫与转场。',
    tag: '镜头',
    nodes: [
      { key: 'desc', type: 'text', title: '场景描述', prompt: '城市天台，夜，远处万家灯火，风吹动广告牌，冷调，宽银幕', x: 40, y: 80 },
      { key: 'still', type: 'image', title: '场景静帧', prompt: '城市天台夜景，空镜，广角，电影感', x: 400, y: 60 },
      { key: 'clip', type: 'video', title: '空镜视频', prompt: '缓慢横移，风吹广告牌，雨丝，轻微手持感', x: 760, y: 60, duration: 4 },
    ],
    edges: [
      { from: 'desc', to: 'still', port: 'prompt' },
      { from: 'still', to: 'clip', port: 'first_frame' },
    ],
  },
  {
    key: 'image-to-video',
    name: '图生视频',
    description: '已有图片 → 视频 → 抽尾帧，适合已有静帧资产的镜头。',
    tag: '最小',
    nodes: [
      { key: 'image', type: 'image', title: '输入图片', prompt: '', x: 40, y: 80 },
      { key: 'video', type: 'video', title: '生成视频', prompt: '镜头缓慢推近，轻微呼吸感，电影感', x: 400, y: 60, duration: 5 },
      { key: 'tail', type: 'extract', title: '尾帧', x: 760, y: 60 },
    ],
    edges: [
      { from: 'image', to: 'video', port: 'first_frame' },
      { from: 'video', to: 'tail', port: 'video' },
    ],
  },
];
