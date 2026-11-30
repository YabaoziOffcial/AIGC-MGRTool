import fs from 'node:fs';
import path from 'node:path';
import type { AspectRatio, GenMode, Shot } from '../shared/types.ts';
import { DEMO_MODEL } from '../shared/constants.ts';
import { ensureProjectDirs, projectDir, toPosix } from './config.ts';
import { all, db, getProjectRow, run, updateProjectJson } from './db.ts';
import { renderAssetPreview, renderScene } from './render.ts';
import { syncShotRefs } from './refs.ts';
import { hashString, now, safeJson, uid } from './util.ts';

const DAY = 24 * 3600 * 1000;

const SCRIPT_EP1 = `第 1 集 · 雨夜重逢

【场景】老城巷口 · 夜 · 外
雨下得很大，霓虹在积水里碎成一片。
林见夏撑着透明伞，站在巷口，像是在等什么人。
远处，陈默从雨幕里慢慢走来，手里提着一只旧行李箱。

林见夏（低声）：「你迟到了三年。」
陈默：「我以为你不会等。」
林见夏：「我每天都来。」

陈默停在她面前，雨水顺着伞骨落下来，砸在两人之间的水面上。
他抬起手，又停在半空，最后只是把伞往她那边偏了偏。

陈默：「这次回来，我不走了。」
林见夏没有回答，只是把伞收了起来。
雨落在她脸上，她第一次笑了一下。

【场景】老城巷口 · 雨停 · 外
远处，一辆黑色轿车停在巷尾，车灯一直没有熄。
玻璃后面，有人举起相机，快门声被雨声盖住。

【场景】天台 · 夜 · 外
天台上风很大，城市的灯在脚下铺开。
陈默掏出火机，火苗被风吹得摇晃。
手机亮起，屏幕上是一条没有署名的信息：
「你以为你回来得正是时候？」
`;

const SCRIPT_EP2 = `第 2 集 · 天台风声

【场景】天台 · 夜 · 外
风把广告牌吹得哐哐作响。
林见夏追上天台，看见陈默站在护栏边，背影很直。
她说：「照片是我拍的。」

陈默没有回头，只是把手里的照片一张张松开，让它们飞下楼去。
「那你为什么现在才说？」
霓虹在天台地面上明明灭灭。
`;

interface SeedAssetSpec {
  key: string;
  name: string;
  kind: 'image' | 'video' | 'frame' | 'audio';
  role: string;
  prompt: string;
  file: string;
  ratio?: AspectRatio;
}

const ASSET_SPECS: SeedAssetSpec[] = [
  {
    key: 'lin',
    name: '林见夏',
    kind: 'image',
    role: '角色',
    prompt: '清冷少女，雨夜，透明伞，冷调灯光，电影感人像，浅景深',
    file: 'assets/demo/lin-jianxia.svg',
    ratio: '1:1',
  },
  {
    key: 'chen',
    name: '陈默',
    kind: 'image',
    role: '角色',
    prompt: '沉默的男人，风衣，雨夜街头，侧脸，冷调，35mm',
    file: 'assets/demo/chen-mo.svg',
    ratio: '1:1',
  },
  {
    key: 'alley',
    name: '老城巷口',
    kind: 'image',
    role: '场景',
    prompt: '老城区巷口，雨夜，霓虹倒影，湿地面，电影感宽银幕',
    file: 'assets/demo/alley-night.svg',
    ratio: '16:9',
  },
  {
    key: 'roof',
    name: '天台',
    kind: 'image',
    role: '场景',
    prompt: '城市天台，夜，远处万家灯火，风吹动广告牌，冷调',
    file: 'assets/demo/rooftop.svg',
    ratio: '16:9',
  },
  {
    key: 'umbrella',
    name: '透明伞',
    kind: 'image',
    role: '道具',
    prompt: '透明雨伞特写，雨滴，霓虹反光，极近特写',
    file: 'assets/demo/umbrella.svg',
    ratio: '4:3',
  },
  {
    key: 'lighter',
    name: '旧打火机',
    kind: 'image',
    role: '道具',
    prompt: '旧金属打火机，火苗，夜景背景虚化，暖冷对比',
    file: 'assets/demo/lighter.svg',
    ratio: '4:3',
  },
  {
    key: 'frame',
    name: '回眸参考帧',
    kind: 'frame',
    role: '参考帧',
    prompt: '少女回眸，雨夜，浅景深，胶片颗粒，首帧参考',
    file: 'assets/demo/frame-glance.svg',
    ratio: '16:9',
  },
];

interface SeedShotSpec {
  no: number;
  scene: string;
  dialogue: string | null;
  prompt: string;
  mode: GenMode;
  duration: number;
  status: 'draft' | 'generated' | 'failed' | 'final';
  versions: number;
  model?: string;
  refer?: string[];
}

const EP1_SHOTS: SeedShotSpec[] = [
  {
    no: 1,
    scene: '老城巷口',
    dialogue: null,
    prompt: '远景，雨夜的老城巷口，霓虹在湿地面碎成光斑，空镜，电影感宽银幕，@老城巷口',
    mode: 't2v',
    duration: 5,
    status: 'final',
    versions: 1,
    refer: ['alley'],
  },
  {
    no: 2,
    scene: '老城巷口',
    dialogue: '你迟到了三年。',
    prompt: '中景，@林见夏 撑透明伞站在巷口，雨水顺着伞骨落下，霓虹反光，回眸，浅景深，@老城巷口',
    mode: 'first_frame',
    duration: 6,
    status: 'generated',
    versions: 3,
    refer: ['lin', 'alley', 'umbrella'],
  },
  {
    no: 3,
    scene: '老城巷口',
    dialogue: null,
    prompt: '特写，透明伞下的雨滴，霓虹光斑穿过伞面，冷调高对比，@透明伞',
    mode: 't2v',
    duration: 4,
    status: 'generated',
    versions: 1,
    refer: ['umbrella'],
  },
  {
    no: 4,
    scene: '老城巷口',
    dialogue: '我以为你不会等。',
    prompt: '全景，@陈默 提着旧行李箱从雨幕中走来，脚步缓慢，巷口灯光在他身后拉开长影，@老城巷口',
    mode: 'first_frame',
    duration: 7,
    status: 'failed',
    versions: 0,
    refer: ['chen', 'alley'],
  },
  {
    no: 5,
    scene: '老城巷口',
    dialogue: '我每天都来。',
    prompt: '中近景，两人在伞下对视，雨声，情绪克制，冷调，@林见夏 @陈默',
    mode: 'reference',
    duration: 6,
    status: 'draft',
    versions: 0,
    refer: ['lin', 'chen'],
  },
  {
    no: 6,
    scene: '老城巷口',
    dialogue: null,
    prompt: '特写，雨落在她脸上，她第一次笑，浅景深，胶片颗粒，@林见夏',
    mode: 'first_frame',
    duration: 5,
    status: 'generated',
    versions: 2,
    refer: ['lin'],
  },
  {
    no: 7,
    scene: '老城巷口',
    dialogue: '这次回来，我不走了。',
    prompt: '双人中景，他把伞往她那边偏，雨水落在地面炸开，暖色光晕，@林见夏 @陈默',
    mode: 'reference',
    duration: 6,
    status: 'draft',
    versions: 0,
    refer: ['lin', 'chen'],
  },
  {
    no: 8,
    scene: '巷尾',
    dialogue: null,
    prompt: '远景，雨停，黑色轿车停在巷尾，车灯未熄，玻璃后有人举起相机，冷调悬疑，@老城巷口',
    mode: 't2v',
    duration: 5,
    status: 'generated',
    versions: 1,
    refer: ['alley'],
  },
  {
    no: 9,
    scene: '天台',
    dialogue: '你以为你回来得正是时候？',
    prompt: '中景，天台风很大，@陈默 掏出火机，火苗摇晃，城市灯火在脚下铺开，@天台',
    mode: 'first_frame',
    duration: 6,
    status: 'generated',
    versions: 1,
    refer: ['chen', 'roof', 'lighter'],
  },
  {
    no: 10,
    scene: '天台',
    dialogue: null,
    prompt: '空镜，雨后的城市天台，广告牌被风吹动，远处霓虹逐渐熄灭，片尾氛围，@天台',
    mode: 't2v',
    duration: 8,
    status: 'draft',
    versions: 0,
    refer: ['roof'],
  },
];

export function seedDemoContent(projectId: string): void {
  const database = db(projectId);
  const existing = all<{ n: number }>(database, 'SELECT COUNT(*) AS n FROM chapter')[0];
  if (Number(existing?.n ?? 0) > 0) return;
  ensureProjectDirs(projectId);
  const project = getProjectRow(projectId);
  if (!project) return;
  const root = projectDir(projectId);
  const baseTime = now() - 3 * DAY;
  const style = project.style_preset ?? 'rain-neon';

  const writeFile = (rel: string, content: string): string => {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return rel;
  };

  /* ── 标签 ── */
  const tagIds = new Map<string, string>();
  for (const [name, color] of [
    ['角色', '#7c5cff'],
    ['场景', '#22d3ee'],
    ['道具', '#f5b642'],
    ['参考帧', '#3ddc97'],
  ] as const) {
    const id = uid('tag_');
    tagIds.set(name, id);
    run(database, 'INSERT OR IGNORE INTO tag (id, project_id, name, color) VALUES (?, ?, ?, ?)', id, projectId, name, color);
  }

  /* ── 素材 ── */
  const assetIds = new Map<string, string>();
  ASSET_SPECS.forEach((spec, i) => {
    const id = uid('ast_');
    const seed = hashString(spec.name) + i * 71;
    const svg = renderAssetPreview({
      prompt: spec.prompt,
      name: spec.name,
      kind: spec.kind,
      seed,
      styleId: style,
      ratio: spec.ratio ?? '1:1',
    });
    writeFile(spec.file, svg);
    const bytes = Buffer.byteLength(svg, 'utf8');
    const category = spec.role === '角色' ? 'character' : spec.role === '场景' ? 'scene' : spec.role === '道具' ? 'prop' : 'other';
    run(
      database,
      `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
        source, category, role, character_id, is_canonical, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'generated', ?, ?, NULL, 0, ?, NULL, ?, ?, NULL, 'active', ?, ?)`,
      id,
      projectId,
      spec.kind,
      spec.name,
      spec.file,
      spec.file,
      spec.ratio === '16:9' ? 1280 : spec.ratio === '9:16' ? 720 : 900,
      spec.ratio === '16:9' ? 720 : spec.ratio === '9:16' ? 1280 : 900,
      bytes,
      `seed-${seed}`,
      category,
      spec.role,
      spec.prompt,
      DEMO_MODEL.image,
      JSON.stringify({ seed, style, demo: true }),
      baseTime + i * 1800_000,
      baseTime + i * 1800_000,
    );
    const tagId = tagIds.get(spec.role);
    if (tagId) run(database, 'INSERT OR IGNORE INTO asset_tag (asset_id, tag_id) VALUES (?, ?)', id, tagId);
    assetIds.set(spec.key, id);
  });

  /* 示例角色：定妆照 = 各自的标准参考 */
  const characterIds = new Map<string, string>();
  for (const name of ['林见夏', '陈默']) {
    const spec = ASSET_SPECS.find((item) => item.name === name);
    const assetId = spec ? assetIds.get(spec.key) : null;
    if (!assetId) continue;
    const characterId = uid('chr_');
    run(
      database,
      'INSERT INTO character (id, project_id, name, description, style_prompt, canonical_asset_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      characterId,
      projectId,
      name,
      name === '林见夏' ? '27 岁，黑长直，冷白皮，克制、疏离，常穿深色风衣' : '32 岁，短发，胡茬，沉默寡言，旧风衣',
      '雨夜霓虹，冷调高对比，35mm 胶片质感',
      assetId,
      baseTime,
      baseTime,
    );
    run(database, 'UPDATE asset SET character_id = ?, is_canonical = 1 WHERE id = ?', characterId, assetId);
    characterIds.set(name, characterId);
  }

  /* 示例音色资产：绑定到角色，供后续 TTS 使用 */
  for (const [name, voiceId, gender, description] of [
    ['林见夏', 'lin-jianxia-01', '女', '清冷、克制、偏低音，适合雨夜独白'],
    ['陈默', 'chen-mo-01', '男', '低沉、沙哑、语速慢，适合沉默型男主'],
  ] as const) {
    const characterId = characterIds.get(name);
    if (!characterId) continue;
    const assetId = uid('ast_');
    run(
      database,
      `INSERT INTO asset (id, project_id, kind, name, file_path, thumb_path, width, height, duration_ms, file_size, content_hash,
        source, category, role, character_id, is_canonical, prompt, negative_prompt, model_key, params_json, parent_asset_id, status, created_at, updated_at)
       VALUES (?, ?, 'audio', ?, '', NULL, NULL, NULL, NULL, NULL, NULL, 'generated', 'voice', 'tts', NULL, 0, ?, NULL, 'demo', ?, NULL, 'active', ?, ?)`,
      assetId,
      projectId,
      `${name} · 音色`,
      description,
      JSON.stringify({ provider: 'demo', voice_id: voiceId, language: 'zh-CN', gender, description, sample_asset_id: null }),
      baseTime,
      baseTime,
    );
    run(database, 'UPDATE character SET voice_asset_id = ? WHERE id = ?', assetId, characterId);
  }
  run(database, 'UPDATE project SET cover_path = ? WHERE id = ?', 'assets/demo/alley-night.svg', projectId);

  /* ── 剧集 ── */
  const chapter1 = uid('chp_');
  const chapter2 = uid('chp_');
  run(
    database,
    `INSERT INTO chapter (id, project_id, no, title, content_text, order_index, status, created_at, updated_at)
     VALUES (?, ?, 1, ?, ?, 0, 'done', ?, ?)`,
    chapter1,
    projectId,
    '雨夜重逢',
    SCRIPT_EP1,
    baseTime,
    baseTime + 3 * 3600_000,
  );
  run(
    database,
    `INSERT INTO chapter (id, project_id, no, title, content_text, order_index, status, created_at, updated_at)
     VALUES (?, ?, 2, ?, ?, 1, 'draft', ?, ?)`,
    chapter2,
    projectId,
    '天台风声',
    SCRIPT_EP2,
    baseTime + 4 * 3600_000,
    baseTime + 4 * 3600_000,
  );

  /* ── 分镜 + 版本 ── */
  const createdShotIds: string[] = [];
  const insertShot = (
    chapterId: string,
    spec: SeedShotSpec,
    order: number,
    createdAt: number,
    forcedFail = false,
  ): Shot => {
    const id = uid('sht_');
    const firstFrameKey = spec.refer?.find((key) => ['lin', 'chen', 'alley', 'roof', 'umbrella', 'frame'].includes(key));
    const firstFrameId = spec.mode !== 't2v' && firstFrameKey ? assetIds.get(firstFrameKey) ?? null : null;
    run(
      database,
      `INSERT INTO shot (id, chapter_id, no, scene_name, dialogue, prompt, negative_prompt, gen_mode, duration_sec, aspect_ratio, model_key,
        camera_json, first_frame_asset_id, last_frame_asset_id, selected_version_id, status, order_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
      id,
      chapterId,
      spec.no,
      spec.scene,
      spec.dialogue,
      spec.prompt,
      spec.mode,
      spec.duration,
      project.aspect_ratio,
      spec.model ?? DEMO_MODEL.video,
      JSON.stringify({ move: spec.no % 2 === 0 ? 'push_in' : 'static', speed: 0.5 }),
      firstFrameId,
      spec.status === 'failed' ? 'failed' : spec.status === 'draft' ? 'draft' : spec.status,
      order,
      createdAt,
      createdAt,
    );
    const shot = all<Shot>(database, 'SELECT * FROM shot WHERE id = ?', id)[0];
    syncShotRefs(projectId, shot);

    for (let v = 0; v < spec.versions; v++) {
      const versionId = uid('ver_');
      const seed = hashString(`${id}-${v}`) + v * 977;
      const svg = renderScene({
        prompt: spec.prompt,
        ratio: project.aspect_ratio,
        seed,
        styleId: style,
        animated: true,
        durationSec: spec.duration,
        camera: safeJson(shot.camera_json, { move: 'push_in', speed: 0.5 }),
        label: `DEMO · SEED ${seed % 99991}`,
      });
      const poster = renderScene({
        prompt: spec.prompt,
        ratio: project.aspect_ratio,
        seed,
        styleId: style,
        animated: false,
        label: `DEMO · SEED ${seed % 99991}`,
      });
      const relVideo = writeFile(`renders/shots/${id}/${versionId}.svg`, svg);
      const relPoster = writeFile(`renders/shots/${id}/${versionId}-poster.svg`, poster);
      const params = {
        prompt: spec.prompt,
        model_key: spec.model ?? DEMO_MODEL.video,
        gen_mode: spec.mode,
        ratio: project.aspect_ratio,
        duration_sec: spec.duration,
        seed,
        style_id: style,
        demo: true,
        frozen_at: createdAt + 600_000,
        refs_snapshot: (spec.refer ?? []).map((key) => ({
          asset_id: assetIds.get(key),
          role: 'reference',
        })),
      };
      run(
        database,
        `INSERT INTO shot_version (id, shot_id, video_path, poster_path, thumb_path, params_json, model_key, seed, duration_sec, cost_amount, is_favorite, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        versionId,
        id,
        relVideo,
        relPoster,
        relPoster,
        JSON.stringify(params),
        spec.model ?? DEMO_MODEL.video,
        seed,
        spec.duration,
        v === 0 && spec.versions > 1 ? 1 : 0,
        createdAt + 600_000 + v * 90_000,
      );
      if (v === spec.versions - 1) {
        run(
          database,
          'UPDATE shot SET selected_version_id = ?, status = ?, updated_at = ? WHERE id = ?',
          versionId,
          spec.status === 'final' ? 'final' : 'generated',
          createdAt + 600_000 + v * 90_000,
          id,
        );
      }
      // 完成任务记录
      run(
        database,
        `INSERT INTO task (id, project_id, type, target_type, target_id, params_json, client_request_id, status, progress, stage,
          error_code, error_msg, attempt, max_attempt, created_at, started_at, finished_at)
         VALUES (?, ?, 'video_gen', 'shot', ?, ?, NULL, 'done', 1, '完成', NULL, NULL, 1, 3, ?, ?, ?)`,
        uid('task_'),
        projectId,
        id,
        JSON.stringify(params),
        createdAt + 590_000 + v * 90_000,
        createdAt + 595_000 + v * 90_000,
        createdAt + 600_000 + v * 90_000,
      );
    }
    if (forcedFail) {
      run(
        database,
        `INSERT INTO task (id, project_id, type, target_type, target_id, params_json, client_request_id, status, progress, stage,
          error_code, error_msg, attempt, max_attempt, created_at, started_at, finished_at)
         VALUES (?, ?, 'video_gen', 'shot', ?, ?, NULL, 'failed', 0.6, '失败', 'MODERATION',
          '参考图未通过内容审核：请更换 @陈默 的立绘或调整提示词后重试', 1, 3, ?, ?, ?)`,
        uid('task_'),
        projectId,
        id,
        JSON.stringify({
          prompt: spec.prompt,
          model_key: spec.model ?? DEMO_MODEL.video,
          gen_mode: spec.mode,
          ratio: project.aspect_ratio,
          duration_sec: spec.duration,
          style_id: style,
          demo: true,
        }),
        createdAt + 300_000,
        createdAt + 305_000,
        createdAt + 360_000,
      );
    }
    createdShotIds.push(id);
    return all<Shot>(database, 'SELECT * FROM shot WHERE id = ?', id)[0];
  };

  EP1_SHOTS.forEach((spec, i) => insertShot(chapter1, spec, 0, baseTime + i * 600_000, spec.status === 'failed'));

  const ep2Shots: SeedShotSpec[] = [
    {
      no: 1,
      scene: '天台',
      dialogue: '照片是我拍的。',
      prompt: '中景，@林见夏 追上天台，风很大，城市灯火在背景铺开，情绪紧张，@天台',
      mode: 'first_frame',
      duration: 5,
      status: 'draft',
      versions: 0,
      refer: ['lin', 'roof'],
    },
    {
      no: 2,
      scene: '天台',
      dialogue: '那你为什么现在才说？',
      prompt: '近景，@陈默 站在护栏边，照片被风吹散，冷调，@天台',
      mode: 'reference',
      duration: 6,
      status: 'draft',
      versions: 0,
      refer: ['chen', 'roof'],
    },
    {
      no: 3,
      scene: '天台',
      dialogue: null,
      prompt: '特写，照片在风里翻飞，霓虹明明灭灭，浅景深',
      mode: 't2v',
      duration: 4,
      status: 'draft',
      versions: 0,
    },
    {
      no: 4,
      scene: '老城巷口',
      dialogue: null,
      prompt: '空镜，深夜的巷口，雨水从屋檐滴落，无人，孤独感',
      mode: 't2v',
      duration: 5,
      status: 'draft',
      versions: 0,
    },
    {
      no: 5,
      scene: '天台',
      dialogue: '这次，换我等你。',
      prompt: '双人中景，@林见夏 与 @陈默 在天台对视，远处天际发白，晨光，@天台',
      mode: 'reference',
      duration: 7,
      status: 'draft',
      versions: 0,
      refer: ['lin', 'chen', 'roof'],
    },
  ];
  ep2Shots.forEach((spec, i) => insertShot(chapter2, spec, i, baseTime + 2 * DAY + i * 300_000));

  /* ── 画布 ── */
  const canvasId = uid('cvs_');
  run(
    database,
    'INSERT INTO canvas (id, project_id, name, kind, viewport_json, settings_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    canvasId,
    projectId,
    '巷口试拍',
    'project',
    JSON.stringify({ x: 80, y: 60, zoom: 0.78 }),
    JSON.stringify({ grid: true, snap: true }),
    baseTime,
    baseTime + 2 * 3600_000,
  );

  const nodeText = uid('nod_');
  const nodeImage = uid('nod_');
  const nodeVideo = uid('nod_');
  const nodeNote = uid('nod_');
  const nodeUpscale = uid('nod_');
  const promptText =
    '雨夜，老城区巷口，霓虹在湿地面反光；@林见夏 撑透明伞回头，浅景深，35mm 胶片质感，冷调高对比。';

  run(
    database,
    `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
     VALUES (?, ?, 'text', 40, 80, 300, 172, 1, ?, ?, 'idle', NULL, 0, ?, ?)`,
    nodeText,
    canvasId,
    '雨夜 · 巷口 · 回眸',
    JSON.stringify({ prompt: promptText, text: promptText }),
    baseTime,
    baseTime,
  );

  const makeNodeImage = (opts: {
    id: string;
    x: number;
    y: number;
    w: number;
    title: string;
    prompt: string;
    kind: 'image' | 'video';
    seed: number;
    duration?: number;
    status: string;
    model: string;
  }) => {
    const styleId = style;
    run(
      database,
      `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, NULL, 0, ?, ?)`,
      opts.id,
      canvasId,
      opts.kind,
      opts.x,
      opts.y,
      opts.w,
      opts.title,
      JSON.stringify({
        prompt: opts.prompt,
        mode: 'generate',
        ratio: project.aspect_ratio,
        model_key: opts.model,
        duration_sec: opts.duration ?? 5,
        seed: opts.seed,
      }),
      opts.status,
      baseTime,
      baseTime,
    );
    const versionId = uid('nver_');
    const svg = renderScene({
      prompt: opts.prompt,
      ratio: project.aspect_ratio,
      seed: opts.seed,
      styleId,
      animated: opts.kind === 'video',
      durationSec: opts.duration ?? 5,
      label: `DEMO · ${opts.title}`,
    });
    const rel = writeFile(`renders/canvas/${opts.id}/${versionId}.svg`, svg);
    run(
      database,
      `INSERT INTO node_version (id, node_id, kind, file_path, thumb_path, params_json, asset_id, selected, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 1, ?)`,
      versionId,
      opts.id,
      opts.kind,
      rel,
      rel,
      JSON.stringify({ prompt: opts.prompt, seed: opts.seed, style_id: styleId, demo: true }),
      baseTime,
    );
    return versionId;
  };

  makeNodeImage({
    id: nodeImage,
    x: 400,
    y: 48,
    w: 264,
    title: '巷口回眸 01',
    prompt: '雨夜巷口，少女撑透明伞回眸，霓虹反光，浅景深，电影感',
    kind: 'image',
    seed: 88213,
    status: 'done',
    model: DEMO_MODEL.image,
  });
  makeNodeImage({
    id: nodeVideo,
    x: 744,
    y: 60,
    w: 288,
    title: '镜头 01 · 回眸',
    prompt: '雨夜巷口，少女撑透明伞回眸，镜头缓慢推近，霓虹反光',
    kind: 'video',
    seed: 45120,
    duration: 5,
    status: 'done',
    model: DEMO_MODEL.video,
  });
  makeNodeImage({
    id: nodeUpscale,
    x: 420,
    y: 470,
    w: 264,
    title: '回眸 01 · 超分',
    prompt: '雨夜巷口，少女撑透明伞回眸，霓虹反光，浅景深，2 倍超分细节',
    kind: 'image',
    seed: 88213,
    status: 'done',
    model: DEMO_MODEL.image,
  });

  run(
    database,
    `INSERT INTO node (id, canvas_id, type, x, y, w, h, z, title, data_json, status, group_id, locked, created_at, updated_at)
     VALUES (?, ?, 'note', 40, 330, 260, 150, 1, '备注', ?, 'idle', NULL, 0, ?, ?)`,
    nodeNote,
    canvasId,
    JSON.stringify({ text: '客户要「冷调、雨感强」，参考第 3 版的光比；伞面记得要透明。' }),
    baseTime,
    baseTime,
  );

  const addEdge = (src: string, dst: string, port: string) => {
    run(
      database,
      'INSERT INTO edge (id, canvas_id, src_id, src_port, dst_id, dst_port, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      uid('edg_'),
      canvasId,
      src,
      'out',
      dst,
      port,
      baseTime,
    );
  };
  addEdge(nodeText, nodeImage, 'prompt');
  addEdge(nodeImage, nodeVideo, 'first_frame');
  addEdge(nodeText, nodeVideo, 'prompt');
  addEdge(nodeImage, nodeUpscale, 'image');

  // 画布生成历史
  run(
    database,
    `INSERT INTO task (id, project_id, type, target_type, target_id, params_json, client_request_id, status, progress, stage,
      error_code, error_msg, attempt, max_attempt, created_at, started_at, finished_at)
     VALUES (?, ?, 'image_gen', 'node', ?, ?, NULL, 'done', 1, '完成', NULL, NULL, 1, 3, ?, ?, ?)`,
    uid('task_'),
    projectId,
    nodeImage,
    JSON.stringify({ prompt: '雨夜巷口，少女撑透明伞回眸', model_key: DEMO_MODEL.image, demo: true }),
    baseTime + 1000,
    baseTime + 2000,
    baseTime + 6000,
  );

  run(database, 'UPDATE project SET updated_at = ? WHERE id = ?', now(), projectId);
  updateProjectJson(projectId);
  console.log(`[seed] 示例项目已生成：${project.name}（${createdShotIds.length} 条分镜）`);
}

/** 空白项目只建第 1 集与一张空画布，保证每个入口都有内容 */
export function seedBlankContent(projectId: string): void {
  const database = db(projectId);
  const existing = all<{ n: number }>(database, 'SELECT COUNT(*) AS n FROM chapter')[0];
  if (Number(existing?.n ?? 0) > 0) return;
  const project = getProjectRow(projectId);
  if (!project) return;
  const t = now();
  run(
    database,
    `INSERT INTO chapter (id, project_id, no, title, content_text, order_index, status, created_at, updated_at)
     VALUES (?, ?, 1, '第 1 集', '', 0, 'draft', ?, ?)`,
    uid('chp_'),
    projectId,
    t,
    t,
  );
  run(
    database,
    `INSERT INTO canvas (id, project_id, name, kind, viewport_json, settings_json, created_at, updated_at)
     VALUES (?, ?, '主画布', 'project', ?, ?, ?, ?)`,
    uid('cvs_'),
    projectId,
    JSON.stringify({ x: 0, y: 0, zoom: 1 }),
    JSON.stringify({ grid: true, snap: true }),
    t,
    t,
  );
  updateProjectJson(projectId);
}

export function projectRootRelative(projectId: string, absPath: string): string {
  return toPosix(path.relative(projectDir(projectId), absPath));
}
