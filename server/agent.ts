/**
 * 画布常驻 Agent：把一句话变成画布上的动作。
 *
 * 两种模式：
 *  1. 真实模型（配置了云端 API Key 时）：OpenAI 兼容 /chat/completions，要求模型输出 JSON 动作
 *  2. 本地规则（未配置时）：用意图关键词直接产出动作，明确标注为「本地规则」
 *
 * 动作本身由前端用现有画布 API 执行，服务端只做「理解 + 规划」，不直接改画布。
 */
import type { AgentAction, AgentMessage, AgentReply } from '../shared/types.ts';
import { all, db, get } from './db.ts';
import { readModelConfig } from './model-config.ts';

const CHAT_TIMEOUT_MS = 30000;
const MAX_ACTIONS = 6;

const ACTION_TYPES = new Set(['create_node', 'generate', 'update_prompt', 'connect', 'delete_node', 'sync_assets', 'auto_layout', 'open_node']);

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** 画布现状摘要，给模型当上下文 */
export function canvasContext(projectId: string, canvasId: string | null): string {
  if (!canvasId) return '当前没有打开画布。';
  try {
    const database = db(projectId);
    const canvas = database.prepare('SELECT id, name FROM canvas WHERE id = ?').get(canvasId) as
      | { id: string; name: string }
      | undefined;
    if (!canvas) return '当前没有打开画布。';
    const nodes = all<{ id: string; type: string; title: string | null; status: string }>(
      database,
      'SELECT id, type, title, status FROM node WHERE canvas_id = ? ORDER BY created_at',
      canvasId,
    );
    const list = nodes
      .slice(0, 40)
      .map((node, index) => `${index + 1}. ${node.title ?? '未命名'}（${node.type} / ${node.status}）`)
      .join('\n');
    return `当前画布「${canvas.name}」，共 ${nodes.length} 个节点：\n${list || '（空画布）'}`;
  } catch {
    return '画布信息读取失败。';
  }
}

/** 单个节点的上下文，给节点级 Agent 用 */
export function nodeContext(projectId: string, nodeId: string | null): string {
  if (!nodeId) return '';
  try {
    const database = db(projectId);
    const node = get<{ id: string; type: string; title: string | null; status: string; data_json: string }>(
      database,
      'SELECT id, type, title, status, data_json FROM node WHERE id = ?',
      nodeId,
    );
    if (!node) return '当前节点不存在（可能已被删除）。';
    const data = safeJson<Record<string, unknown>>(node.data_json, {});
    const versions = all<{ id: string; kind: string; batch_id: string | null; selected: number; created_at: number }>(
      database,
      'SELECT id, kind, batch_id, selected, created_at FROM node_version WHERE node_id = ? ORDER BY created_at DESC LIMIT 12',
      node.id,
    );
    const selected = versions.find((version) => version.selected === 1) ?? versions[0] ?? null;
    const neighbours = all<{ src_id: string; dst_id: string; src_title: string | null; dst_title: string | null; dst_port: string }>(
      database,
      `SELECT e.src_id, e.dst_id, s.title AS src_title, d.title AS dst_title, e.dst_port
         FROM edge e
         LEFT JOIN node s ON s.id = e.src_id
         LEFT JOIN node d ON d.id = e.dst_id
        WHERE e.src_id = ? OR e.dst_id = ?
        LIMIT 12`,
      node.id,
      node.id,
    );
    const prompt = typeof data.prompt === 'string' ? data.prompt : typeof data.text === 'string' ? data.text : '';
    return [
      `当前聚焦节点：${node.title ?? '未命名'}（${node.type} / ${node.status}），node_id=${node.id}。`,
      prompt ? `节点提示词：${prompt.slice(0, 600)}` : '节点还没有提示词。',
      selected ? `已有 ${versions.length} 个版本，当前版本是 ${selected.kind}${selected.batch_id ? '（多图组）' : ''}。` : '还没有生成版本。',
      neighbours.length
        ? `相邻节点：${neighbours.map((edge) => `${edge.src_title ?? edge.src_id} → ${edge.dst_title ?? edge.dst_id}（${edge.dst_port}）`).join('；')}`
        : '没有连线。',
      '用户是在和这个节点对话：默认只修改/生成这个节点；除非用户明确说别的节点。',
    ].join('\n');
  } catch {
    return '节点信息读取失败。';
  }
}

function nodeRuleReply(text: string, projectId: string, nodeId: string | null): AgentReply {
  const node = nodeId
    ? get<{ id: string; type: string; title: string | null; data_json: string }>(db(projectId), 'SELECT id, type, title, data_json FROM node WHERE id = ?', nodeId)
    : null;
  if (!node) return { reply: '这个节点已经不存在了。', actions: [], mode: 'rule' };
  const title = node.title ?? '未命名节点';
  const raw = String(text ?? '').trim();
  const promptMatch = /(?:提示词|prompt)\s*(?:改成|换成|改为|设为|更新为|替换为)[：:\s]*([\s\S]+)/i.exec(raw);
  if (promptMatch?.[1]?.trim()) {
    const prompt = promptMatch[1].trim();
    return {
      reply: `把「${title}」的提示词改成：${prompt.slice(0, 60)}`,
      actions: [{ type: 'update_prompt', node_id: node.id, prompt }],
      mode: 'rule',
    };
  }
  if (/(删除|删掉|移除)/.test(raw)) {
    return { reply: `删除当前节点「${title}」。`, actions: [{ type: 'delete_node', node_id: node.id }], mode: 'rule' };
  }
  const retry = /(重新生成|重生成|重跑|再生成|再来一|换一版|换一张|再出)/.test(raw);
  if (/(生成|出图|出片|画一|画张|做一张|来一张)/.test(raw) || retry) {
    const pureRetry = /^(重新生成|重生成|重跑|再生成|再来一版|再来一张|换一版|换一张|重新出图)[。！!\s]*$/.test(raw);
    const prompt = pureRetry ? '' : pickPrompt(raw);
    const count = pickCount(raw);
    const actions: AgentAction[] = [];
    if (prompt) actions.push({ type: 'update_prompt', node_id: node.id, prompt });
    actions.push({ type: 'generate', node_id: node.id, count });
    return {
      reply: `${prompt ? `先把提示词改成「${prompt.slice(0, 40)}」，再` : '直接'}重新生成「${title}」${count ? `（${count} 张一组）` : ''}。`,
      actions,
      mode: 'rule',
    };
  }
  if (/(多张|张数|一组|出\\s*\\d+\\s*张|\\d+\\s*张|几张)/.test(raw)) {
    const count = pickCount(raw) ?? 3;
    return { reply: `把「${title}」按 ${count} 张一组重新生成。`, actions: [{ type: 'generate', node_id: node.id, count }], mode: 'rule' };
  }
  if (/(详情|设置|参数|版本)/.test(raw)) {
    return { reply: `打开「${title}」的节点详情，可以改模型、比例、版本与首尾帧。`, actions: [{ type: 'open_node', node_id: node.id }], mode: 'rule' };
  }
  return {
    reply: `我现在只和「${title}」这个节点对话（本地规则模式）。可以说：\n·「重新生成」\n·「提示词改成 雨夜天台，红衣女孩」\n·「出 3 张」\n·「删除这个节点」\n·「打开详情」`,
    actions: [],
    mode: 'rule',
  };
}

function clampActions(actions: AgentAction[]): AgentAction[] {
  return actions
    .filter((action) => action && typeof action === 'object' && ACTION_TYPES.has(String((action as { type?: string }).type)))
    .slice(0, MAX_ACTIONS)
    .map((action) => {
      if (action.type === 'create_node') {
        const nodeType = action.node_type === 'video' ? 'video' : action.node_type === 'text' ? 'text' : 'image';
        return {
          type: 'create_node',
          node_type: nodeType,
          title: action.title ? String(action.title).slice(0, 40) : undefined,
          prompt: action.prompt ? String(action.prompt).slice(0, 2000) : undefined,
          count: action.count ? Math.min(4, Math.max(1, Number(action.count) || 1)) : undefined,
        };
      }
      if (action.type === 'generate') {
        return {
          type: 'generate',
          node_id: action.node_id ? String(action.node_id) : undefined,
          node_title: action.node_title ? String(action.node_title).slice(0, 40) : undefined,
          count: action.count ? Math.min(4, Math.max(1, Number(action.count) || 1)) : undefined,
        };
      }
      if (action.type === 'open_node') {
        return { type: 'open_node', node_title: action.node_title ? String(action.node_title).slice(0, 40) : undefined };
      }
      if (action.type === 'update_prompt') {
        return {
          type: 'update_prompt',
          node_id: action.node_id ? String(action.node_id) : undefined,
          node_title: action.node_title ? String(action.node_title).slice(0, 40) : undefined,
          prompt: String(action.prompt ?? '').slice(0, 2000),
        };
      }
      if (action.type === 'connect') {
        return {
          type: 'connect',
          from_title: action.from_title ? String(action.from_title).slice(0, 40) : undefined,
          to_title: action.to_title ? String(action.to_title).slice(0, 40) : undefined,
          port: action.port ? String(action.port).slice(0, 20) : undefined,
        };
      }
      if (action.type === 'delete_node') {
        return {
          type: 'delete_node',
          node_id: action.node_id ? String(action.node_id) : undefined,
          node_title: action.node_title ? String(action.node_title).slice(0, 40) : undefined,
        };
      }
      return action;
    });
}

/* ───────────────────────── 本地规则 ───────────────────────── */

const HELP_TEXT = [
  '我现在是「本地规则模式」（没配云端 API Key，只能用关键词理解）。可以这样指挥我：',
  '· 「生成一张：雨夜天台，红衣女孩」——新建图片节点并排队出图',
  '· 「生成 3 张三视图：角色正面侧面背面」——多图组一次出 3 张',
  '· 「加一个提示词节点：霓虹灯下的巷口」',
  '· 「把「图片 01」的提示词改成 雨夜天台，红衣女孩」',
  '· 「把「提示词」连到「图片 01」」',
  '· 「删除「备注」」',
  '· 「把这些入库」——把画布节点产物同步到资产库',
  '· 「整理一下画布」——按连线自动排版',
  '· 「打开 xxx」——打开某个节点详情',
  '配置「设置 → 模型管理 → 云端 API」并填好对话模型 ID 后，我就能做更自由的规划。',
].join('\n');

function pickPrompt(text: string): string {
  return text
    .replace(/^[\s，,。]*/, '')
    .replace(/^(帮我|请|麻烦)?\s*(生成|出图|画|来|做)\s*/, '')
    .replace(/^(一下|一个|一张|几张|两张|三张|四张|\d+\s*张)\s*/, '')
    .replace(/^[：:，,、\s]+/, '')
    .trim();
}

function pickCount(text: string): number | undefined {
  if (/四张|4\s*张/.test(text)) return 4;
  if (/三张|3\s*张/.test(text)) return 3;
  if (/两张|2\s*张/.test(text)) return 2;
  return undefined;
}

function pickTitle(text: string): string | undefined {
  const match = /[「“"《]([^」”"》]{1,24})[」”"》]/.exec(text);
  return match?.[1];
}

export function ruleReply(text: string): AgentReply {
  const raw = String(text ?? '').trim();
  if (!raw) return { reply: HELP_TEXT, actions: [], mode: 'rule' };

  // 改提示词
  if (/(提示词|prompt)\s*(改成|换成|改为|设为|更新为|替换为)/i.test(raw)) {
    const match = /(?:提示词|prompt)\s*(?:改成|换成|改为|设为|更新为|替换为)[：:\s]*([\s\S]+)/i.exec(raw);
    const prompt = (match?.[1] ?? '').trim();
    const title = pickTitle(raw);
    if (!prompt) return { reply: '要改成什么提示词？把新提示词一起发我。', actions: [], mode: 'rule' };
    return {
      reply: `把${title ? `「${title}」的` : '节点的'}提示词改成：${prompt.slice(0, 40)}`,
      actions: [{ type: 'update_prompt', node_title: title, prompt }],
      mode: 'rule',
    };
  }
  // 连线
  if (/(连起来|连接|接到|连到|连上|连线)/.test(raw)) {
    const quoted = [...raw.matchAll(/[「“"]([^」”"]{1,24})[」”"]/g)].map((m) => m[1]);
    let from = quoted[0];
    let to = quoted[1];
    if (!from || !to) {
      const seq = /([^\s「」“”，,]{1,20})\s*(?:接到|连接到|连到|连上|连接到)\s*([^\s「」“”，,]{1,20})/.exec(raw);
      from = from ?? seq?.[1];
      to = to ?? seq?.[2];
    }
    if (from && to) {
      return { reply: `把「${from}」连到「${to}」。`, actions: [{ type: 'connect', from_title: from, to_title: to }], mode: 'rule' };
    }
    return { reply: '要连哪两个节点？用「把「A」连到「B」」的写法。', actions: [], mode: 'rule' };
  }
  // 删节点
  if (/(删除|删掉|移除)\s*(节点)?/.test(raw)) {
    const title = pickTitle(raw) ?? /(?:删除|删掉|移除)\s*节点?\s*([^\s，。]{1,24})/.exec(raw)?.[1];
    if (!title) return { reply: '要删哪个节点？用「删除「节点名」」的写法。', actions: [], mode: 'rule' };
    return { reply: `删除「${title}」节点。`, actions: [{ type: 'delete_node', node_title: title }], mode: 'rule' };
  }

  // 入库
  if (/(入库|同步资产|存进资产库|收进资产库)/.test(raw)) {
    return { reply: '好的，把画布节点的产物同步到资产库。', actions: [{ type: 'sync_assets' }], mode: 'rule' };
  }
  // 排版
  if (/(排版|整理|自动布局|对齐一下)/.test(raw)) {
    return { reply: '按连线关系重新排一下。', actions: [{ type: 'auto_layout' }], mode: 'rule' };
  }
  // 打开展开
  const openMatch = /(打开|聚焦|展开)\s*[「“"]?([^「」“”"\n]{1,40})/.exec(raw);
  if (openMatch && !/(生成|出图)/.test(raw)) {
    const title = openMatch[2].trim();
    return { reply: `打开「${title}」。`, actions: [{ type: 'open_node', node_title: title }], mode: 'rule' };
  }
  // 提示词节点
  if (/(提示词节点|文本节点|加个提示|写段提示)/.test(raw)) {
    const prompt = pickPrompt(raw.replace(/(提示词节点|文本节点|加个提示|写段提示)/g, ''));
    return {
      reply: prompt ? `加了一个提示词节点：「${prompt.slice(0, 40)}」。` : '加了空提示词节点，双击就能写。',
      actions: [{ type: 'create_node', node_type: 'text', prompt }],
      mode: 'rule',
    };
  }
  // 生成
  if (/(生成|出图|出片|画一|画张|来一张|做一张)/.test(raw)) {
    const prompt = pickPrompt(raw);
    if (!prompt) {
      return { reply: '要生成什么？把提示词一起发我，例如「生成一张：雨夜天台，红衣女孩」。', actions: [], mode: 'rule' };
    }
    const count = pickCount(raw);
    const title = pickTitle(raw);
    return {
      reply: `收到，新建图片节点${count ? `（${count} 张一组）` : ''}并排队出图：${prompt.slice(0, 40)}`,
      actions: [
        { type: 'create_node', node_type: 'image', title, prompt, count },
        { type: 'generate', node_title: title },
      ],
      mode: 'rule',
    };
  }

  return { reply: HELP_TEXT, actions: [], mode: 'rule' };
}

/* ───────────────────────── 真实模型 ───────────────────────── */

function systemPrompt(context: string): string {
  return [
    '你是本地 AIGC 短剧制片台「叙光 Studio」的画布助手。',
    '你能做的是「规划画布动作」，不要假装执行。',
    context,
    '',
    '只输出一个 JSON 对象，格式：',
    '{"reply":"给用户看的中文回复，简短","actions":[动作...]}',
    '可用动作：',
    '{"type":"create_node","node_type":"text|image|video","title":"可选","prompt":"提示词","count":1-4}',
    '{"type":"generate","node_title":"要生成的节点标题（可省略，默认最新建的节点）"}',
    '{"type":"update_prompt","node_title":"节点标题（可省略，默认选中/最新节点）","prompt":"新提示词"}',
    '{"type":"connect","from_title":"起点节点标题","to_title":"终点节点标题","port":"prompt|image|first_frame|last_frame|video（可省略）"}',
    '{"type":"delete_node","node_title":"要删除的节点标题"}',
    '{"type":"sync_assets"}',
    '{"type":"auto_layout"}',
    '{"type":"open_node","node_title":"节点标题"}',
    '规则：动作最多 6 个；不确定就只回 reply 不给动作；不要编造不存在的节点标题。',
  ].join('\n');
}

function extractJson(text: string): { reply?: string; actions?: AgentAction[] } | null {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1)) as { reply?: string; actions?: AgentAction[] };
  } catch {
    return null;
  }
}

async function llmReply(messages: AgentMessage[], context: string): Promise<AgentReply> {
  const config = readModelConfig();
  const model = config.cloud_chat_model.trim() || 'deepseek-chat';
  const base = config.cloud_base_url.replace(/\/+$/, '');
  const history = messages
    .slice(-12)
    .map((message) => ({ role: message.role, content: String(message.content).slice(0, 4000) }));
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.cloud_api_key}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      messages: [{ role: 'system', content: systemPrompt(context) }, ...history],
    }),
    signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 240);
    throw new Error(`模型返回 HTTP ${response.status}：${detail}`);
  }
  const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  const content = body.choices?.[0]?.message?.content ?? '';
  const parsed = extractJson(content);
  if (!parsed) return { reply: content.trim() || '（模型没有返回内容）', actions: [], mode: 'llm' };
  return {
    reply: String(parsed.reply ?? '好的。').slice(0, 4000),
    actions: clampActions(Array.isArray(parsed.actions) ? parsed.actions : []),
    mode: 'llm',
  };
}

export function llmReady(): boolean {
  const config = readModelConfig();
  return config.cloud_enabled && Boolean(config.cloud_api_key.trim()) && Boolean(config.cloud_base_url.trim());
}

export async function agentReply(
  projectId: string,
  canvasId: string | null,
  messages: AgentMessage[],
  nodeId: string | null = null,
): Promise<AgentReply> {
  const last = [...messages].reverse().find((message) => message.role === 'user');
  if (!llmReady()) {
    return nodeId ? nodeRuleReply(last?.content ?? '', projectId, nodeId) : ruleReply(last?.content ?? '');
  }
  try {
    const context = [canvasContext(projectId, canvasId), nodeId ? nodeContext(projectId, nodeId) : ''].filter(Boolean).join('\n\n');
    return await llmReply(messages, context);
  } catch (err) {
    const fallback = ruleReply(last?.content ?? '');
    return { ...fallback, error: `真实模型调用失败，已回落到本地规则：${(err as Error).message}` };
  }
}

export { safeJson };
