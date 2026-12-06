import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ModelConfig } from './model-config.ts';
import type { ModelSpec, TaskErrorCode } from '../shared/types.ts';

export interface GenerateInput {
  kind: 'image' | 'video';
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  ratio: string;
  seed: number;
  durationSec: number;
  firstFrame?: { data: Buffer; ext: string } | null;
  references?: { data: Buffer; ext: string; name?: string }[];
}

export interface AdapterResult {
  data: Buffer;
  ext: string;
  mime: string;
  meta: Record<string, unknown>;
}

export interface ModelAdapter {
  id: string;
  label: string;
  channel: 'local' | 'cloud';
  generate: (input: GenerateInput, onStage: (stage: string, progress: number) => void) => Promise<AdapterResult>;
}

export class AdapterError extends Error {
  code: TaskErrorCode;
  constructor(code: TaskErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/mp4',
};

function extOf(nameOrUrl: string): string {
  const clean = nameOrUrl.split('?')[0] ?? '';
  const match = /\.([a-z0-9]{2,5})$/i.exec(clean);
  return (match?.[1] ?? '').toLowerCase();
}

function mimeOf(ext: string, fallback = 'application/octet-stream'): string {
  return EXT_MIME[ext] ?? fallback;
}

function httpError(status: number, text: string): AdapterError {
  const body = text.slice(0, 300);
  if (status === 429) return new AdapterError('QUOTA', `额度或并发超限（HTTP 429）：${body}`);
  if (status === 401 || status === 403) return new AdapterError('PARAM', `API Key 无效或权限不足（HTTP ${status}）：${body}`);
  if (status >= 500) return new AdapterError('NETWORK', `上游服务错误（HTTP ${status}）：${body}`);
  if (/moderation|policy|sensitive|violat|审核|违规/i.test(body)) return new AdapterError('MODERATION', `内容审核未通过：${body}`);
  if (status >= 400) return new AdapterError('PARAM', `请求被拒绝（HTTP ${status}）：${body}`);
  return new AdapterError('NETWORK', `上游返回异常（HTTP ${status}）：${body}`);
}

async function request(url: string, init: RequestInit, timeoutMs = 120_000): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new AdapterError('NETWORK', `连接失败：${(err as Error).message}`);
  }
  if (!response.ok) throw httpError(response.status, await response.text());
  return response;
}

async function requestJson<T>(url: string, init: RequestInit, timeoutMs = 120_000): Promise<T> {
  const response = await request(url, init, timeoutMs);
  try {
    return (await response.json()) as T;
  } catch {
    throw new AdapterError('NETWORK', '上游返回的不是 JSON');
  }
}

async function download(url: string, timeoutMs = 300_000): Promise<Buffer> {
  const response = await request(url, { method: 'GET' }, timeoutMs);
  const array = await response.arrayBuffer();
  return Buffer.from(array);
}

async function downloadOrDecode(value: string): Promise<Buffer> {
  if (/^https?:\/\//i.test(value)) return download(value);
  return Buffer.from(value, 'base64');
}

function toDataUrl(data: Buffer, ext: string): string {
  return `data:${mimeOf(ext, 'image/png')};base64,${data.toString('base64')}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/* ───────────────────────── 本地 ComfyUI ───────────────────────── */

function injectWorkflow(template: string, input: GenerateInput, images: Record<string, string> = {}): Record<string, unknown> {
  if (!template.trim()) throw new AdapterError('PARAM', '未配置 ComfyUI 工作流模板（设置 → 模型管理）');
  const stringValue = (value: string) => JSON.stringify(value).slice(1, -1);
  const filled = template
    .replaceAll('{{prompt}}', stringValue(input.prompt))
    .replaceAll('{{negative}}', stringValue(input.negativePrompt ?? ''))
    .replaceAll('{{seed}}', String(Math.round(input.seed) || 1))
    .replaceAll('{{width}}', String(input.width))
    .replaceAll('{{height}}', String(input.height))
    .replaceAll('{{duration}}', String(input.durationSec))
    .replaceAll('{{ratio}}', stringValue(input.ratio))
    .replaceAll('{{first_frame}}', stringValue(images.first_frame ?? ''))
    .replaceAll('{{reference_image}}', stringValue(images.reference_image ?? ''))
    .replaceAll('{{reference_image_2}}', stringValue(images.reference_image_2 ?? ''))
    .replaceAll('{{reference_image_3}}', stringValue(images.reference_image_3 ?? ''));
  try {
    const parsed = JSON.parse(filled);
    if (!parsed || typeof parsed !== 'object') throw new Error('not object');
    return parsed as Record<string, unknown>;
  } catch (err) {
    throw new AdapterError('PARAM', `ComfyUI 工作流模板不是合法 JSON：${(err as Error).message}`);
  }
}

export class ComfyAdapter implements ModelAdapter {
  id = 'comfyui';
  label = 'ComfyUI';
  channel = 'local' as const;
  private config: ModelConfig;
  constructor(config: ModelConfig) {
    this.config = config;
  }

  private get base() {
    return this.config.comfy_url.replace(/\/+$/, '');
  }

  private async uploadImage(data: Buffer, ext: string): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(data)], { type: mimeOf(ext, 'image/png') }), `aigc-mgr-tool-ref-${Date.now()}.${ext || 'png'}`);
    form.append('overwrite', 'true');
    let response: Response;
    try {
      response = await fetch(`${this.base}/upload/image`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
    } catch (err) {
      throw new AdapterError('NETWORK', `上传参考图到 ComfyUI 失败：${(err as Error).message}`);
    }
    if (!response.ok) throw httpError(response.status, await response.text());
    const body = (await response.json()) as { name?: string; subfolder?: string };
    if (!body.name) throw new AdapterError('NETWORK', 'ComfyUI 上传参考图未返回文件名');
    return body.subfolder ? `${body.subfolder}/${body.name}` : body.name;
  }

  async generate(input: GenerateInput, onStage: (stage: string, progress: number) => void): Promise<AdapterResult> {
    const images: Record<string, string> = {};
    if (input.firstFrame) {
      onStage('上传首帧', 0.15);
      images.first_frame = await this.uploadImage(input.firstFrame.data, input.firstFrame.ext);
    }
    const refs = (input.references ?? []).slice(0, 3);
    for (let index = 0; index < refs.length; index++) {
      onStage('上传参考图', 0.18);
      const key = index === 0 ? 'reference_image' : `reference_image_${index + 1}`;
      images[key] = await this.uploadImage(refs[index].data, refs[index].ext);
    }
    const workflow = injectWorkflow(this.config.comfy_workflow, input, images);
    const startedAt = Date.now();
    onStage('提交 ComfyUI', 0.25);
    const submit = await requestJson<{ prompt_id?: string; error?: unknown }>(
      `${this.base}/prompt`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: `aigc-mgr-tool-${Date.now()}` }),
      },
      60_000,
    );
    if (!submit.prompt_id) throw new AdapterError('PARAM', `ComfyUI 未返回 prompt_id：${JSON.stringify(submit).slice(0, 200)}`);

    const deadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(1500);
      onStage('ComfyUI 渲染中', 0.45);
      const history = await requestJson<Record<string, { outputs?: Record<string, { images?: OutputItem[]; gifs?: OutputItem[]; videos?: OutputItem[] }> }>>(
        `${this.base}/history/${encodeURIComponent(submit.prompt_id)}`,
        { method: 'GET' },
        30_000,
      );
      const entry = history[submit.prompt_id];
      if (!entry?.outputs) continue;
      let picked: OutputItem | null = null;
      for (const output of Object.values(entry.outputs)) {
        picked = [...(output.images ?? []), ...(output.videos ?? []), ...(output.gifs ?? [])][0] ?? picked;
        if (picked) break;
      }
      if (!picked?.filename) continue;
      onStage('下载产物', 0.75);
      const query = new URLSearchParams({
        filename: picked.filename,
        subfolder: picked.subfolder ?? '',
        type: picked.type ?? 'output',
      });
      const data = await download(`${this.base}/view?${query.toString()}`);
      const ext = extOf(picked.filename) || (input.kind === 'video' ? 'mp4' : 'png');
      return {
        data,
        ext,
        mime: mimeOf(ext, input.kind === 'video' ? 'video/mp4' : 'image/png'),
        meta: { adapter: this.id, prompt_id: submit.prompt_id, filename: picked.filename, latency_ms: Date.now() - startedAt },
      };
    }
    throw new AdapterError('NETWORK', 'ComfyUI 渲染超时（15 分钟）');
  }
}

interface OutputItem {
  filename?: string;
  subfolder?: string;
  type?: string;
}

/* ───────────────────────── 云端 API ───────────────────────── */

export class CloudAdapter implements ModelAdapter {
  id: string;
  label: string;
  channel = 'cloud' as const;
  private config: ModelConfig;
  private model: ModelSpec;
  constructor(config: ModelConfig, model: ModelSpec) {
    this.config = config;
    this.model = model;
    this.id = config.cloud_provider === 'ark' ? 'ark' : 'openai';
    this.label = config.cloud_provider === 'ark' ? '火山方舟' : 'OpenAI 兼容 API';
  }

  private get base() {
    return this.config.cloud_base_url.replace(/\/+$/, '');
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.config.cloud_api_key}`,
      'Content-Type': 'application/json',
    };
  }

  private modelId(): string {
    const id = this.model.kind === 'image' ? this.config.cloud_image_model : this.config.cloud_video_model;
    if (!id.trim()) throw new AdapterError('PARAM', `未配置${this.model.kind === 'image' ? '图片' : '视频'}模型 ID（设置 → 模型管理）`);
    return id.trim();
  }

  async generate(input: GenerateInput, onStage: (stage: string, progress: number) => void): Promise<AdapterResult> {
    if (!this.config.cloud_api_key.trim()) throw new AdapterError('PARAM', '未填写云端 API Key（设置 → 模型管理）');
    if (!this.base) throw new AdapterError('PARAM', '未填写云端 API Base URL');
    return this.config.cloud_provider === 'ark' ? this.generateArk(input, onStage) : this.generateOpenAI(input, onStage);
  }

  private async generateArk(input: GenerateInput, onStage: (stage: string, progress: number) => void): Promise<AdapterResult> {
    const startedAt = Date.now();
    const model = this.modelId();
    if (input.kind === 'image') {
      onStage('提交云端生图', 0.3);
      const reference = input.firstFrame ?? input.references?.[0];
      const body: Record<string, unknown> = {
        model,
        prompt: input.prompt,
        size: `${input.width}x${input.height}`,
        response_format: 'b64_json',
        watermark: false,
      };
      if (reference) body.image = toDataUrl(reference.data, reference.ext);
      const response = await requestJson<{ data?: { b64_json?: string; url?: string }[] }>(
        `${this.base}/images/generations`,
        {
          method: 'POST',
          headers: this.headers(),
          body: JSON.stringify(body),
        },
        180_000,
      );
      const first = response.data?.[0];
      if (!first?.b64_json && !first?.url) throw new AdapterError('NETWORK', '云端未返回图片数据');
      onStage('下载图片', 0.8);
      const data = await downloadOrDecode(first.b64_json ?? first.url ?? '');
      return { data, ext: 'png', mime: 'image/png', meta: { adapter: this.id, model, latency_ms: Date.now() - startedAt } };
    }

    const duration = Math.max(2, Math.min(12, Math.round(input.durationSec)));
    const text = `${input.prompt} --resolution 720p --duration ${duration} --ratio ${input.ratio}`;
    const content: Record<string, unknown>[] = [{ type: 'text', text }];
    if (input.firstFrame) {
      content.push({ type: 'image_url', image_url: { url: toDataUrl(input.firstFrame.data, input.firstFrame.ext) }, role: 'first_frame' });
    }
    onStage('提交云端视频任务', 0.2);
    const created = await requestJson<{ id?: string }>(
      `${this.base}/contents/generations/tasks`,
      { method: 'POST', headers: this.headers(), body: JSON.stringify({ model, content }) },
      120_000,
    );
    if (!created.id) throw new AdapterError('PARAM', `云端未返回任务 ID：${JSON.stringify(created).slice(0, 200)}`);
    const url = await this.pollArk(created.id, onStage);
    const data = await download(url);
    const ext = extOf(url) || 'mp4';
    return {
      data,
      ext,
      mime: mimeOf(ext, 'video/mp4'),
      meta: { adapter: this.id, model, task_id: created.id, latency_ms: Date.now() - startedAt },
    };
  }

  private async pollArk(taskId: string, onStage: (stage: string, progress: number) => void): Promise<string> {
    const deadline = Date.now() + 20 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(2500);
      onStage('云端生成中', 0.5);
      const status = await requestJson<{
        status?: string;
        error?: { message?: string };
        content?: { video_url?: string };
        output?: { video_url?: string };
      }>(`${this.base}/contents/generations/tasks/${encodeURIComponent(taskId)}`, { method: 'GET', headers: this.headers() }, 60_000);
      const state = (status.status ?? '').toLowerCase();
      const videoUrl = status.content?.video_url ?? status.output?.video_url;
      if (videoUrl) return videoUrl;
      if (['failed', 'error', 'canceled', 'cancelled'].includes(state)) {
        throw new AdapterError('NETWORK', `云端任务失败：${status.error?.message ?? state}`);
      }
    }
    throw new AdapterError('NETWORK', '云端视频生成超时（20 分钟）');
  }

  private async generateOpenAI(input: GenerateInput, onStage: (stage: string, progress: number) => void): Promise<AdapterResult> {
    const startedAt = Date.now();
    const model = this.modelId();
    if (input.kind === 'image') {
      onStage('提交云端生图', 0.3);
      const reference = input.firstFrame ?? input.references?.[0];
      let response: { data?: { b64_json?: string; url?: string }[] };
      if (reference) {
        const form = new FormData();
        form.append('model', model);
        form.append('prompt', input.prompt);
        form.append('size', `${input.width}x${input.height}`);
        form.append('response_format', 'b64_json');
        form.append('image', new Blob([new Uint8Array(reference.data)], { type: mimeOf(reference.ext, 'image/png') }), `reference.${reference.ext || 'png'}`);
        response = await requestJson<{ data?: { b64_json?: string; url?: string }[] }>(
          `${this.base}/images/edits`,
          { method: 'POST', headers: { Authorization: `Bearer ${this.config.cloud_api_key}` }, body: form },
          180_000,
        );
      } else {
        response = await requestJson<{ data?: { b64_json?: string; url?: string }[] }>(
          `${this.base}/images/generations`,
          {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify({ model, prompt: input.prompt, n: 1, size: `${input.width}x${input.height}`, response_format: 'b64_json' }),
          },
          180_000,
        );
      }
      const first = response.data?.[0];
      if (!first?.b64_json && !first?.url) throw new AdapterError('NETWORK', '云端未返回图片数据');
      const data = await downloadOrDecode(first.b64_json ?? first.url ?? '');
      return { data, ext: 'png', mime: 'image/png', meta: { adapter: this.id, model, latency_ms: Date.now() - startedAt } };
    }
    onStage('提交云端视频任务', 0.2);
    const videoBody: Record<string, unknown> = { model, prompt: input.prompt, duration: Math.round(input.durationSec), size: `${input.width}x${input.height}` };
    if (input.firstFrame) videoBody.image = toDataUrl(input.firstFrame.data, input.firstFrame.ext);
    const created = await requestJson<{ id?: string; task_id?: string }>(
      `${this.base}/videos/generations`,
      {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(videoBody),
      },
      120_000,
    );
    const id = created.id ?? created.task_id;
    if (!id) throw new AdapterError('PARAM', '云端未返回视频任务 ID');
    const deadline = Date.now() + 20 * 60 * 1000;
    while (Date.now() < deadline) {
      await sleep(2500);
      onStage('云端生成中', 0.5);
      const status = await requestJson<{ status?: string; url?: string; video_url?: string; data?: { url?: string }[]; error?: { message?: string } }>(
        `${this.base}/videos/generations/${encodeURIComponent(id)}`,
        { method: 'GET', headers: this.headers() },
        60_000,
      );
      const state = (status.status ?? '').toLowerCase();
      const videoUrl = status.url ?? status.video_url ?? status.data?.[0]?.url;
      if (videoUrl) {
        const data = await download(videoUrl);
        return { data, ext: extOf(videoUrl) || 'mp4', mime: 'video/mp4', meta: { adapter: this.id, model, task_id: id, latency_ms: Date.now() - startedAt } };
      }
      if (['failed', 'error', 'canceled', 'cancelled'].includes(state)) {
        throw new AdapterError('NETWORK', `云端任务失败：${status.error?.message ?? state}`);
      }
    }
    throw new AdapterError('NETWORK', '云端视频生成超时（20 分钟）');
  }
}

/* ───────────────────────── Tai CLI 通道 ───────────────────────── */

/** 平台模型 key → tai CLI 的 --model 参数 */
const TAI_CLI_MODEL: Record<string, string> = {
  'tai-gpt-image-2.5': 'gpt-image-2.5-flare',
  'tai-wan2.7': 'wan2.7-image',
};

/** 跑一次 tai 命令，返回 stdout；Windows 下统一走 cmd /c 以兼容 .cmd 包装。
 *  输出走临时文件而不是管道：既避开受限环境里 pipes 的 EPERM，也没有 maxBuffer 上限。 */
function runTai(command: string, args: string[], timeoutMs = 300_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const outFile = path.join(os.tmpdir(), `tai-out-${stamp}.log`);
    const errFile = path.join(os.tmpdir(), `tai-err-${stamp}.log`);
    const outFd = fs.openSync(outFile, 'w');
    const errFd = fs.openSync(errFile, 'w');
    const cleanup = () => {
      for (const file of [outFile, errFile]) {
        try {
          fs.unlinkSync(file);
        } catch {
          /* 忽略 */
        }
      }
    };
    const isWin = process.platform === 'win32';
    const bin = isWin ? process.env.ComSpec || 'cmd.exe' : command;
    const argv = isWin ? ['/c', command, ...args] : args;
    const child = spawn(bin, argv, { windowsHide: true, stdio: ['ignore', outFd, errFd] });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        /* 忽略 */
      }
      cleanup();
      reject(new AdapterError('NETWORK', `Tai 调用超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      reject(new AdapterError('NETWORK', `Tai 进程启动失败：${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const read = (file: string) => {
        try {
          return fs.readFileSync(file, 'utf8');
        } catch {
          return '';
        }
      };
      const stdout = read(outFile);
      const stderr = read(errFile);
      cleanup();
      try {
        fs.closeSync(outFd);
        fs.closeSync(errFd);
      } catch {
        /* 忽略 */
      }
      if (code !== 0) {
        const detail = String(stderr || stdout || `exit ${code}`).trim().slice(-400);
        const errorCode: TaskErrorCode = /401|403|unauthor|permission/i.test(detail)
          ? 'PARAM'
          : /429|quota|limit/i.test(detail)
            ? 'QUOTA'
            : 'NETWORK';
        reject(new AdapterError(errorCode, `Tai 调用失败：${detail}`));
        return;
      }
      resolve(stdout);
    });
  });
}

class TaiAdapter implements ModelAdapter {
  id = 'tai';
  label = 'Tai CLI';
  channel = 'cloud' as const;
  private config: ModelConfig;
  private model: ModelSpec;

  constructor(config: ModelConfig, model: ModelSpec) {
    this.config = config;
    this.model = model;
  }

  async generate(input: GenerateInput, onStage: (stage: string, progress: number) => void): Promise<AdapterResult> {
    const startedAt = Date.now();
    const cliModel = TAI_CLI_MODEL[this.model.key] ?? 'gpt-image-2.5-flare';
    if (input.kind !== 'image') throw new AdapterError('PARAM', 'Tai 通道目前只接图片模型');
    onStage('调用 Tai 出图', 0.35);

    const args = ['aigc', 'image', input.prompt, '--model', cliModel, '--size', `${input.width}x${input.height}`];
    const references = [
      ...(input.firstFrame ? [input.firstFrame] : []),
      ...(input.references ?? []),
    ].slice(0, 3);
    const tempFiles: string[] = [];
    try {
      references.forEach((ref, index) => {
        const file = path.join(os.tmpdir(), `tai-ref-${Date.now()}-${index}.${ref.ext || 'png'}`);
        fs.writeFileSync(file, ref.data);
        tempFiles.push(file);
        args.push('--image', file);
      });
      const stdout = await runTai(this.config.tai_command.trim() || 'tai', args);
      const urls = [...stdout.matchAll(/https?:\/\/[^\s"'<>]+\.(?:png|jpe?g|webp)/gi)].map((match) => match[0]);
      if (!urls.length) throw new AdapterError('NETWORK', `Tai 未返回图片地址：${stdout.trim().slice(-300)}`);
      onStage('下载 Tai 产物', 0.8);
      const url = urls[0];
      const data = await download(url);
      const ext = extOf(url) || 'png';
      return {
        data,
        ext,
        mime: mimeOf(ext, 'image/png'),
        meta: { adapter: 'tai', cli_model: cliModel, latency_ms: Date.now() - startedAt, source_url: url },
      };
    } finally {
      for (const file of tempFiles) {
        try {
          fs.unlinkSync(file);
        } catch {
          /* 临时文件清理失败可忽略 */
        }
      }
    }
  }
}

/* ───────────────────────── 工厂 ───────────────────────── */

export function createAdapterForModel(model: ModelSpec, config: ModelConfig): ModelAdapter | null {
  if (model.status === 'demo') return null;
  if (model.key.startsWith('tai-')) {
    if (!config.tai_enabled) return null;
    return new TaiAdapter(config, model);
  }
  if (model.channel === 'local') {
    if (!config.comfy_enabled || !config.comfy_url.trim()) return null;
    return new ComfyAdapter(config);
  }
  if (!config.cloud_enabled || !config.cloud_api_key.trim() || !config.cloud_base_url.trim()) return null;
  return new CloudAdapter(config, model);
}
