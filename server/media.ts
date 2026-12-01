/**
 * 媒体流水线：sharp 栅格化 + ffmpeg 编码 / 抽帧 / 拼接 / 字幕烧录。
 * 依赖 @ffmpeg-installer/ffmpeg 与 sharp（均为预编译包，无需本机编译）。
 * 任何一步失败都应回落到演示 SVG，保证无媒体环境也能跑通主链路。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';
import type { AspectRatio, CameraSpec } from '../shared/types.ts';

const FFMPEG = (ffmpegInstaller as unknown as { path: string }).path;

export const PIXEL_SIZES: Record<AspectRatio, { w: number; h: number }> = {
  '16:9': { w: 1280, h: 720 },
  '9:16': { w: 720, h: 1280 },
  '1:1': { w: 960, h: 960 },
  '4:3': { w: 1024, h: 768 },
  '3:4': { w: 768, h: 1024 },
};

export function mediaReady(): boolean {
  try {
    return fs.existsSync(FFMPEG);
  } catch {
    return false;
  }
}

export function pixelSize(ratio: AspectRatio | string | null | undefined): { w: number; h: number } {
  return PIXEL_SIZES[(ratio as AspectRatio) ?? '16:9'] ?? PIXEL_SIZES['16:9'];
}

type RunResult = { stdout: string; stderr: string };

function run(args: string[], cwd?: string, timeoutMs = 180_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      FFMPEG,
      args,
      { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          const message = String(stderr || err.message).slice(-1200);
          reject(new Error(message));
          return;
        }
        resolve({ stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** SVG → PNG（用于播放器海报、缩略图、Ken Burns 源图） */
export async function rasterizeSvg(svg: string, outAbs: string, width?: number, height?: number): Promise<{ width: number; height: number }> {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  let pipeline = sharp(Buffer.from(svg, 'utf8'), { density: 144 });
  if (width && height) pipeline = pipeline.resize(width, height, { fit: 'fill' });
  const info = await pipeline.png({ quality: 92 }).toFile(outAbs);
  return { width: info.width, height: info.height };
}

export async function imageMeta(abs: string): Promise<{ width: number | null; height: number | null }> {
  try {
    const meta = await sharp(abs).metadata();
    return { width: meta.width ?? null, height: meta.height ?? null };
  } catch {
    return { width: null, height: null };
  }
}

/** 生成缩略图（jpg），返回尺寸 */
export async function makeThumbnail(abs: string, outAbs: string, maxWidth = 720): Promise<{ width: number | null; height: number | null }> {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const info = await sharp(abs)
    .resize({ width: maxWidth, withoutEnlargement: true })
    .jpeg({ quality: 82, mozjpeg: false })
    .toFile(outAbs);
  return { width: info.width, height: info.height };
}

/** 把一张图按 rows×cols 等分切块，返回切好的绝对路径（用于九宫格 / 三视图入库） */
export async function cropGrid(
  absSrc: string,
  outDirAbs: string,
  baseName: string,
  rows: number,
  cols: number,
): Promise<{ path: string; width: number; height: number }[]> {
  fs.mkdirSync(outDirAbs, { recursive: true });
  const meta = await sharp(absSrc).metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!width || !height) throw new Error('图片尺寸读取失败，无法切图');
  const cellW = Math.floor(width / cols);
  const cellH = Math.floor(height / rows);
  if (cellW < 8 || cellH < 8) throw new Error(`切分过细：单格只有 ${cellW}×${cellH}`);
  const out: { path: string; width: number; height: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const abs = path.join(outDirAbs, `${baseName}-r${row + 1}c${col + 1}.png`);
      await sharp(absSrc)
        .extract({ left: col * cellW, top: row * cellH, width: cellW, height: cellH })
        .png({ quality: 92 })
        .toFile(abs);
      out.push({ path: abs, width: cellW, height: cellH });
    }
  }
  return out;
}

/** 读取视频时长与尺寸（ffmpeg -i 输出解析，不依赖 ffprobe） */
export async function probeVideo(abs: string): Promise<{ duration: number; width: number | null; height: number | null }> {
  let stderr = '';
  try {
    const result = await run(['-hide_banner', '-i', abs]);
    stderr = result.stderr;
  } catch (err) {
    stderr = (err as Error).message;
  }
  const durationMatch = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 0;
  const sizeMatch = /,\s*(\d{2,5})x(\d{2,5})[\s,(]/.exec(stderr);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    width: sizeMatch ? Number(sizeMatch[1]) : null,
    height: sizeMatch ? Number(sizeMatch[2]) : null,
  };
}

/** 抽帧 */
export async function extractFrame(absVideo: string, outAbs: string, timeSec: number, width?: number): Promise<boolean> {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  const args = ['-y', '-hide_banner', '-ss', String(Math.max(0, timeSec)), '-i', absVideo, '-frames:v', '1'];
  if (width) args.push('-vf', `scale=${width}:-2`);
  args.push(outAbs);
  try {
    await run(args, undefined, 60_000);
    return fs.existsSync(outAbs);
  } catch {
    return false;
  }
}

function zoompanExpr(move: string | undefined, durationSec: number, fps: number, width: number, height: number): string {
  const frames = Math.max(1, Math.round(durationSec * fps));
  const centerX = 'iw/2-(iw/zoom/2)';
  const centerY = 'ih/2-(ih/zoom/2)';
  switch (move) {
    case 'pan_left':
      return `zoompan=z='1.12':x='(iw-iw/zoom)*(1-on/${frames})':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
    case 'pan_right':
      return `zoompan=z='1.12':x='(iw-iw/zoom)*(on/${frames})':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
    case 'tilt_up':
      return `zoompan=z='1.12':x='${centerX}':y='(ih-ih/zoom)*(1-on/${frames})':d=1:s=${width}x${height}:fps=${fps}`;
    case 'tilt_down':
      return `zoompan=z='1.12':x='${centerX}':y='(ih-ih/zoom)*(on/${frames})':d=1:s=${width}x${height}:fps=${fps}`;
    case 'pull_out':
      return `zoompan=z='max(1.14-0.12*on/${frames},1.0)':x='${centerX}':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
    case 'orbit':
      return `zoompan=z='1.1':x='${centerX}+(iw/zoom)*0.03*sin(on/${frames}*6.28)':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
    case 'static':
      return `zoompan=z='1.0':x='${centerX}':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
    default:
      return `zoompan=z='min(1.0+0.06*on/${frames},1.08)':x='${centerX}':y='${centerY}':d=1:s=${width}x${height}:fps=${fps}`;
  }
}

/** 静态图 → 带运镜的 mp4（Ken Burns），用于演示分镜与 Animatic */
export async function makeKenBurnsClip(opts: {
  inputPng: string;
  outMp4: string;
  durationSec: number;
  width: number;
  height: number;
  camera?: CameraSpec | null;
  fps?: number;
}): Promise<void> {
  const fps = opts.fps ?? 24;
  const duration = Math.max(1, Math.min(60, opts.durationSec || 5));
  fs.mkdirSync(path.dirname(opts.outMp4), { recursive: true });
  const vf = [
    `scale=${opts.width}:${opts.height}:force_original_aspect_ratio=increase`,
    `crop=${opts.width}:${opts.height}`,
    zoompanExpr(opts.camera?.move, duration, fps, opts.width, opts.height),
    'format=yuv420p',
  ].join(',');
  await run([
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-loop', '1',
    '-i', opts.inputPng,
    '-t', String(duration),
    '-vf', vf,
    '-r', String(fps),
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-movflags', '+faststart',
    opts.outMp4,
  ]);
}

/** 把任意视频规整为统一尺寸 / 帧率的片段（用于拼接前对齐） */
export async function normalizeClip(opts: {
  input: string;
  outMp4: string;
  durationSec: number;
  width: number;
  height: number;
  fps?: number;
}): Promise<void> {
  const fps = opts.fps ?? 24;
  const duration = Math.max(1, Math.min(120, opts.durationSec || 5));
  const vf = [
    `scale=${opts.width}:${opts.height}:force_original_aspect_ratio=decrease`,
    `pad=${opts.width}:${opts.height}:(ow-iw)/2:(oh-ih)/2:black`,
    'setsar=1',
    `fps=${fps}`,
  ].join(',');
  await run([
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-stream_loop', '-1',
    '-i', opts.input,
    '-t', String(duration),
    '-vf', vf,
    '-an',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    opts.outMp4,
  ]);
}

/** 拼接同规格片段（concat demuxer） */
export async function concatClips(clipAbsPaths: string[], outMp4: string, cwd: string): Promise<void> {
  const listPath = path.join(cwd, 'concat-list.txt');
  const lines = clipAbsPaths.map((abs) => `file '${abs.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`);
  fs.writeFileSync(listPath, `${lines.join('\n')}\n`, 'utf8');
  await run(
    [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      outMp4,
    ],
    cwd,
    240_000,
  );
}

/** 烧录字幕；cwd 设为字幕所在目录以规避 Windows 盘符转义 */
export async function burnSubtitles(inputMp4: string, srtAbs: string, outMp4: string): Promise<void> {
  const dir = path.dirname(srtAbs);
  const name = path.basename(srtAbs);
  const outName = path.basename(outMp4);
  const inputName = path.relative(dir, inputMp4) || inputMp4;
  const style =
    "FontName=Microsoft YaHei,FontSize=20,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=1,Shadow=0,MarginV=28";
  await run(
    [
      '-y',
      '-hide_banner',
      '-loglevel', 'error',
      '-i', inputName,
      '-vf', `subtitles=${name}:force_style='${style}'`,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '20',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outName,
    ],
    dir,
    300_000,
  );
}
