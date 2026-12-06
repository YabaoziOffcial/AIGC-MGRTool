#!/usr/bin/env node
/**
 * AIGC管理工具 · MCP 服务（stdio）
 * 不直接读写数据库，全部通过本地 REST API 控制平台。
 *
 * 配置：
 *   AIGC_BASE_URL   默认 http://127.0.0.1:4317
 *   AIGC_PROJECT_ID 可选，默认取第一个项目
 *
 * 启动：node mcp/server.mjs
 */
import { createInterface } from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const BASE = (process.env.AIGC_BASE_URL || 'http://127.0.0.1:4317').replace(/\/+$/, '');
const DEFAULT_PROJECT = process.env.AIGC_PROJECT_ID || '';
const SERVER_VERSION = '0.8.0';

const TOOLS = [
  {
    name: 'list_projects',
    description: '列出本地所有漫剧项目（含统计信息）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'list_characters',
    description: '列出项目角色（定妆照、标准参考、资产数量）。',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string', description: '项目 ID，默认取 AIGC_PROJECT_ID 或第一个项目' } },
    },
  },
  {
    name: 'create_character',
    description: '新建一个角色（定妆照 / 标准参考的锚点）。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        name: { type: 'string', description: '角色名' },
        description: { type: 'string', description: '外貌 / 年龄 / 服装 / 气质' },
        style_prompt: { type: 'string', description: '统一风格词' },
      },
      required: ['name'],
    },
  },
  {
    name: 'set_character_reference',
    description: '把某张图片资产设为角色的标准参考（定妆照），后续生成可自动带参考图。',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string' }, character_id: { type: 'string' }, asset_id: { type: 'string' } },
      required: ['character_id', 'asset_id'],
    },
  },
  {
    name: 'list_assets',
    description: '列出项目资产，可按分类 / 角色过滤；返回可直接给多模态 Agent 查看的 URL。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        category: { type: 'string', enum: ['character', 'scene', 'prop', 'style', 'other'] },
        character_id: { type: 'string' },
        limit: { type: 'number', description: '默认 40' },
      },
    },
  },
  {
    name: 'generate_asset',
    description:
      'AI 生成漫剧资产：角色定妆照 / 三视图 / 表情 / 场景 / 道具。生成走任务队列；wait=true 时等待完成并返回资产 URL。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        name: { type: 'string', description: '资产名，例如「林见夏定妆照」' },
        prompt: { type: 'string', description: '画面描述；建议包含外貌、服装、镜头、背景' },
        negative_prompt: { type: 'string' },
        category: { type: 'string', enum: ['character', 'scene', 'prop', 'style', 'other'], description: '默认 character' },
        role: { type: 'string', description: 'look / turnaround / expression / scene / prop' },
        ratio: { type: 'string', description: '16:9 / 9:16 / 1:1 / 4:3 / 3:4' },
        count: { type: 'number', description: '1–4，默认 1' },
        model_key: { type: 'string', description: '图片模型 key；不填用项目默认图片模型' },
        character_id: { type: 'string', description: '绑定角色；配合 use_reference 保持角色一致' },
        use_reference: { type: 'boolean', description: '是否把角色标准参考图传给模型，默认 true' },
        wait: { type: 'boolean', description: '是否等待任务完成，默认 true' },
        wait_seconds: { type: 'number', description: '等待超时，默认 300 秒' },
        include_images: { type: 'boolean', description: '完成后是否把图片本体作为 MCP image content 返回（默认 false）' },
      },
      required: ['prompt'],
    },
  },
  {
    name: 'list_voices',
    description: '列出项目 TTS 音色资产（供应商、voice_id、语言、绑定角色）。',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string' } },
    },
  },
  {
    name: 'create_voice',
    description: '新建 TTS 音色资产：保存供应商与 voice_id，可绑定到角色，后续配音复用。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        name: { type: 'string', description: '音色名称，例如「林见夏 · 清冷女声」' },
        provider: { type: 'string', description: 'ark / openai / custom / demo' },
        voice_id: { type: 'string', description: '供应商侧音色 ID' },
        language: { type: 'string', description: '默认 zh-CN' },
        gender: { type: 'string', description: '女 / 男 / 童声 / 未指定' },
        description: { type: 'string', description: '音色描述与使用建议' },
      },
      required: ['name', 'voice_id'],
    },
  },
  {
    name: 'bind_character_voice',
    description: '把 TTS 音色资产绑定为某个角色的主音色。',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string' }, character_id: { type: 'string' }, voice_asset_id: { type: 'string' } },
      required: ['character_id', 'voice_asset_id'],
    },
  },
  {
    name: 'list_chapters',
    description: '列出项目剧集。',
    inputSchema: { type: 'object', properties: { project_id: { type: 'string' } } },
  },
  {
    name: 'list_shots',
    description: '列出某集分镜（含提示词、状态、当前版本、图片/视频 URL）。',
    inputSchema: {
      type: 'object',
      properties: { project_id: { type: 'string' }, chapter_id: { type: 'string', description: '不填取第一集' } },
    },
  },
  {
    name: 'create_shot',
    description: '新建一条分镜（漫剧镜头）。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        chapter_id: { type: 'string' },
        prompt: { type: 'string' },
        scene_name: { type: 'string' },
        dialogue: { type: 'string' },
        duration_sec: { type: 'number' },
        gen_mode: { type: 'string', enum: ['t2v', 'first_frame', 'first_last', 'reference'] },
      },
      required: ['chapter_id', 'prompt'],
    },
  },
  {
    name: 'update_shot',
    description: '修改分镜提示词 / 场景名 / 台词 / 时长 / 生成模式。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        shot_id: { type: 'string' },
        prompt: { type: 'string' },
        scene_name: { type: 'string' },
        dialogue: { type: 'string' },
        duration_sec: { type: 'number' },
        gen_mode: { type: 'string', enum: ['t2v', 'first_frame', 'first_last', 'reference'] },
      },
      required: ['shot_id'],
    },
  },
  {
    name: 'generate_shot_image',
    description: '分镜先出图（静帧）：用图片模型生成分镜画面，完成后可用 generate_shot_video 图生视频。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        shot_id: { type: 'string' },
        prompt: { type: 'string', description: '不传用分镜当前提示词' },
        model_key: { type: 'string' },
        ratio: { type: 'string' },
        wait: { type: 'boolean', description: '默认 true' },
        wait_seconds: { type: 'number' },
        include_images: { type: 'boolean' },
      },
      required: ['shot_id'],
    },
  },
  {
    name: 'generate_shot_video',
    description: '生成分镜视频；可传入分镜静帧版本 first_frame_version_id 做「图生视频」。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        shot_id: { type: 'string' },
        prompt: { type: 'string' },
        model_key: { type: 'string' },
        gen_mode: { type: 'string', enum: ['t2v', 'first_frame', 'first_last', 'reference'] },
        first_frame_version_id: { type: 'string', description: '用某个分镜版本（图片）作为首帧' },
        duration_sec: { type: 'number' },
        wait: { type: 'boolean', description: '默认 true' },
        wait_seconds: { type: 'number' },
      },
      required: ['shot_id'],
    },
  },
  {
    name: 'get_task',
    description: '查询任务；wait=true 时等待任务结束。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        task_id: { type: 'string' },
        wait: { type: 'boolean' },
        wait_seconds: { type: 'number' },
      },
      required: ['task_id'],
    },
  },
  {
    name: 'upload_asset',
    description: '把本地文件导入资产库（图片 / 视频 / 音频），可同时设置分类与角色绑定。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        file_path: { type: 'string', description: '本机绝对路径' },
        name: { type: 'string' },
        category: { type: 'string', enum: ['character', 'scene', 'prop', 'style', 'other'] },
        role: { type: 'string' },
        character_id: { type: 'string' },
      },
      required: ['file_path'],
    },
  },
  {
    name: 'export_project',
    description: '导出交付包（成片 mp4 / HTML / CSV / SRT / 台词 / 素材清单 / zip）。',
    inputSchema: {
      type: 'object',
      properties: {
        project_id: { type: 'string' },
        items: {
          type: 'array',
          items: { type: 'string' },
          description: '默认 animatic/csv/srt/lines/manifest',
        },
      },
    },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function api(method, pathname, body, raw = false) {
  let response;
  try {
    response = await fetch(`${BASE}${pathname}`, {
      method,
      headers: raw ? {} : body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: raw ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new Error(`无法连接 AIGC管理工具（${BASE}）：${err.message}。请先启动应用（启动AIGC管理工具.bat 或 npm run dev）。`);
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!response.ok) {
    const message = data?.error?.message ?? (typeof data === 'string' ? data : `HTTP ${response.status}`);
    throw new Error(`${message}（HTTP ${response.status}）`);
  }
  return data;
}

async function resolveProject(args = {}) {
  if (args.project_id) return args.project_id;
  if (DEFAULT_PROJECT) return DEFAULT_PROJECT;
  const projects = await api('GET', '/api/projects');
  if (!Array.isArray(projects) || !projects.length) throw new Error('没有项目，请先在 AIGC管理工具 创建项目');
  return projects[0].id;
}

function fileUrl(projectId, relPath) {
  if (!relPath) return null;
  const clean = String(relPath).replaceAll('\\', '/').replace(/^\.?\//, '');
  return `${BASE}/files/${encodeURIComponent(projectId)}/${clean.split('/').map(encodeURIComponent).join('/')}`;
}

function isImagePath(relPath) {
  return Boolean(relPath && /\.(png|jpe?g|webp|gif|svg)$/i.test(relPath));
}

async function waitTask(projectId, taskId, seconds = 300) {
  const deadline = Date.now() + Math.max(5, Math.min(900, seconds)) * 1000;
  while (Date.now() < deadline) {
    const data = await api('GET', `/api/tasks/${encodeURIComponent(taskId)}?project_id=${encodeURIComponent(projectId)}`);
    const task = data.task ?? data;
    if (task.status === 'done') return task;
    if (['failed', 'canceled', 'interrupted'].includes(task.status)) {
      throw new Error(`任务${task.status === 'failed' ? '失败' : '结束'}：${task.error_msg ?? task.stage ?? task.status}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  throw new Error(`任务等待超时（${seconds}s）：${taskId}。可稍后用 get_task 查询。`);
}

async function shotsOf(projectId, chapterId) {
  let chapter = chapterId;
  if (!chapter) {
    const chapters = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/chapters`);
    chapter = chapters?.[0]?.id;
  }
  if (!chapter) throw new Error('项目没有剧集');
  const shots = await api('GET', `/api/chapters/${encodeURIComponent(chapter)}/shots`);
  return { chapterId: chapter, shots };
}

function shotView(projectId, shot) {
  const version = shot.versions?.find((v) => v.id === shot.selected_version_id) ?? shot.versions?.[0] ?? null;
  return {
    id: shot.id,
    no: shot.no,
    scene_name: shot.scene_name,
    dialogue: shot.dialogue,
    prompt: shot.prompt,
    status: shot.status,
    duration_sec: shot.duration_sec,
    gen_mode: shot.gen_mode,
    versions: (shot.versions ?? []).map((v) => ({
      id: v.id,
      kind: isImagePath(v.video_path) ? 'image' : 'video',
      path: v.video_path,
      url: fileUrl(projectId, v.video_path),
      created_at: v.created_at,
    })),
    selected_version: version
      ? { id: version.id, kind: isImagePath(version.video_path) ? 'image' : 'video', path: version.video_path, url: fileUrl(projectId, version.video_path) }
      : null,
  };
}

async function assetContent(projectId, asset) {
  const content = [];
  if (asset?.file_path && isImagePath(asset.file_path)) {
    try {
      const response = await fetch(fileUrl(projectId, asset.file_path));
      if (response.ok) {
        const data = Buffer.from(await response.arrayBuffer()).toString('base64');
        content.push({ type: 'image', data, mimeType: response.headers.get('content-type') || 'image/png' });
      }
    } catch {
      /* 图片读取失败时至少返回文本 */
    }
  }
  return content;
}

async function callTool(name, args = {}) {
  if (name === 'list_projects') return api('GET', '/api/projects');

  if (name === 'list_characters') {
    const projectId = await resolveProject(args);
    return api('GET', `/api/projects/${encodeURIComponent(projectId)}/characters`);
  }

  if (name === 'create_character') {
    const projectId = await resolveProject(args);
    return api('POST', `/api/projects/${encodeURIComponent(projectId)}/characters`, {
      name: args.name,
      description: args.description ?? '',
      style_prompt: args.style_prompt ?? '',
    });
  }

  if (name === 'set_character_reference') {
    const projectId = await resolveProject(args);
    return api('POST', `/api/characters/${encodeURIComponent(args.character_id)}/canonical`, { asset_id: args.asset_id });
  }

  if (name === 'list_assets') {
    const projectId = await resolveProject(args);
    const params = new URLSearchParams();
    if (args.category) params.set('category', args.category);
    if (args.character_id) params.set('character_id', args.character_id);
    const assets = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/assets?${params.toString()}`);
    return assets.slice(0, Math.max(1, Math.min(200, args.limit ?? 40))).map((asset) => ({
      id: asset.id,
      name: asset.name,
      category: asset.category,
      role: asset.role,
      character_id: asset.character_id,
      is_canonical: Boolean(asset.is_canonical),
      kind: asset.kind,
      width: asset.width,
      height: asset.height,
      prompt: asset.prompt,
      url: fileUrl(projectId, asset.file_path),
    }));
  }

  if (name === 'generate_asset') {
    const projectId = await resolveProject(args);
    const category = args.category ?? 'character';
    const payload = {
      name: args.name ?? 'AI 生成资产',
      prompt: args.prompt,
      negative_prompt: args.negative_prompt ?? '',
      category,
      role: args.role ?? (category === 'character' ? 'look' : category),
      ratio: args.ratio ?? (category === 'character' ? '3:4' : category === 'scene' ? '16:9' : '1:1'),
      count: Math.max(1, Math.min(4, Number(args.count ?? 1))),
      model_key: args.model_key,
      character_id: args.character_id ?? null,
      use_reference: args.use_reference !== false,
      client_request_id: randomUUID(),
    };
    const result = await api('POST', `/api/projects/${encodeURIComponent(projectId)}/assets/generate`, payload);
    if (args.wait === false) return { tasks: result.tasks, count: result.count, note: '任务已入队，可用 get_task 查询' };
    const tasks = [];
    for (const item of result.tasks) tasks.push(await waitTask(projectId, item.task_id, args.wait_seconds ?? 300));
    const assets = [];
    for (const item of result.tasks) {
      try {
        const detail = await api('GET', `/api/assets/${encodeURIComponent(item.asset_id)}`);
        assets.push({
          id: detail.id,
          name: detail.name,
          category: detail.category,
          role: detail.role,
          character_id: detail.character_id,
          is_canonical: Boolean(detail.is_canonical),
          width: detail.width,
          height: detail.height,
          path: detail.file_path,
          url: fileUrl(projectId, detail.file_path),
        });
      } catch {
        /* asset 可能尚未入库 */
      }
    }
    const content = [{ type: 'text', text: JSON.stringify({ project_id: projectId, count: assets.length, assets, tasks: tasks.map((t) => ({ id: t.id, status: t.status })) }, null, 2) }];
    if (args.include_images) {
      for (const asset of assets.slice(0, 2)) {
        try {
          content.push(...(await assetContent(projectId, { file_path: asset.path })));
        } catch {
          /* ignore */
        }
      }
    }
    return content;
  }

  if (name === 'list_voices') {
    const projectId = await resolveProject(args);
    const voices = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/voices`);
    const characters = await api('GET', `/api/projects/${encodeURIComponent(projectId)}/characters`);
    return voices.map((voice) => {
      let meta = {};
      try { meta = JSON.parse(voice.params_json || '{}'); } catch { /* ignore */ }
      return {
        id: voice.id,
        name: voice.name,
        provider: meta.provider,
        voice_id: meta.voice_id,
        language: meta.language,
        gender: meta.gender,
        description: meta.description ?? voice.prompt,
        bound_characters: characters.filter((character) => character.voice_asset_id === voice.id).map((character) => character.name),
      };
    });
  }

  if (name === 'create_voice') {
    const projectId = await resolveProject(args);
    return api('POST', `/api/projects/${encodeURIComponent(projectId)}/voices`, {
      name: args.name,
      provider: args.provider ?? 'custom',
      voice_id: args.voice_id,
      language: args.language ?? 'zh-CN',
      gender: args.gender ?? '未指定',
      description: args.description ?? '',
    });
  }

  if (name === 'bind_character_voice') {
    const projectId = await resolveProject(args);
    return api('PATCH', `/api/characters/${encodeURIComponent(args.character_id)}`, { voice_asset_id: args.voice_asset_id });
  }

  if (name === 'list_chapters') {
    const projectId = await resolveProject(args);
    return api('GET', `/api/projects/${encodeURIComponent(projectId)}/chapters`);
  }

  if (name === 'list_shots') {
    const projectId = await resolveProject(args);
    const { chapterId, shots } = await shotsOf(projectId, args.chapter_id);
    return { project_id: projectId, chapter_id: chapterId, shots: shots.map((shot) => shotView(projectId, shot)) };
  }

  if (name === 'create_shot') {
    const projectId = await resolveProject(args);
    const body = {
      prompt: args.prompt,
      scene_name: args.scene_name ?? null,
      dialogue: args.dialogue ?? null,
      duration_sec: args.duration_sec ?? 5,
      gen_mode: args.gen_mode ?? 'first_frame',
    };
    const shot = await api('POST', `/api/chapters/${encodeURIComponent(args.chapter_id)}/shots`, body);
    return shotView(projectId, shot);
  }

  if (name === 'update_shot') {
    const projectId = await resolveProject(args);
    const patch = {};
    for (const key of ['prompt', 'scene_name', 'dialogue', 'duration_sec', 'gen_mode']) {
      if (args[key] !== undefined) patch[key] = args[key];
    }
    const shot = await api('PATCH', `/api/shots/${encodeURIComponent(args.shot_id)}`, patch);
    return shotView(projectId, shot);
  }

  if (name === 'generate_shot_image') {
    const projectId = await resolveProject(args);
    const payload = {
      client_request_id: randomUUID(),
      prompt: args.prompt,
      model_key: args.model_key,
      aspect_ratio: args.ratio,
    };
    const result = await api('POST', `/api/shots/${encodeURIComponent(args.shot_id)}/generate-image`, payload);
    const task = args.wait === false ? result.task : await waitTask(projectId, result.task.id, args.wait_seconds ?? 300);
    if (args.wait === false) return { task, note: '静帧任务已入队，可用 get_task 查询' };
    const { chapterId, shots } = await shotsOf(projectId, task.target_chapter_id);
    const shot = shots.find((item) => item.id === args.shot_id);
    const view = shot ? shotView(projectId, shot) : null;
    const content = [{ type: 'text', text: JSON.stringify({ project_id: projectId, chapter_id: chapterId, task: { id: task.id, status: task.status }, shot: view }, null, 2) }];
    if (args.include_images && view?.selected_version?.url) {
      try {
        const response = await fetch(view.selected_version.url);
        if (response.ok) content.push({ type: 'image', data: Buffer.from(await response.arrayBuffer()).toString('base64'), mimeType: response.headers.get('content-type') || 'image/png' });
      } catch {
        /* ignore */
      }
    }
    return content;
  }

  if (name === 'generate_shot_video') {
    const projectId = await resolveProject(args);
    const payload = {
      client_request_id: randomUUID(),
      prompt: args.prompt,
      model_key: args.model_key,
      gen_mode: args.first_frame_version_id ? 'first_frame' : args.gen_mode,
      first_frame_version_id: args.first_frame_version_id,
      duration_sec: args.duration_sec,
    };
    const result = await api('POST', `/api/shots/${encodeURIComponent(args.shot_id)}/generate`, payload);
    const task = args.wait === false ? result.task : await waitTask(projectId, result.task.id, args.wait_seconds ?? 300);
    if (args.wait === false) return { task, quote: result.quote, note: '视频任务已入队，可用 get_task 查询' };
    const { chapterId, shots } = await shotsOf(projectId, task.target_chapter_id);
    const shot = shots.find((item) => item.id === args.shot_id);
    return { project_id: projectId, chapter_id: chapterId, task: { id: task.id, status: task.status }, shot: shot ? shotView(projectId, shot) : null };
  }

  if (name === 'get_task') {
    const projectId = await resolveProject(args);
    if (args.wait === false) {
      const data = await api('GET', `/api/tasks/${encodeURIComponent(args.task_id)}?project_id=${encodeURIComponent(projectId)}`);
      return data.task ?? data;
    }
    return waitTask(projectId, args.task_id, args.wait_seconds ?? 300);
  }

  if (name === 'upload_asset') {
    const projectId = await resolveProject(args);
    if (!args.file_path || !fs.existsSync(args.file_path)) throw new Error(`文件不存在：${args.file_path}`);
    const buffer = fs.readFileSync(args.file_path);
    // name 必须是真实文件名（上传接口按它判扩展名），显示名走 display_name
    const fileName = path.basename(args.file_path);
    const displayName = args.name || path.basename(args.file_path, path.extname(fileName));
    const query = new URLSearchParams({ name: fileName, display_name: displayName });
    const asset = await api(
      'POST',
      `/api/projects/${encodeURIComponent(projectId)}/assets/upload?${query.toString()}`,
      buffer,
      true,
    );
    const patch = {};
    if (args.category) patch.category = args.category;
    if (args.role) patch.role = args.role;
    if (args.character_id) patch.character_id = args.character_id;
    const updated = Object.keys(patch).length ? await api('PATCH', `/api/assets/${encodeURIComponent(asset.id)}`, patch) : asset;
    return { ...updated, url: fileUrl(projectId, updated.file_path) };
  }

  if (name === 'export_project') {
    const projectId = await resolveProject(args);
    const record = await api('POST', `/api/projects/${encodeURIComponent(projectId)}/exports`, {
      items: args.items ?? ['animatic', 'csv', 'srt', 'lines', 'manifest'],
    });
    return {
      id: record.id,
      label: record.label,
      zip_url: fileUrl(projectId, record.path),
      folder: record.folder_path,
      video_url: record.video_path ? fileUrl(projectId, record.video_path) : null,
      html_url: record.folder_path ? fileUrl(projectId, `${record.folder_path}/成片.html`) : null,
      file_size: record.file_size,
    };
  }

  throw new Error(`未知工具：${name}`);
}

function toolResult(content, isError = false) {
  const isContent =
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((item) => item && typeof item === 'object' && ['text', 'image', 'resource'].includes(item.type));
  return {
    content: isContent ? content : [{ type: 'text', text: typeof content === 'string' ? content : JSON.stringify(content, null, 2) }],
    isError,
  };
}

async function handle(request) {
  const { id, method, params } = request;
  try {
    if (method === 'initialize') {
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'aigc-mgr-tool-mcp', version: SERVER_VERSION },
          instructions:
            'AIGC管理工具 本地漫剧制片台 MCP。先用 list_projects 指定项目；generate_asset 可生成角色定妆照/场景/道具（wait=true 返回资产 URL），generate_shot_image 先出静帧，再用 generate_shot_video + first_frame_version_id 图生视频。所有写操作直接落在本地项目里。',
        },
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return;
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments ?? {};
      const result = await callTool(name, args);
      return send({ jsonrpc: '2.0', id, result: toolResult(result) });
    }
    if (id !== undefined) {
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (err) {
    if (id !== undefined) send({ jsonrpc: '2.0', id, result: toolResult(`错误：${err.message}`, true) });
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let request;
  try {
    request = JSON.parse(text);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  void handle(request);
});
process.stderr.write(`[aigc-mgr-tool-mcp] 已启动，API: ${BASE}${DEFAULT_PROJECT ? `，默认项目: ${DEFAULT_PROJECT}` : ''}\n`);
