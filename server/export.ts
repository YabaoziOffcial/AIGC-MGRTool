import fs from 'node:fs';
import path from 'node:path';
import type {
  Asset,
  CameraSpec,
  Chapter,
  ExportInput,
  ExportRecord,
  Shot,
  ShotVersion,
} from '../shared/types.ts';
import { projectDir, toPosix } from './config.ts';
import { all, db, getProjectRow, projectSummary, run } from './db.ts';
import { renderScene } from './render.ts';
import { createZip } from './zip.ts';
import { burnSubtitles, concatClips, makeKenBurnsClip, mediaReady, normalizeClip, pixelSize, rasterizeSvg } from './media.ts';
import { fileSize, hashString, now, safeJson, uid } from './util.ts';

export interface ResolvedShot {
  chapter: Chapter;
  shot: Shot;
  version: ShotVersion | null;
  firstFrame: Asset | null;
  lastFrame: Asset | null;
  duration: number;
  index: number;
  globalIndex: number;
}

function slugify(input: string): string {
  const ascii = input.replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '');
  return ascii.slice(0, 40) || 'deliver';
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function srtTime(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  const frac = Math.round(ms % 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)},${pad(frac, 3)}`;
}

export function fmtDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${pad(m)}:${pad(s)}`;
}

export function resolveExportShots(projectId: string, chapterIds?: string[]): ResolvedShot[] {
  const database = db(projectId);
  const chapters = chapterIds?.length
    ? all<Chapter>(database, `SELECT * FROM chapter WHERE id IN (${chapterIds.map(() => '?').join(',')}) ORDER BY order_index`, ...chapterIds)
    : all<Chapter>(database, 'SELECT * FROM chapter ORDER BY order_index');
  const result: ResolvedShot[] = [];
  let globalIndex = 0;
  for (const chapter of chapters) {
    const shots = all<Shot>(database, 'SELECT * FROM shot WHERE chapter_id = ? ORDER BY order_index', chapter.id);
    shots.forEach((shot, idx) => {
      const version = shot.selected_version_id
        ? (all<ShotVersion>(database, 'SELECT * FROM shot_version WHERE id = ?', shot.selected_version_id)[0] ?? null)
        : null;
      const firstFrame = shot.first_frame_asset_id
        ? (all<Asset>(database, 'SELECT * FROM asset WHERE id = ?', shot.first_frame_asset_id)[0] ?? null)
        : null;
      const lastFrame = shot.last_frame_asset_id
        ? (all<Asset>(database, 'SELECT * FROM asset WHERE id = ?', shot.last_frame_asset_id)[0] ?? null)
        : null;
      globalIndex++;
      result.push({
        chapter,
        shot,
        version,
        firstFrame,
        lastFrame,
        duration: shot.duration_sec || 5,
        index: idx + 1,
        globalIndex,
      });
    });
  }
  return result;
}

function animaticHtml(opts: {
  projectName: string;
  chapters: Chapter[];
  shots: { src: string; dur: number; dialogue: string; scene: string; no: number; chapterNo: number; title: string }[];
  exportedAt: string;
}): string {
  const data = JSON.stringify(opts.shots).replaceAll('</', '<\\/');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(opts.projectName)} · 动态分镜（Animatic）</title>
<style>
  :root{--bg:#08080c;--panel:#121218;--line:#26262f;--text:#ececf3;--muted:#9a9aab;--accent:#7c5cff;--cyan:#22d3ee}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;min-height:100vh;display:flex;flex-direction:column}
  header{display:flex;align-items:center;gap:16px;padding:14px 22px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,#14141c,#0c0c11)}
  .brand{font-weight:600;letter-spacing:.02em}
  .brand span{color:var(--accent)}
  .meta{font-size:12px;color:var(--muted)}
  .spacer{flex:1}
  .tag{font-size:11px;border:1px solid var(--line);border-radius:20px;padding:4px 10px;color:var(--muted)}
  main{flex:1;display:flex;align-items:center;justify-content:center;padding:24px}
  .stage{position:relative;width:min(1280px,92vw);aspect-ratio:16/9;background:#050509;border-radius:14px;overflow:hidden;box-shadow:0 30px 80px rgba(0,0,0,.6)}
  .stage img{width:100%;height:100%;object-fit:cover;display:block;animation:ken 6s ease-out both}
  @keyframes ken{from{transform:scale(1.02)}to{transform:scale(1.1)}}
  .veil{position:absolute;inset:0;background:radial-gradient(ellipse at center,transparent 45%,rgba(0,0,0,.55))}
  .cap{position:absolute;left:0;right:0;bottom:64px;text-align:center;padding:0 8%;transition:opacity .2s}
  .cap span{display:inline-block;background:rgba(0,0,0,.55);backdrop-filter:blur(6px);padding:8px 18px;border-radius:10px;font-size:clamp(16px,2vw,26px);line-height:1.5;letter-spacing:.02em;border:1px solid rgba(255,255,255,.08)}
  .shotno{position:absolute;left:16px;top:14px;font-family:ui-monospace,Consolas,monospace;font-size:12px;color:rgba(255,255,255,.5);letter-spacing:.08em}
  .film{position:absolute;right:16px;top:14px;font-size:11px;color:rgba(255,255,255,.4);border:1px solid rgba(255,255,255,.12);border-radius:20px;padding:3px 9px}
  .controls{padding:0 22px 18px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
  .timeline{flex:1;min-width:240px;height:26px;display:flex;gap:2px;align-items:center;cursor:pointer}
  .seg{flex:1;height:4px;background:#25252f;border-radius:2px;position:relative;overflow:hidden}
  .seg i{position:absolute;inset:0;width:0;background:linear-gradient(90deg,var(--accent),var(--cyan));border-radius:2px}
  .seg.active{background:#3a2a66}
  button{background:#1a1a24;color:var(--text);border:1px solid var(--line);border-radius:9px;padding:8px 14px;font-size:13px;cursor:pointer;font-family:inherit}
  button:hover{background:#22222e;border-color:#3a3a48}
  .primary{background:linear-gradient(135deg,#6b4cff,#8b6cff);border-color:#8b6cff;font-weight:600}
  .time{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:var(--muted);min-width:110px;text-align:right}
  .list{width:min(1280px,92vw);margin:0 auto 30px;display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
  .card{border:1px solid var(--line);border-radius:10px;overflow:hidden;background:var(--panel);cursor:pointer;transition:.15s}
  .card:hover{transform:translateY(-2px);border-color:#3d3d4e}
  .card img{width:100%;aspect-ratio:16/9;object-fit:cover;display:block;opacity:.85}
  .card b{display:block;font-size:11px;padding:6px 8px;color:var(--muted);font-weight:500;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  footer{padding:0 22px 26px;color:#5c5c6b;font-size:11.5px;text-align:center}
</style></head>
<body>
<header>
  <div class="brand">AIGC <span>MANAGER</span> · 动态分镜</div>
  <div class="meta">${escapeHtml(opts.projectName)} · 导出于 ${opts.exportedAt}</div>
  <div class="spacer"></div>
  <div class="tag">Animatic 粗剪 · 确认节奏用</div>
</header>
<main>
  <div class="stage" id="stage">
    <img id="pic" src="" alt="">
    <div class="veil"></div>
    <div class="shotno" id="shotno"></div>
    <div class="film" id="film"></div>
    <div class="cap" id="cap"><span id="capText"></span></div>
  </div>
</main>
<div class="controls">
  <button id="prev">← 上一条</button>
  <button class="primary" id="play">▶ 播放</button>
  <button id="next">下一条 →</button>
  <div class="timeline" id="timeline"></div>
  <div class="time" id="time">00:00 / 00:00</div>
</div>
<div class="list" id="list"></div>
<footer>由 AIGC管理工具导出 · 分镜图为演示渲染产物；正式成片请接入模型后合成 mp4。</footer>
<script>
const shots = ${data};
const total = shots.reduce((s, x) => s + x.dur, 0);
let idx = 0, playing = false, timer = null, elapsed = 0, shotStart = 0;
const $ = (id) => document.getElementById(id);
const pic = $('pic'), cap = $('cap'), capText = $('capText'), shotno = $('shotno'), film = $('film');
const time = $('time'), timeline = $('timeline'), list = $('list'), playBtn = $('play');
shots.forEach((s, i) => {
  const seg = document.createElement('div'); seg.className = 'seg'; seg.dataset.i = String(i);
  seg.innerHTML = '<i></i>'; timeline.appendChild(seg);
  const card = document.createElement('div'); card.className = 'card';
  card.innerHTML = '<img src="' + s.src + '" alt=""><b>第' + s.chapterNo + '集 · ' + String(s.no).padStart(2, '0') + ' · ' + (s.scene || '—') + '</b>';
  card.onclick = () => { stop(); idx = i; shotStart = shots.slice(0, i).reduce((a, b) => a + b.dur, 0); elapsed = shotStart; render(); };
  list.appendChild(card);
});
function render(){
  const s = shots[idx]; if(!s) return;
  pic.src = s.src;
  pic.style.animationDuration = s.dur + 's';
  pic.style.animationName = 'none'; void pic.offsetWidth; pic.style.animationName = 'ken';
  capText.textContent = s.dialogue || '';
  cap.style.opacity = s.dialogue ? '1' : '0';
  shotno.textContent = '第 ' + s.chapterNo + ' 集 · SHOT ' + String(s.no).padStart(2, '0');
  film.textContent = (idx + 1) + ' / ' + shots.length;
  const at = shots.slice(0, idx).reduce((a, b) => a + b.dur, 0);
  time.textContent = fmt(at) + ' / ' + fmt(total);
  [...timeline.children].forEach((el, i) => {
    const fill = el.firstChild;
    const p = i < idx ? 1 : i > idx ? 0 : Math.min(1, Math.max(0, (elapsed - at) / s.dur));
    fill.style.width = (p * 100) + '%';
    el.classList.toggle('active', i === idx);
  });
}
function fmt(t){ t=Math.max(0,t); const m=Math.floor(t/60), s=Math.floor(t%60); return String(m).padStart(2,'0')+':'+String(s).padStart(2,'0'); }
function nextShot(){
  if (idx < shots.length - 1) { idx++; elapsed = shots.slice(0, idx).reduce((a,b)=>a+b.dur,0); render(); }
  else { stop(); }
}
function start(){
  playing = true; playBtn.textContent = '⏸ 暂停';
  const startedAt = Date.now() - elapsed * 1000;
  const tick = () => {
    if (!playing) return;
    elapsed = (Date.now() - startedAt) / 1000;
    const at = shots.slice(0, idx).reduce((a,b)=>a+b.dur,0);
    if (elapsed >= at + shots[idx].dur) { nextShot(); return; }
    time.textContent = fmt(elapsed) + ' / ' + fmt(total);
    const p = Math.min(1, (elapsed - at) / shots[idx].dur);
    const el = timeline.children[idx]; if (el) el.firstChild.style.width = (p*100)+'%';
    timer = setTimeout(tick, 100);
  };
  tick();
}
function stop(){ playing = false; playBtn.textContent = '▶ 播放'; if(timer) clearTimeout(timer); timer=null; }
playBtn.onclick = () => playing ? stop() : start();
$('prev').onclick = () => { stop(); idx = Math.max(0, idx-1); elapsed = shots.slice(0,idx).reduce((a,b)=>a+b.dur,0); render(); };
$('next').onclick = () => { stop(); nextShot(); };
timeline.onclick = (e) => {
  const seg = e.target.closest('.seg'); if(!seg) return;
  stop(); idx = Number(seg.dataset.i); elapsed = shots.slice(0,idx).reduce((a,b)=>a+b.dur,0); render();
};
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space') { e.preventDefault(); playing ? stop() : start(); }
  if (e.code === 'ArrowRight') { stop(); nextShot(); }
  if (e.code === 'ArrowLeft') { stop(); idx = Math.max(0, idx-1); elapsed = shots.slice(0,idx).reduce((a,b)=>a+b.dur,0); render(); }
});
render();
</script>
</body></html>`;
}

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function buildSrt(shots: ResolvedShot[]): string {
  let cursor = 0;
  const blocks: string[] = [];
  for (const item of shots) {
    const start = cursor;
    cursor += item.duration * 1000;
    if (!item.shot.dialogue) continue;
    blocks.push(`${blocks.length + 1}\n${srtTime(start)} --> ${srtTime(cursor)}\n${item.shot.dialogue}\n`);
  }
  return blocks.join('\n');
}

/** 用 sharp + ffmpeg 合成真实 mp4：已有真实视频直接规整，演示版本走静态图 + Ken Burns。 */
async function composeFilm(projectId: string, root: string, shots: ResolvedShot[], projectRatio: string, srtText: string): Promise<string | null> {
  if (!mediaReady() || shots.length === 0) return null;
  const tmp = path.join(root, '.media-tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const { w, h } = pixelSize(projectRatio);
  const clips: string[] = new Array(shots.length);
  let nextIndex = 0;

  const worker = async () => {
    while (true) {
      const i = nextIndex++;
      if (i >= shots.length) return;
      const item = shots[i];
      const clip = path.join(tmp, `clip-${pad(i + 1, 3)}.mp4`);
      let produced = false;
      const version = item.version;

      if (version?.video_path && /\.(mp4|webm|mov|m4v)$/i.test(version.video_path)) {
        const abs = path.join(projectDir(projectId), version.video_path);
        if (fs.existsSync(abs)) {
          await normalizeClip({ input: abs, outMp4: clip, durationSec: item.duration, width: w, height: h });
          produced = true;
        }
      }

      if (!produced) {
        let pngAbs: string | null = null;
        if (version?.poster_path?.toLowerCase().endsWith('.png')) {
          const abs = path.join(projectDir(projectId), version.poster_path);
          if (fs.existsSync(abs)) pngAbs = abs;
        }
        if (!pngAbs && version?.poster_path?.toLowerCase().endsWith('.svg')) {
          const abs = path.join(projectDir(projectId), version.poster_path);
          // 缓存：老 SVG 版本第一次导出时栅格化到 thumbs/，后续复用
          const cached = path.join(projectDir(projectId), 'thumbs', `${version.id}.png`);
          if (fs.existsSync(cached)) {
            pngAbs = cached;
          } else if (fs.existsSync(abs)) {
            fs.mkdirSync(path.dirname(cached), { recursive: true });
            await rasterizeSvg(fs.readFileSync(abs, 'utf8'), cached, w, h);
            pngAbs = cached;
          }
        }
        if (!pngAbs) {
          const svg = renderScene({
            prompt: item.shot.prompt,
            ratio: item.shot.aspect_ratio,
            seed: hashString(item.shot.prompt + item.shot.id),
            styleId: null,
            animated: false,
            label: `DEMO · E${pad(item.chapter.no)} S${pad(item.index)}`,
          });
          pngAbs = path.join(tmp, `still-${i}.png`);
          await rasterizeSvg(svg, pngAbs, w, h);
        }
        const camera = item.shot.camera_json ? safeJson<CameraSpec | null>(item.shot.camera_json, null) : null;
        await makeKenBurnsClip({
          inputPng: pngAbs,
          outMp4: clip,
          durationSec: item.duration,
          width: w,
          height: h,
          camera: camera ?? { move: 'push_in', speed: 0.5 },
        });
      }
      clips[i] = clip;
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(3, shots.length) }, () => worker()));

    const joined = path.join(tmp, 'joined.mp4');
    await concatClips(clips, joined, tmp);
    const finalAbs = path.join(root, '成片.mp4');
    if (srtText.trim()) {
      const srtAbs = path.join(tmp, '字幕.srt');
      fs.writeFileSync(srtAbs, srtText, 'utf8');
      const burned = path.join(tmp, '成片-字幕.mp4');
      await burnSubtitles(joined, srtAbs, burned);
      fs.copyFileSync(burned, finalAbs);
    } else {
      fs.copyFileSync(joined, finalAbs);
    }
    return toPosix(path.relative(projectDir(projectId), finalAbs));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export async function createExport(projectId: string, input: ExportInput): Promise<ExportRecord> {
  const project = getProjectRow(projectId);
  if (!project) throw new Error('项目不存在');
  const summary = projectSummary(project);
  const shots = resolveExportShots(projectId, input.chapter_ids);
  const items = new Set(input.items?.length ? input.items : ['animatic', 'csv', 'srt', 'lines', 'manifest', 'html']);
  const stamp = new Date();
  const datePart = `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}`;
  const folderName = `${datePart}-${slugify(project.name)}`;
  const root = path.join(projectDir(projectId), 'exports', folderName);
  fs.mkdirSync(path.join(root, 'shots'), { recursive: true });

  const entries: { name: string; data: Buffer | string }[] = [];
  const shotFiles: { src: string; dur: number; dialogue: string; scene: string; no: number; chapterNo: number; title: string }[] = [];

  shots.forEach((item) => {
    const firstSrc = `E${pad(item.chapter.no)}-S${pad(item.index)}.svg`;
    const exportSvg = (() => {
      if (item.version?.video_path) {
        try {
          return fs.readFileSync(path.join(projectDir(projectId), item.version.video_path), 'utf8');
        } catch {
          /* fallthrough */
        }
      }
      return renderScene({
        prompt: item.shot.prompt,
        ratio: item.shot.aspect_ratio,
        seed: hashString(item.shot.prompt + item.shot.id),
        styleId: project.style_preset,
        animated: false,
        label: `DEMO · E${pad(item.chapter.no)} S${pad(item.index)}`,
      });
    })();
    fs.writeFileSync(path.join(root, 'shots', firstSrc), exportSvg, 'utf8');
    entries.push({ name: `shots/${firstSrc}`, data: exportSvg });
    shotFiles.push({
      src: `shots/${firstSrc}`,
      dur: item.duration,
      dialogue: item.shot.dialogue ?? '',
      scene: item.shot.scene_name ?? '',
      no: item.shot.no,
      chapterNo: item.chapter.no,
      title: item.chapter.title ?? '',
    });
  });

  const exportedAt = `${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())} ${pad(stamp.getHours())}:${pad(stamp.getMinutes())}`;

  if (items.has('csv')) {
    const header = ['集号', '集标题', '分镜号', '场景', '台词', '提示词', '秒数', '生成模式', '模型', '状态', '版本数', '当前版本文件', '首帧', '尾帧'];
    const rows = shots.map((item) => [
      item.chapter.no,
      item.chapter.title ?? '',
      item.shot.no,
      item.shot.scene_name ?? '',
      item.shot.dialogue ?? '',
      item.shot.prompt,
      item.duration,
      item.shot.gen_mode,
      item.shot.model_key ?? '',
      item.shot.status,
      ensureCount(projectId, item.shot.id),
      item.version?.video_path ?? '',
      item.firstFrame?.name ?? '',
      item.lastFrame?.name ?? '',
    ]);
    const csv = '\ufeff' + [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
    fs.writeFileSync(path.join(root, '分镜表.csv'), csv, 'utf8');
    entries.push({ name: '分镜表.csv', data: csv });
  }

  const srtText = buildSrt(shots);
  if (items.has('srt')) {
    fs.writeFileSync(path.join(root, '字幕.srt'), srtText, 'utf8');
    entries.push({ name: '字幕.srt', data: srtText });
  }

  if (items.has('lines')) {
    const lines = shots
      .filter((item) => item.shot.dialogue)
      .map((item) => `第 ${item.chapter.no} 集 · 分镜 ${pad(item.shot.no)}${item.shot.scene_name ? ` · ${item.shot.scene_name}` : ''}\n${item.shot.dialogue}\n`)
      .join('\n');
    fs.writeFileSync(path.join(root, '台词.txt'), lines, 'utf8');
    entries.push({ name: '台词.txt', data: lines });
  }

  if (items.has('manifest')) {
    const assets = all<Asset>(db(projectId), "SELECT * FROM asset WHERE status = 'active' ORDER BY kind, name");
    const manifest = {
      project: { id: project.id, name: project.name, aspect_ratio: project.aspect_ratio, style: project.style_preset },
      exported_at: exportedAt,
      stats: summary.stats,
      shots: shots.map((item) => ({
        chapter_no: item.chapter.no,
        no: item.shot.no,
        scene: item.shot.scene_name,
        dialogue: item.shot.dialogue,
        prompt: item.shot.prompt,
        duration_sec: item.duration,
        mode: item.shot.gen_mode,
        model: item.shot.model_key,
        status: item.shot.status,
        file: item.version?.video_path ?? null,
        poster: item.version?.poster_path ?? null,
        params: item.version ? safeJson(item.version.params_json, null) : null,
      })),
      assets: assets.map((a) => ({
        name: a.name,
        kind: a.kind,
        file: a.file_path,
        source: a.source,
        prompt: a.prompt,
        model: a.model_key,
        tags: all<{ name: string }>(
          db(projectId),
          'SELECT t.name FROM tag t JOIN asset_tag at ON at.tag_id = t.id WHERE at.asset_id = ?',
          a.id,
        ).map((t) => t.name),
      })),
    };
    const text = JSON.stringify(manifest, null, 2);
    fs.writeFileSync(path.join(root, '素材清单.json'), text, 'utf8');
    entries.push({ name: '素材清单.json', data: text });
  }

  if (items.has('html') || items.has('animatic')) {
    const html = animaticHtml({
      projectName: project.name,
      chapters: [],
      shots: shotFiles,
      exportedAt,
    });
    fs.writeFileSync(path.join(root, '成片.html'), html, 'utf8');
    entries.push({ name: '成片.html', data: html });
  }

  let videoRel: string | null = null;
  if ((items.has('animatic') || items.has('html')) && shots.length) {
    const startedAt = Date.now();
    try {
      videoRel = await composeFilm(projectId, root, shots, project.aspect_ratio, srtText);
      if (videoRel) {
        const abs = path.join(projectDir(projectId), videoRel);
        entries.push({ name: '成片.mp4', data: fs.readFileSync(abs) });
        console.log(`[export] 成片.mp4 完成，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s，${fileSize(abs)} bytes`);
      }
    } catch (err) {
      console.warn('[export] mp4 合成失败，仍导出 HTML / 素材：', (err as Error).message.slice(0, 300));
    }
  }

  const readme = [
    `# ${project.name} · 交付包`,
    '',
    `导出时间：${exportedAt}`,
    `分镜数量：${shots.length} 条 / ${summary.stats.chapter_count} 集`,
    `总时长：${fmtDuration(shots.reduce((s, i) => s + i.duration, 0))}`,
    '',
    '包含文件：',
    ...(videoRel ? ['  成片.mp4         按分镜顺序合成、字幕已烧录的成片（ffmpeg）'] : []),
    '  成片.html        动态分镜播放器（双击用浏览器打开，可播放/逐条切换）',
    '  分镜表.csv       编号/场景/台词/提示词/时长/模型/版本文件（Excel 可直接打开）',
    '  字幕.srt         按分镜时长生成的字幕',
    '  台词.txt         纯台词清单',
    '  素材清单.json    分镜与素材的来源、提示词、参数快照',
    '  shots/           每条分镜的画面（演示渲染静帧）',
    '',
    videoRel
      ? '说明：成片.mp4 由 sharp + ffmpeg 在本机合成；演示引擎产物用静帧 + 运镜补齐为视频，'
      : '说明：当前环境未启用 ffmpeg，成片以 HTML 播放器交付；安装媒体依赖后重新导出即可生成 mp4。',
    '接入真实模型后同样的任务与版本结构可直接输出真实素材。',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(root, 'README.txt'), readme, 'utf8');
  entries.push({ name: 'README.txt', data: readme });

  const zipBuffer = createZip(entries, stamp);
  const zipName = `${slugify(project.name)}-${datePart}-交付包.zip`;
  const zipPath = path.join(projectDir(projectId), 'exports', zipName);
  fs.writeFileSync(zipPath, zipBuffer);

  const record: ExportRecord = {
    id: uid('dl_'),
    project_id: projectId,
    label: zipName,
    path: toPosix(path.relative(projectDir(projectId), zipPath)),
    folder_path: toPosix(path.relative(projectDir(projectId), root)),
    video_path: videoRel,
    file_size: fileSize(zipPath),
    created_at: now(),
    items: [...items],
  };
  run(
    db(projectId),
    'INSERT INTO delivery (id, project_id, label, path, folder_path, video_path, file_size, items, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    record.id,
    projectId,
    record.label,
    record.path,
    record.folder_path,
    record.video_path,
    record.file_size,
    JSON.stringify(record.items),
    record.created_at,
  );
  return record;
}

function ensureCount(projectId: string, shotId: string): number {
  return Number(
    (all<{ n: number }>(db(projectId), 'SELECT COUNT(*) AS n FROM shot_version WHERE shot_id = ?', shotId)[0]?.n ?? 0) || 0,
  );
}
