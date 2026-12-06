import fs from 'node:fs';
import path from 'node:path';
import type { ModelSpec, PublicModelConfig, TaskErrorCode } from '../shared/types.ts';
import { MODELS } from '../shared/constants.ts';
import { DATA_DIR, ensureDir } from './config.ts';
import { AdapterError, createAdapterForModel, type ModelAdapter } from './model-adapters.ts';

export interface ModelConfig {
  comfy_url: string;
  comfy_enabled: boolean;
  comfy_workflow: string;
  cloud_provider: 'ark' | 'openai';
  cloud_base_url: string;
  cloud_enabled: boolean;
  cloud_image_model: string;
  cloud_video_model: string;
  cloud_chat_model: string;
  cloud_api_key: string;
  /** Tai CLI 通道：用本机 tai 命令行出图（gpt-image-2.5 / wan2.7 等） */
  tai_enabled: boolean;
  tai_command: string;
}

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  comfy_url: 'http://127.0.0.1:8188',
  comfy_enabled: false,
  comfy_workflow: '',
  cloud_provider: 'ark',
  cloud_base_url: 'https://ark.cn-beijing.volces.com/api/v3',
  cloud_enabled: false,
  cloud_image_model: '',
  cloud_video_model: '',
  cloud_chat_model: '',
  cloud_api_key: '',
  tai_enabled: false,
  tai_command: '',
};

const CONFIG_FILE = path.join(DATA_DIR, 'models.json');

export function readModelConfig(): ModelConfig {
  ensureDir(DATA_DIR);
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<ModelConfig>;
    const provider = raw.cloud_provider === 'openai' ? 'openai' : 'ark';
    return {
      ...DEFAULT_MODEL_CONFIG,
      ...raw,
      cloud_provider: provider,
      comfy_enabled: Boolean(raw.comfy_enabled ?? DEFAULT_MODEL_CONFIG.comfy_enabled),
      cloud_enabled: Boolean(raw.cloud_enabled ?? DEFAULT_MODEL_CONFIG.cloud_enabled),
      tai_enabled: Boolean(raw.tai_enabled ?? DEFAULT_MODEL_CONFIG.tai_enabled),
    };
  } catch {
    return { ...DEFAULT_MODEL_CONFIG };
  }
}

export function writeModelConfig(config: ModelConfig): ModelConfig {
  ensureDir(DATA_DIR);
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
  return config;
}

export function patchModelConfig(patch: Partial<ModelConfig>): ModelConfig {
  const current = readModelConfig();
  const next: ModelConfig = { ...current };
  const strings: (keyof ModelConfig)[] = [
    'comfy_url',
    'comfy_workflow',
    'cloud_base_url',
    'cloud_image_model',
    'cloud_video_model',
    'cloud_chat_model',
    'cloud_api_key',
    'tai_command',
  ];
  for (const key of strings) {
    const value = patch[key];
    if (value !== undefined) (next[key] as string) = String(value);
  }
  if (patch.comfy_enabled !== undefined) next.comfy_enabled = Boolean(patch.comfy_enabled);
  if (patch.cloud_enabled !== undefined) next.cloud_enabled = Boolean(patch.cloud_enabled);
  if (patch.tai_enabled !== undefined) next.tai_enabled = Boolean(patch.tai_enabled);
  if (patch.cloud_provider === 'ark' || patch.cloud_provider === 'openai') next.cloud_provider = patch.cloud_provider;
  next.comfy_url = next.comfy_url.trim();
  next.cloud_base_url = next.cloud_base_url.trim();
  return writeModelConfig(next);
}

export function publicModelConfig(): PublicModelConfig {
  const config = readModelConfig();
  const { cloud_api_key, ...rest } = config;
  return { ...rest, cloud_api_key_set: Boolean(cloud_api_key.trim()) };
}

export function resolveModelAdapter(modelKey: string | null | undefined): ModelAdapter | null {
  if (!modelKey) return null;
  const model = MODELS.find((item) => item.key === modelKey);
  if (!model) return null;
  return createAdapterForModel(model, readModelConfig());
}

export function modelsWithStatus(): ModelSpec[] {
  const config = readModelConfig();
  const comfyReady = config.comfy_enabled && Boolean(config.comfy_url.trim()) && Boolean(config.comfy_workflow.trim());
  const cloudReady = config.cloud_enabled && Boolean(config.cloud_api_key.trim()) && Boolean(config.cloud_base_url.trim());
  const taiReady = config.tai_enabled;
  return MODELS.map((model) => {
    if (model.status === 'demo') return model;
    if (model.key.startsWith('tai-')) {
      return taiReady
        ? { ...model, status: 'ready' as const, note: `Tai 通道已启用，将通过本机 ${config.tai_command.trim() || 'tai'} CLI 出图。` }
        : { ...model, status: 'needs_key' as const, note: '未启用 Tai 通道（设置 → 模型管理 → Tai CLI）；未启用时自动回落到演示引擎。' };
    }
    const ready = model.channel === 'local' ? comfyReady : cloudReady;
    if (ready) {
      return {
        ...model,
        status: 'ready' as const,
        note:
          model.channel === 'local'
            ? '已连接本机 ComfyUI；生成会提交工作流并下载真实产物。'
            : `已配置${config.cloud_provider === 'ark' ? '火山方舟' : 'OpenAI 兼容'}云端通道；生成会调用真实 API。`,
      };
    }
    return {
      ...model,
      status: model.channel === 'local' ? ('not_installed' as const) : ('needs_key' as const),
      note:
        model.channel === 'local'
          ? '未启用 ComfyUI（设置 → 模型管理 填地址与工作流模板）；未配置时自动回落到演示引擎。'
          : '未填写 API Key / 模型 ID（设置 → 模型管理）；未配置时自动回落到演示引擎。',
    };
  });
}

export function adapterLabel(modelKey: string | null | undefined): string {
  const adapter = resolveModelAdapter(modelKey);
  if (!adapter) return '演示引擎';
  return `${adapter.label} · 真实模型`;
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  latency_ms: number;
  detail?: string;
}

export async function testConnection(channel: 'comfy' | 'cloud'): Promise<ConnectionTest> {
  const config = readModelConfig();
  const started = Date.now();
  if (channel === 'comfy') {
    if (!config.comfy_url.trim()) return { ok: false, message: '未填写 ComfyUI 地址', latency_ms: 0 };
    try {
      JSON.parse(config.comfy_workflow || '{}');
    } catch (err) {
      return { ok: false, message: `工作流模板不是合法 JSON：${(err as Error).message}`, latency_ms: 0 };
    }
    try {
      const response = await fetch(`${config.comfy_url.replace(/\/+$/, '')}/system_stats`, { signal: AbortSignal.timeout(8000) });
      if (!response.ok) return { ok: false, message: `ComfyUI 返回 HTTP ${response.status}`, latency_ms: Date.now() - started };
      const body = await response.text();
      return { ok: true, message: 'ComfyUI 已连接', latency_ms: Date.now() - started, detail: body.slice(0, 200) };
    } catch (err) {
      return { ok: false, message: `无法连接 ComfyUI：${(err as Error).message}`, latency_ms: Date.now() - started };
    }
  }

  if (!config.cloud_base_url.trim()) return { ok: false, message: '未填写 API Base URL', latency_ms: 0 };
  if (!config.cloud_api_key.trim()) return { ok: false, message: '未填写 API Key', latency_ms: 0 };
  try {
    const response = await fetch(`${config.cloud_base_url.replace(/\/+$/, '')}/models`, {
      headers: { Authorization: `Bearer ${config.cloud_api_key}` },
      signal: AbortSignal.timeout(10000),
    });
    const text = (await response.text()).slice(0, 200);
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: 'API Key 无效或权限不足', latency_ms: Date.now() - started, detail: text };
    }
    if (response.ok) return { ok: true, message: '云端 API 已连接', latency_ms: Date.now() - started, detail: text };
    if (response.status === 404) {
      return { ok: true, message: '服务可达（/models 不存在，将在生成时验证）', latency_ms: Date.now() - started, detail: text };
    }
    return { ok: false, message: `云端返回 HTTP ${response.status}`, latency_ms: Date.now() - started, detail: text };
  } catch (err) {
    return { ok: false, message: `无法连接云端：${(err as Error).message}`, latency_ms: Date.now() - started };
  }
}

export { AdapterError };
export type { TaskErrorCode };
