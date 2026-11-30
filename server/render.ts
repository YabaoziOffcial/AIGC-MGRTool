/**
 * 演示渲染引擎（Demo Renderer）
 * 不依赖任何本地模型 / 云 API / ffmpeg：按「提示词 + 风格 + 种子」程序化生成
 * 电影感分镜静帧（SVG）与可播放的动态分镜（SVG + SMIL 动画）。
 * 真实模型接入后，本文件只作为「未配置模型时的兜底渲染器」，接口不变。
 */
import type { AspectRatio, CameraSpec } from '../shared/types.ts';
import { hashString } from './util.ts';

type Palette = {
  sky: [string, string, string];
  glow: string;
  accent: string;
  ground: [string, string];
  fog: string;
  ink: string;
};

type Theme = 'night' | 'dusk' | 'mist' | 'warm' | 'sea' | 'abstract';

const THEMES: Record<Theme, Palette> = {
  night: {
    sky: ['#03050d', '#0a1226', '#1d2f52'],
    glow: '#6d7dff',
    accent: '#ff4d8d',
    ground: ['#080d17', '#02040a'],
    fog: '#8fa8e8',
    ink: '#02040a',
  },
  dusk: {
    sky: ['#120c1c', '#3c1f3c', '#8a4a4e'],
    glow: '#ffb36b',
    accent: '#ff7a59',
    ground: ['#1a1018', '#08060c'],
    fog: '#f0b38a',
    ink: '#0b0710',
  },
  mist: {
    sky: ['#0a1213', '#16292a', '#3f5c54'],
    glow: '#cfe8d8',
    accent: '#e8d9a8',
    ground: ['#101a19', '#070d0c'],
    fog: '#b9d6c8',
    ink: '#08100f',
  },
  warm: {
    sky: ['#150d09', '#3a2014', '#8a5330'],
    glow: '#ffca8a',
    accent: '#ff9c5c',
    ground: ['#1b110b', '#0a0605'],
    fog: '#f0c79a',
    ink: '#0d0806',
  },
  sea: {
    sky: ['#040b14', '#0c2536', '#2a5a6b'],
    glow: '#ffb56b',
    accent: '#6be0d0',
    ground: ['#061420', '#03080e'],
    fog: '#9fd7d8',
    ink: '#03080e',
  },
  abstract: {
    sky: ['#08080f', '#1a1330', '#3b2a6b'],
    glow: '#a48bff',
    accent: '#22d3ee',
    ground: ['#0b0a14', '#050509'],
    fog: '#b9aaff',
    ink: '#050509',
  },
};

const STYLE_TINT: Record<string, Partial<Palette> & { theme?: Theme }> = {
  'rain-neon': { accent: '#ff4d8d', glow: '#6d7dff', fog: '#9bb4ff' },
  'warm-film': { accent: '#ff9c5c', glow: '#ffca8a', fog: '#f0c79a' },
  'ink-wash': { accent: '#e8d9a8', glow: '#cfe8d8', fog: '#b9d6c8', theme: 'mist' },
  'cyber-cold': { accent: '#22d3ee', glow: '#49e6ff', fog: '#7fd8ee' },
  'fairy-soft': { accent: '#ffc2e2', glow: '#c9a8ff', fog: '#f0c8ff' },
  documentary: { accent: '#d8cfbf', glow: '#e8dfcf', fog: '#cfc8bb', theme: 'mist' },
};

const DIMENSIONS: Record<AspectRatio, [number, number]> = {
  '16:9': [1280, 720],
  '9:16': [720, 1280],
  '1:1': [900, 900],
  '4:3': [1024, 768],
  '3:4': [768, 1024],
};

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function detectTheme(prompt: string, styleId?: string | null): Theme {
  const p = prompt.toLowerCase();
  const has = (...words: string[]) => words.some((w) => p.includes(w));
  if (has('海', '湖', '水面', '日落', 'sea', 'ocean', 'beach')) return 'sea';
  if (has('山', '森林', '荒野', '雾', 'mountain', 'forest', 'valley')) return 'mist';
  if (has('室内', '房间', '窗', '灯', 'interior', 'room', 'window')) return 'warm';
  if (has('特写', '回眸', '肖像', '人物', '角色', 'close', 'portrait', 'face')) return 'night';
  if (has('黄昏', '夕阳', 'dusk', 'sunset', '暖')) return 'dusk';
  if (has('雨', '夜', '霓虹', '巷', '城市', '街', 'rain', 'neon', 'city', 'street', 'roof', '天台')) return 'night';
  const tint = styleId ? STYLE_TINT[styleId] : undefined;
  if (tint?.theme) return tint.theme;
  const themes: Theme[] = ['night', 'dusk', 'mist', 'warm', 'sea', 'abstract'];
  return themes[hashString(prompt || 'scene') % themes.length];
}

function subjectKind(prompt: string): 'portrait' | 'figure' | 'none' {
  const p = prompt.toLowerCase();
  if (/(特写|close|肖像|回眸|face|人像)/.test(p)) return 'portrait';
  if (/(人物|角色|女主|男主|她|他|girl|boy|woman|man|character|figure)/.test(p)) return 'figure';
  return 'none';
}

function esc(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export interface RenderOptions {
  prompt: string;
  ratio: AspectRatio;
  seed: number;
  styleId?: string | null;
  animated?: boolean;
  durationSec?: number;
  camera?: CameraSpec | null;
  label?: string;
}

export function renderScene(opts: RenderOptions): string {
  const { prompt, ratio, seed, animated = false, durationSec = 5, camera, label } = opts;
  const [w, h] = DIMENSIONS[ratio] ?? DIMENSIONS['16:9'];
  const rand = mulberry32(seed || 1);
  const theme = detectTheme(prompt, opts.styleId);
  const base = { ...THEMES[theme] };
  const tint = opts.styleId ? STYLE_TINT[opts.styleId] : undefined;
  const palette: Palette = {
    ...base,
    ...(tint
      ? {
          accent: tint.accent ?? base.accent,
          glow: tint.glow ?? base.glow,
          fog: tint.fog ?? base.fog,
        }
      : {}),
  };
  const kind = subjectKind(prompt);
  const horizon = h * (0.52 + rand() * 0.12);
  const orbX = w * (0.28 + rand() * 0.44);
  const orbY = horizon - h * (0.06 + rand() * 0.12);
  const orbR = Math.min(w, h) * (0.16 + rand() * 0.16);
  const id = (name: string) => `${name}-${(seed % 100000).toString(36)}`;

  const defs: string[] = [];
  defs.push(`
    <linearGradient id="${id('sky')}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${palette.sky[0]}"/>
      <stop offset="0.55" stop-color="${palette.sky[1]}"/>
      <stop offset="1" stop-color="${palette.sky[2]}"/>
    </linearGradient>`);
  defs.push(`
    <radialGradient id="${id('glow')}" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0" stop-color="${palette.glow}" stop-opacity="0.95"/>
      <stop offset="0.45" stop-color="${palette.glow}" stop-opacity="0.35"/>
      <stop offset="1" stop-color="${palette.glow}" stop-opacity="0"/>
    </radialGradient>`);
  defs.push(`
    <radialGradient id="${id('vignette')}" cx="0.5" cy="0.48" r="0.78">
      <stop offset="0.55" stop-color="#000" stop-opacity="0"/>
      <stop offset="1" stop-color="#000" stop-opacity="0.46"/>
    </radialGradient>`);
  defs.push(`
    <linearGradient id="${id('ground')}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${palette.ground[0]}"/>
      <stop offset="1" stop-color="${palette.ground[1]}"/>
    </linearGradient>`);
  defs.push(`
    <linearGradient id="${id('beam')}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${palette.fog}" stop-opacity="0.3"/>
      <stop offset="1" stop-color="${palette.fog}" stop-opacity="0"/>
    </linearGradient>`);
  defs.push(`
    <filter id="${id('soft')}" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${(Math.min(w, h) * 0.018).toFixed(1)}"/>
    </filter>`);
  defs.push(`
    <filter id="${id('haze')}" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${(Math.min(w, h) * 0.045).toFixed(1)}"/>
    </filter>`);
  defs.push(`
    <filter id="${id('grain')}">
      <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="3" seed="${seed % 997}"/>
      <feColorMatrix type="saturate" values="0"/>
      <feComponentTransfer><feFuncA type="linear" slope="0.1"/></feComponentTransfer>
    </filter>`);

  const body: string[] = [];

  // 天空
  body.push(`<rect width="${w}" height="${h}" fill="url(#${id('sky')})"/>`);

  // 光斑 / 星球
  body.push(`<circle cx="${orbX.toFixed(1)}" cy="${orbY.toFixed(1)}" r="${orbR.toFixed(1)}" fill="url(#${id('glow')})" opacity="0.9"/>`);
  body.push(
    `<circle cx="${orbX.toFixed(1)}" cy="${orbY.toFixed(1)}" r="${(orbR * 0.22).toFixed(1)}" fill="${palette.glow}" opacity="0.55" filter="url(#${id('soft')})"/>`,
  );

  // 云层 / 雾带
  const clouds = 3 + Math.floor(rand() * 4);
  for (let i = 0; i < clouds; i++) {
    const cy = h * (0.15 + rand() * 0.4);
    const cw = w * (0.25 + rand() * 0.5);
    const ch = h * (0.02 + rand() * 0.05);
    body.push(
      `<ellipse cx="${(rand() * w).toFixed(0)}" cy="${cy.toFixed(0)}" rx="${(cw / 2).toFixed(0)}" ry="${ch.toFixed(0)}" fill="${palette.fog}" opacity="${(0.06 + rand() * 0.1).toFixed(2)}" filter="url(#${id('haze')})"/>`,
    );
  }

  // 远景：山脊 或 天际线
  const useMountains = theme === 'mist' || theme === 'sea' || rand() > 0.55;
  if (useMountains) {
    for (let layer = 0; layer < 2; layer++) {
      const pts: string[] = [];
      const baseY = horizon + layer * h * 0.03;
      const amp = h * (0.07 + layer * 0.05);
      const steps = 7;
      pts.push(`0,${h}`);
      for (let i = 0; i <= steps; i++) {
        const x = (w / steps) * i;
        const y = baseY - Math.sin((i / steps) * Math.PI * (1.2 + rand() * 0.8) + rand()) * amp - rand() * amp * 0.4;
        pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
      }
      pts.push(`${w},${h}`);
      body.push(
        `<polygon points="${pts.join(' ')}" fill="${palette.ink}" opacity="${(0.9 - layer * 0.25).toFixed(2)}"/>`,
      );
    }
  } else {
    // 建筑群 + 窗户
    const rows = [
      { y: horizon - h * 0.05, hMin: 0.12, hMax: 0.3, op: 0.85, color: palette.ink },
      { y: horizon + h * 0.02, hMin: 0.2, hMax: 0.55, op: 0.95, color: palette.ink },
    ];
    rows.forEach((rowInfo, ri) => {
      let x = -w * 0.04;
      while (x < w) {
        const bw = w * (0.05 + rand() * 0.1);
        const bh = h * lerp(rowInfo.hMin, rowInfo.hMax, rand()) * (1 - ri * 0.25);
        const by = rowInfo.y - bh;
        body.push(
          `<rect x="${x.toFixed(0)}" y="${by.toFixed(0)}" width="${bw.toFixed(0)}" height="${(h - by).toFixed(0)}" fill="${rowInfo.color}" opacity="${rowInfo.op}"/>`,
        );
        // 窗灯
        const cols = Math.max(2, Math.floor(bw / (w * 0.014)));
        const rowsN = Math.max(3, Math.floor(bh / (h * 0.032)));
        for (let cx = 0; cx < cols; cx++) {
          for (let cy = 0; cy < rowsN; cy++) {
            if (rand() > 0.62) continue;
            const winW = bw / cols * 0.42;
            const winH = bh / rowsN * 0.34;
            body.push(
              `<rect x="${(x + (bw / cols) * cx + winW * 0.7).toFixed(1)}" y="${(by + (bh / rowsN) * cy + winH * 0.8).toFixed(1)}" width="${winW.toFixed(1)}" height="${winH.toFixed(1)}" fill="${rand() > 0.6 ? palette.accent : palette.glow}" opacity="${(0.25 + rand() * 0.55).toFixed(2)}"/>`,
            );
          }
        }
        x += bw + w * (0.004 + rand() * 0.02);
      }
    });
  }

  // 地平线雾光 + 路灯（制造纵深）
  body.push(
    `<ellipse cx="${(w * 0.5).toFixed(0)}" cy="${horizon.toFixed(0)}" rx="${(w * 0.62).toFixed(0)}" ry="${(h * 0.1).toFixed(0)}" fill="${palette.glow}" opacity="0.18" filter="url(#${id('haze')})"/>`,
  );
  body.push(
    `<ellipse cx="${orbX.toFixed(0)}" cy="${orbY.toFixed(0)}" rx="${(orbR * 1.9).toFixed(0)}" ry="${(orbR * 0.035).toFixed(0)}" fill="${palette.glow}" opacity="0.22" filter="url(#${id('soft')})"/>`,
  );
  if (theme !== 'sea') {
    for (let i = 0; i < 3; i++) {
      const lx = w * (0.1 + rand() * 0.8);
      const ly = horizon - h * (0.01 + rand() * 0.05);
      body.push(
        `<circle cx="${lx.toFixed(0)}" cy="${ly.toFixed(0)}" r="${(Math.min(w, h) * 0.022).toFixed(1)}" fill="${palette.fog}" opacity="0.5" filter="url(#${id('soft')})"/>`,
      );
      body.push(
        `<rect x="${(lx - w * 0.004).toFixed(1)}" y="${(ly + h * 0.01).toFixed(1)}" width="${(w * 0.008).toFixed(1)}" height="${(h * 0.24).toFixed(0)}" fill="${palette.glow}" opacity="0.1" filter="url(#${id('haze')})"/>`,
      );
    }
  }

  // 地面 / 水面
  body.push(`<rect x="0" y="${horizon.toFixed(0)}" width="${w}" height="${(h - horizon).toFixed(0)}" fill="url(#${id('ground')})"/>`);
  if (theme === 'sea') {
    for (let i = 0; i < 7; i++) {
      const y = horizon + (h - horizon) * (i / 7);
      body.push(
        `<rect x="${(w * 0.05).toFixed(0)}" y="${y.toFixed(0)}" width="${(w * 0.9).toFixed(0)}" height="${(1 + rand() * 2).toFixed(1)}" fill="${palette.glow}" opacity="${(0.06 + rand() * 0.16).toFixed(2)}"/>`,
      );
    }
  } else {
    // 湿地面反光（竖条）
    const reflections = 5 + Math.floor(rand() * 5);
    for (let i = 0; i < reflections; i++) {
      const x = rand() * w;
      const rw = w * (0.004 + rand() * 0.02);
      body.push(
        `<rect x="${x.toFixed(0)}" y="${horizon.toFixed(0)}" width="${rw.toFixed(1)}" height="${(h - horizon).toFixed(0)}" fill="${rand() > 0.5 ? palette.accent : palette.glow}" opacity="${(0.05 + rand() * 0.14).toFixed(2)}"/>`,
      );
    }
  }

  // 光束
  const beamX = w * (0.1 + rand() * 0.8);
  body.push(
    `<polygon points="${beamX.toFixed(0)},0 ${(beamX + w * 0.12).toFixed(0)},0 ${(beamX - w * 0.15).toFixed(0)},${h} ${(beamX - w * 0.3).toFixed(0)},${h}" fill="url(#${id('beam')})" opacity="0.5" filter="url(#${id('haze')})"/>`,
  );

  // 主体剪影
  if (kind === 'portrait') {
    const cx = w * (0.44 + rand() * 0.12);
    const headR = Math.min(w, h) * 0.125;
    const headY = h * 0.47;
    const shoulderW = headR * 3.4;
    const bodyTop = headY + headR * 1.15;
    body.push(`
      <defs><linearGradient id="${id('fig')}" x1="0" y1="0" x2="1" y2="0.4">
        <stop offset="0" stop-color="#05060c"/><stop offset="0.62" stop-color="#0a0d18"/><stop offset="1" stop-color="#1b2235"/>
      </linearGradient></defs>
      <ellipse cx="${cx}" cy="${h * 0.965}" rx="${shoulderW * 0.72}" ry="${h * 0.03}" fill="#000" opacity="0.45" filter="url(#${id('soft')})"/>
      <path d="M ${cx - shoulderW / 2} ${h} C ${cx - shoulderW / 2} ${bodyTop + headR * 0.9}, ${cx - headR * 1.12} ${bodyTop}, ${cx - headR * 0.98} ${headY + headR * 0.35}
               C ${cx - headR * 0.92} ${headY - headR * 1.05}, ${cx + headR * 0.92} ${headY - headR * 1.05}, ${cx + headR * 0.98} ${headY + headR * 0.35}
               C ${cx + headR * 1.12} ${bodyTop}, ${cx + shoulderW / 2} ${bodyTop + headR * 0.9}, ${cx + shoulderW / 2} ${h} Z"
            fill="url(#${id('fig')})"/>
      <ellipse cx="${cx}" cy="${headY}" rx="${headR}" ry="${headR * 1.1}" fill="#080a12"/>
      <path d="M ${cx - headR * 0.98} ${headY + headR * 0.2} C ${cx - headR * 1.15} ${headY + headR * 0.9}, ${cx - headR * 0.85} ${bodyTop}, ${cx - shoulderW * 0.42} ${bodyTop + headR * 0.7}"
            stroke="${palette.glow}" stroke-width="${(headR * 0.05).toFixed(1)}" fill="none" opacity="0.5" filter="url(#${id('soft')})"/>
      <path d="M ${cx + headR * 0.75} ${headY - headR * 0.55} C ${cx + headR * 1.02} ${headY + headR * 0.15}, ${cx + headR * 0.92} ${headY + headR * 1.0}, ${cx + headR * 0.62} ${bodyTop + headR * 0.3}"
            stroke="${palette.accent}" stroke-width="${(headR * 0.035).toFixed(1)}" fill="none" opacity="0.8" filter="url(#${id('soft')})"/>
      <path d="M ${cx - headR * 0.6} ${headY - headR * 0.85} C ${cx} ${headY - headR * 1.32}, ${cx + headR * 0.6} ${headY - headR * 0.85}, ${cx + headR * 0.45} ${headY - headR * 0.42}"
            stroke="${palette.fog}" stroke-width="${(headR * 0.05).toFixed(1)}" fill="none" opacity="0.22" filter="url(#${id('soft')})"/>
      <ellipse cx="${cx - headR * 0.1}" cy="${headY + headR * 0.3}" rx="${headR * 0.7}" ry="${headR * 0.2}" fill="${palette.fog}" opacity="0.05"/>
    `);
  } else if (kind === 'figure') {
    const cx = w * (0.34 + rand() * 0.32);
    const fy = horizon + (h - horizon) * 0.12;
    const fh = h * (0.2 + rand() * 0.12);
    const fw = fh * 0.3;
    body.push(`
      <g opacity="0.96">
        <ellipse cx="${cx}" cy="${fy + fh}" rx="${fw * 1.5}" ry="${fh * 0.06}" fill="#000" opacity="0.5" filter="url(#${id('soft')})"/>
        <circle cx="${cx}" cy="${fy}" r="${fh * 0.11}" fill="${palette.ink}"/>
        <path d="M ${cx - fw * 0.42} ${fy + fh} L ${cx - fw * 0.3} ${fy + fh * 0.24} Q ${cx} ${fy + fh * 0.12} ${cx + fw * 0.3} ${fy + fh * 0.24} L ${cx + fw * 0.42} ${fy + fh} Z" fill="${palette.ink}"/>
        <path d="M ${cx + fw * 0.22} ${fy + fh * 0.3} L ${cx + fw * 0.34} ${fy + fh} " stroke="${palette.glow}" stroke-width="${(fw * 0.05).toFixed(1)}" opacity="0.5"/>
        ${theme === 'night' ? `<path d="M ${cx - fw * 0.62} ${fy + fh * 0.42} A ${fw * 0.6} ${fw * 0.45} 0 0 1 ${cx + fw * 0.62} ${fy + fh * 0.42} Z" fill="${palette.accent}" opacity="0.28"/><rect x="${cx - 1.2}" y="${fy + fh * 0.42}" width="2.4" height="${fh * 0.5}" fill="${palette.accent}" opacity="0.5"/>` : ''}
      </g>`);
  }

  // 氛围：雨 / 尘 / 光斑
  const rain = /(雨|rain|storm)/i.test(prompt);
  const bokeh = theme === 'night' || theme === 'abstract' || /(霓虹|neon|灯)/i.test(prompt);
  const atmos: string[] = [];
  if (rain) {
    for (let i = 0; i < 90; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const len = h * (0.02 + rand() * 0.05);
      atmos.push(
        `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x - len * 0.18).toFixed(1)}" y2="${(y + len).toFixed(1)}" stroke="${palette.fog}" stroke-width="${(0.6 + rand() * 1.1).toFixed(1)}" opacity="${(0.08 + rand() * 0.22).toFixed(2)}"/>`,
      );
    }
  }
  if (bokeh) {
    for (let i = 0; i < 20; i++) {
      const r = Math.min(w, h) * (0.006 + rand() * 0.02);
      atmos.push(
        `<circle cx="${(rand() * w).toFixed(0)}" cy="${(rand() * h).toFixed(0)}" r="${r.toFixed(1)}" fill="${rand() > 0.5 ? palette.accent : palette.glow}" opacity="${(0.12 + rand() * 0.3).toFixed(2)}" filter="url(#${id('soft')})"/>`,
      );
    }
  }
  if (theme === 'mist' || theme === 'sea') {
    atmos.push(
      `<rect x="0" y="${(horizon - h * 0.08).toFixed(0)}" width="${w}" height="${(h * 0.16).toFixed(0)}" fill="${palette.fog}" opacity="0.1" filter="url(#${id('haze')})"/>`,
    );
  }

  const atmosGroup = atmos.join('');
  const scene = `${body.join('')}${atmosGroup}`;

  // 底部渐层（电影感压暗）
  const grade = `<rect y="${h * 0.7}" width="${w}" height="${h * 0.3}" fill="#000" opacity="0.15"/>`;
  const grain = `<rect width="${w}" height="${h}" filter="url(#${id('grain')})" opacity="0.34" style="mix-blend-mode:overlay"/>`;
  const vignette = `<rect width="${w}" height="${h}" fill="url(#${id('vignette')})"/>`;
  const caption = `<text x="${Math.round(w * 0.024)}" y="${Math.round(h * 0.972)}" font-family="ui-monospace, Consolas, monospace" font-size="${Math.max(9, Math.round(h * 0.014))}" fill="#ffffff" opacity="0.26" letter-spacing="0.06em">${esc(label ?? `DEMO · SEED ${seed % 99991}`)}</text>`;

  let sceneMarkup = scene;
  if (animated) {
    const cx = w / 2;
    const cy = h / 2;
    const move = camera?.move ?? 'push_in';
    const speed = camera?.speed ?? 0.6;
    let transform: string;
    switch (move) {
      case 'pull_out':
        transform = `1.06;1.0`;
        break;
      case 'pan_left':
        transform = `translate(0,0);translate(${(w * 0.04).toFixed(0)},0)`;
        break;
      case 'pan_right':
        transform = `translate(0,0);translate(-${(w * 0.04).toFixed(0)},0)`;
        break;
      case 'tilt_up':
        transform = `translate(0,${(h * 0.03).toFixed(0)});translate(0,0)`;
        break;
      case 'orbit':
        transform = `1.03;1.09`;
        break;
      default:
        transform = `1.0;${(1.02 + speed * 0.05).toFixed(3)}`;
    }
    sceneMarkup = `
      <g transform="translate(${cx} ${cy})">
        <g>
          ${move === 'push_in' || move === 'pull_out' || move === 'orbit' ? `<animateTransform attributeName="transform" type="scale" values="${transform}" dur="${durationSec}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>` : ''}
          ${move === 'pan_left' || move === 'pan_right' || move === 'tilt_up' ? `<animateTransform attributeName="transform" type="translate" values="${transform}" dur="${durationSec}s" fill="freeze" calcMode="spline" keySplines="0.4 0 0.2 1"/>` : ''}
          <g transform="translate(${-cx} ${-cy})">${sceneMarkup}</g>
        </g>
      </g>`;
  }

  const pulse = animated
    ? `<circle cx="${orbX.toFixed(0)}" cy="${orbY.toFixed(0)}" r="${(orbR * 0.55).toFixed(0)}" fill="${palette.glow}" opacity="0.18" filter="url(#${id('soft')})">
         <animate attributeName="opacity" values="0.12;0.3;0.12" dur="${(durationSec * 1.6).toFixed(1)}s" repeatCount="indefinite"/>
       </circle>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice">
  <defs>${defs.join('')}</defs>
  ${sceneMarkup}
  ${pulse}
  ${grade}
  ${grain}
  ${vignette}
  ${caption}
</svg>`;
}

/** 资产卡 / 角色立绘的预览图（不带动画，构图更居中） */
export function renderAssetPreview(opts: {
  prompt: string;
  name: string;
  kind: string;
  seed: number;
  styleId?: string | null;
  ratio?: AspectRatio;
}): string {
  return renderScene({
    prompt: `${opts.prompt} ${opts.name} ${opts.kind === 'video' ? '动态' : ''}`,
    ratio: opts.ratio ?? (opts.kind === 'video' ? '16:9' : '1:1'),
    seed: opts.seed,
    styleId: opts.styleId,
    label: `DEMO · ${opts.name.slice(0, 18)}`,
  });
}

export function svgDataUrl(svg: string): string {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}
