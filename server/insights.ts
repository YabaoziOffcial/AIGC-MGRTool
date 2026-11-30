import type { StructureInsight } from '../shared/types.ts';

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function normalize(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/\t/g, ' ').trim();
}

export function analyzeScript(raw: string): StructureInsight {
  const text = normalize(raw);
  const chars = text.replace(/\s/g, '').length;
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const sceneMarkers = (text.match(/(场景[:：]|地点[:：]|INT\.|EXT\.|【[^】]{1,20}】|第\s*\d+\s*场)/g) ?? []).length;
  const scenes = Math.max(sceneMarkers, paragraphs.length > 6 ? Math.round(paragraphs.length / 3) : 1);
  const dialogueMatches = text.match(/(「[^」]{1,200}」|“[^”]{1,200}”|"[^"]{1,200}"|^\s*[\u4e00-\u9fa5A-Za-z]{1,8}\s*[:：].{2,})/gm) ?? [];
  const dialogues = dialogueMatches.length;
  const estShots = clamp(Math.max(Math.ceil(chars / 70), Math.ceil(lines.length * 0.6), 1), 1, 240);
  const estDuration = estShots * 5 + Math.round(dialogues * 1.5);

  const head = text.slice(0, Math.max(40, Math.floor(text.length * 0.2)));
  const hooks = ['？', '?', '！', '!', '突然', '忽然', '撞', '冲', '喊', '追', '救', '血', '哭', '跑', '是谁', '为什么'];
  const hookHits = hooks.filter((h) => head.includes(h)).length;
  const hookScore = clamp(38 + hookHits * 11 + ((paragraphs[0]?.length ?? 0) < 20 ? 8 : 0), 20, 96);

  const reversals = ['却', '没想到', '原来', '竟然', '反而', '真相', '其实', '不料', '岂料', '反转'];
  const reversalHits = reversals.filter((w) => text.includes(w)).length;
  const reversalScore = clamp(30 + reversalHits * 12, 10, 95);

  const avgPara = paragraphs.length ? chars / paragraphs.length : chars;
  const dialogueRatio = chars ? clamp(dialogues * 18 / chars, 0, 1) : 0;
  const pacingScore = clamp(
    100 - Math.abs(avgPara - 78) * 0.55 - Math.abs(dialogueRatio - 0.38) * 90,
    15,
    96,
  );

  const notes: StructureInsight['notes'] = [];
  if (chars === 0) {
    notes.push({ level: 'warn', text: '剧本还是空的，先写一段故事或粘贴小说原文' });
  } else {
    if (hookScore < 55) notes.push({ level: 'bad', text: '开场 20% 缺少冲突/悬念，建议用一个反常动作或一句钩子台词开场' });
    if (reversalScore < 45) notes.push({ level: 'warn', text: '缺少反转信号词，可在中段安排一次「没想到 / 原来」的信息翻转' });
    if (dialogueRatio < 0.15 && dialogues < 3) notes.push({ level: 'warn', text: '台词密度偏低，短剧通常需要更强的对白推动' });
    if (avgPara > 140) notes.push({ level: 'warn', text: `平均段落 ${Math.round(avgPara)} 字偏长，拆分后单镜头信息量会过载` });
    if (scenes < 2) notes.push({ level: 'warn', text: '场景变化少，注意用景别/光线区分镜头，避免画面重复' });
    if (notes.length === 0) notes.push({ level: 'ok', text: '结构基本健康：钩子、反转、台词密度都在可用区间' });
    notes.push({ level: 'ok', text: `预计拆 ${estShots} 条分镜，成片约 ${formatDuration(estDuration)}` });
  }

  return {
    chars,
    lines: lines.length,
    paragraphs: paragraphs.length,
    scenes,
    dialogues,
    est_shots: estShots,
    est_duration_sec: estDuration,
    hook_score: Math.round(chars ? hookScore : 0),
    reversal_score: Math.round(chars ? reversalScore : 0),
    pacing_score: Math.round(chars ? pacingScore : 0),
    notes,
  };
}

function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

export interface ShotDraft {
  scene_name: string | null;
  dialogue: string | null;
  prompt: string;
  duration_sec: number;
}

export type SplitMode = 'line' | 'sentence' | 'paragraph' | 'duration';

export function splitScript(text: string, mode: SplitMode, targetSeconds: number, styleSuffix = ''): ShotDraft[] {
  const clean = normalize(text);
  if (!clean) return [];
  const sentences = clean
    .split(/(?<=[。！？!?；;])/)
    .map((s) => s.trim())
    .filter((s) => s.replace(/[\s，。！？!?；;、…—\-]/g, '').length > 0);

  let units: string[] = [];
  if (mode === 'line') {
    units = clean.split('\n').map((s) => s.trim()).filter(Boolean);
  } else if (mode === 'sentence') {
    units = sentences;
  } else if (mode === 'paragraph') {
    units = clean.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
    if (units.length === 1) units = sentences;
  } else {
    const targetChars = Math.max(20, Math.round(targetSeconds * 9));
    let bucket = '';
    for (const s of sentences) {
      bucket += s;
      if (bucket.length >= targetChars) {
        units.push(bucket.trim());
        bucket = '';
      }
    }
    if (bucket.trim()) units.push(bucket.trim());
  }

  const shots: ShotDraft[] = [];
  let scene: string | null = null;
  for (const unit of units.slice(0, 120)) {
    const sceneMatch = unit.match(/【([^】]{1,20})】/) ?? unit.match(/(?:场景|地点)[:：]\s*([^\n，。]{1,24})/);
    if (sceneMatch) scene = sceneMatch[1].trim();
    const dialogues: string[] = [];
    const quoted = unit.match(/[「“"]([^」”"]{1,120})[」”"]/g);
    if (quoted) for (const q of quoted) dialogues.push(q.replace(/^[「“"]|[」”"]$/g, ''));
    const speaker = unit.match(/^\s*([\u4e00-\u9fa5A-Za-z]{1,8})\s*[:：]\s*(.+)$/);
    if (speaker && speaker[2]) dialogues.push(`${speaker[1]}：${speaker[2].trim()}`);
    const narrative = unit
      .replace(/[「“"][^」”"]*[」”"]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const hint = cameraHint(unit);
    const promptBody = (narrative || dialogues.join('；')).slice(0, 180);
    const prompt = [hint, promptBody, styleSuffix].filter(Boolean).join('，');
    const chars = unit.replace(/\s/g, '').length;
    const duration = clamp(Math.ceil(chars / 14) + 3, 3, 10);
    shots.push({
      scene_name: scene,
      dialogue: dialogues.length ? dialogues.join(' / ') : null,
      prompt,
      duration_sec: duration,
    });
  }
  return shots;
}

function cameraHint(text: string): string {
  if (/(特写|close|细节|眼睛|手)/i.test(text)) return '特写镜头，浅景深';
  if (/(远|全景|wide|俯瞰|俯拍)/i.test(text)) return '远景，俯瞰构图';
  if (/(推|推进|靠近)/.test(text)) return '镜头缓慢推近';
  if (/(转身|回头|回眸)/.test(text)) return '人物回眸，中近景';
  if (/(跑|冲|追)/.test(text)) return '手持跟拍，动态构图';
  return '中景，稳定构图';
}
