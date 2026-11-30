import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AtSign,
  Check,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  ImagePlus,
  Loader2,
  Lock,
  Play,
  Star,
  Trash2,
  Wand2,
  Zap,
} from 'lucide-react';
import type { Asset, GenMode, ShotWithVersions } from '../../../shared/types.ts';
import { ASPECT_RATIOS, CAMERA_MOVES, GEN_MODES, MODELS, SHOT_STATUS_META } from '../../../shared/constants.ts';
import { classNames, fileUrl, formatRelative, percent } from '../../lib/format.ts';
import { Badge, Progress } from '../../components/ui.tsx';
import { Player } from '../../components/Player.tsx';
import { durationRange, insertMention, mentionQuery, modeAvailability, modelOf, shotThumb } from './utils.ts';

export function BoardView({
  projectId,
  shot,
  assets,
  saving,
  onPatch,
  onGenerate,
  onSelectVersion,
  onToggleFavorite,
  onDeleteVersion,
  onCompare,
  onDuplicate,
  onDelete,
  onPickFrame,
  onSyncAsset,
  onGenerateImage,
  onVideoFromImage,
}: {
  projectId: string;
  shot: ShotWithVersions | null;
  assets: Asset[];
  saving: boolean;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onGenerate: (shot: ShotWithVersions) => void;
  onSelectVersion: (shotId: string, versionId: string) => void;
  onToggleFavorite: (shotId: string, versionId: string, favorite: boolean) => void;
  onDeleteVersion: (shotId: string, versionId: string) => void;
  onCompare: (shot: ShotWithVersions) => void;
  onDuplicate: (shot: ShotWithVersions) => void;
  onDelete: (shot: ShotWithVersions) => void;
  onPickFrame: (slot: 'first' | 'last') => void;
  onSyncAsset: (shot: ShotWithVersions) => void;
  onGenerateImage: (shot: ShotWithVersions) => void;
  onVideoFromImage: (shot: ShotWithVersions, versionId: string) => void;
}) {
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState('');
  const [dirty, setDirty] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!shot) return;
    setPrompt(shot.prompt);
    setNegative(shot.negative_prompt ?? '');
    setDirty(false);
    setPickerOpen(false);
  }, [shot?.id]);

  // 撤销 / 外部更新时把服务端最新值同步回本地编辑器
  useEffect(() => {
    if (!shot || dirty) return;
    setPrompt(shot.prompt);
    setNegative(shot.negative_prompt ?? '');
  }, [shot?.prompt, shot?.negative_prompt, dirty]);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [pickerOpen]);

  const filteredAssets = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return assets.slice(0, 30);
    return assets.filter((a) => a.name.toLowerCase().includes(q) || (a.prompt ?? '').toLowerCase().includes(q)).slice(0, 30);
  }, [assets, pickerQuery]);
  if (!shot) {
    return (
      <div className="sb-board">
        <div className="sb-board-empty">
          <Clapperboard size={26} />
          <b>选择一条分镜开始编辑</b>
          <span>左侧列表点一条，或者新建一条分镜</span>
        </div>
      </div>
    );
  }

  const status = SHOT_STATUS_META[shot.status] ?? SHOT_STATUS_META.draft;
  const selected = shot.versions.find((v) => v.id === shot.selected_version_id) ?? shot.versions[0] ?? null;
  const selectedIndex = Math.max(0, shot.versions.findIndex((v) => v.id === selected?.id));
  const selectedIsImage = Boolean(selected && !/\.(mp4|webm|mov|m4v)$/i.test(selected.video_path ?? ''));
  const active = shot.active_task;
  const model = modelOf(shot.model_key);
  const [minDur, maxDur] = durationRange(shot.model_key);
  const availability = modeAvailability(shot);
  const thumb = shotThumb(shot);
  const firstFrame = shot.first_frame;
  const lastFrame = shot.last_frame;


  const scheduleSave = (nextPrompt: string, refIds?: string[]) => {
    setPrompt(nextPrompt);
    setDirty(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      void onPatch(shot.id, { prompt: nextPrompt, ...(refIds ? { ref_ids: refIds } : {}) }).then(() => setDirty(false));
    }, 700);
  };

  const flush = async () => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    if (prompt !== shot.prompt || negative !== (shot.negative_prompt ?? '')) {
      await onPatch(shot.id, { prompt, negative_prompt: negative });
      setDirty(false);
    }
  };

  const insertAsset = (asset: Asset) => {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? prompt.length;
    const { text } = insertMention(prompt, cursor, asset.name);
    const refIds = [...new Set([...shot.refs.map((r) => r.id), asset.id])];
    setPickerOpen(false);
    setPickerQuery('');
    if (el) {
      setTimeout(() => {
        el.focus();
        el.setSelectionRange(cursor + asset.name.length + 2, cursor + asset.name.length + 2);
      }, 20);
    }
    scheduleSave(text, refIds);
  };

  const changePrompt = (text: string, cursor: number) => {
    scheduleSave(text);
    const q = mentionQuery(text, cursor);
    if (q !== null) {
      setPickerOpen(true);
      setPickerQuery(q);
    } else {
      setPickerOpen(false);
    }
  };

  return (
    <div className="sb-board">
      <div className="board-head">
        <span className="board-no mono">#{String(shot.no).padStart(2, '0')}</span>
        <input
          className="board-scene"
          defaultValue={shot.scene_name ?? ''}
          placeholder="场景名"
          onBlur={(e) => e.target.value !== (shot.scene_name ?? '') && void onPatch(shot.id, { scene_name: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <Badge tone={status.tone as never} dot>{status.name}</Badge>
        {active ? (
          <span className="board-task">
            <Loader2 size={11} className="spin" /> {active.stage ?? '处理中'} {Math.round(active.progress * 100)}%
          </span>
        ) : null}
        <div className="spacer" />
        <button className="icon-btn" title="生成分镜静帧（先出图）" onClick={() => onGenerateImage(shot)}>
          <ImagePlus size={14} />
        </button>
        {selectedIsImage ? (
          <button className="btn sm ghost" title="用当前静帧生成视频" onClick={() => onVideoFromImage(shot, selected!.id)}>
            <Clapperboard size={12} /> 图生视频
          </button>
        ) : null}
        {saving ? <span className="dim" style={{ fontSize: 11 }}>保存中…</span> : dirty ? <span className="dim" style={{ fontSize: 11 }}>未保存</span> : <span className="dim" style={{ fontSize: 11 }}><Check size={11} /> 已保存</span>}
        <div className="board-version-ctl">
          <button
            className="icon-btn"
            title="上一个版本"
            disabled={shot.versions.length < 2}
            onClick={() => {
              const next = (selectedIndex - 1 + shot.versions.length) % shot.versions.length;
              onSelectVersion(shot.id, shot.versions[next].id);
            }}
          >
            <ChevronLeft size={15} />
          </button>
          <span className="mono">{shot.versions.length ? `${selectedIndex + 1}/${shot.versions.length}` : '0/0'}</span>
          <button
            className="icon-btn"
            title="下一个版本"
            disabled={shot.versions.length < 2}
            onClick={() => onSelectVersion(shot.id, shot.versions[(selectedIndex + 1) % shot.versions.length].id)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <button className="icon-btn" title="版本对比" onClick={() => onCompare(shot)} disabled={shot.versions.length < 2}>
          <Copy size={14} />
        </button>
        <button className="icon-btn" title="复制分镜" onClick={() => onDuplicate(shot)}>
          <Copy size={14} />
        </button>
        <button className="icon-btn danger" title="删除分镜" onClick={() => onDelete(shot)}>
          <Trash2 size={14} />
        </button>
      </div>

      <div className="board-stage">
        {selected ? (
          <Player
            projectId={projectId}
            src={selected.video_path}
            poster={selected.poster_path}
            duration={selected.duration_sec ?? shot.duration_sec}
            isVideo={!selectedIsImage}
            controls
          />
        ) : thumb ? (
          <img className="board-still" src={fileUrl(projectId, thumb)} alt="" />
        ) : (
          <div className="board-placeholder">
            <div className="board-placeholder__bg" />
            <div className="board-placeholder__body">
              <Play size={22} />
              <b>还没有生成画面</b>
              <span>调好提示词与首帧后，按 ⌘↵ 生成第一条</span>
              <button className="btn primary sm" onClick={() => onGenerate(shot)} disabled={Boolean(active)}>
                <Zap size={13} /> 生成第一条
              </button>
            </div>
          </div>
        )}
        {active ? (
          <div className="board-progress">
            <Progress value={active.progress * 100} />
            <span>{active.stage ?? '处理中'} · {Math.round(active.progress * 100)}%</span>
          </div>
        ) : null}
      </div>

      <div className="board-modes">
        {availability.map((item) => {
          const meta = GEN_MODES.find((m) => m.key === item.key)!;
          return (
            <button
              key={item.key}
              className={classNames('board-mode', shot.gen_mode === item.key && 'active', !item.available && 'disabled')}
              disabled={!item.available}
              title={item.reason ?? meta.description}
              onClick={() => void onPatch(shot.id, { gen_mode: item.key })}
            >
              <b>{meta.name}</b>
              <span>{meta.description}</span>
            </button>
          );
        })}
      </div>

      <div className="board-prompt panel">
        <div className="prompt-head">
          <span><Wand2 size={13} /> 提示词</span>
          <span className="dim">输入 @ 引用资产，或点右侧插入</span>
          <div className="spacer" />
          <button className="btn sm ghost" onClick={() => { setPickerOpen(true); setPickerQuery(''); }} disabled={!assets.length}>
            <AtSign size={13} /> 引用资产
          </button>
        </div>
        <div className="prompt-editor" ref={pickerRef}>
          <textarea
            ref={textareaRef}
            className="prompt-textarea"
            value={prompt}
            rows={4}
            placeholder="描述镜头：景别、主体、动作、光线、运镜… 例如「中景，@林见夏 撑透明伞站在巷口，回眸，霓虹反光」"
            onChange={(e) => changePrompt(e.target.value, e.target.selectionStart)}
            onBlur={() => void flush()}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void flush().then(() => onGenerate(shot));
              }
              if (e.key === 'Escape') setPickerOpen(false);
            }}
          />
          {pickerOpen ? (
            <div className="mention-pop">
              <div className="mention-pop__head">
                <AtSign size={12} /> 选择资产
                <input
                  autoFocus
                  value={pickerQuery}
                  placeholder="搜索角色 / 场景 / 道具…"
                  onChange={(e) => setPickerQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Escape' && setPickerOpen(false)}
                />
              </div>
              <div className="mention-list">
                {filteredAssets.map((asset) => (
                  <button key={asset.id} className="mention-item" onMouseDown={(e) => { e.preventDefault(); insertAsset(asset); }}>
                    <img src={fileUrl(projectId, asset.thumb_path ?? asset.file_path)} alt="" />
                    <span className="ellipsis">{asset.name}</span>
                    <span className="dim">{asset.kind}</span>
                  </button>
                ))}
                {!filteredAssets.length ? <div className="dim" style={{ padding: 12, fontSize: 11.5 }}>没有匹配的资产</div> : null}
              </div>
            </div>
          ) : null}
        </div>
        <div className="prompt-refs">
          {shot.refs.length ? (
            shot.refs.map((ref) => (
              <span className="ref-chip" key={`${ref.id}-${ref.role}`} title={`${ref.kind} · ${ref.name}`}>
                <img src={fileUrl(projectId, ref.thumb_path ?? ref.file_path)} alt="" />
                @{ref.name}
              </span>
            ))
          ) : (
            <span className="dim" style={{ fontSize: 11 }}>还没有引用任何资产</span>
          )}
        </div>
        <details className="prompt-extra">
          <summary>负向提示词 / 运镜</summary>
          <div className="form-grid" style={{ marginTop: 10 }}>
            <label className="field span-2">
              <span className="field-label">负向提示词</span>
              <input
                className="input"
                value={negative}
                placeholder="例如：模糊、变形、多余手指"
                onChange={(e) => setNegative(e.target.value)}
                onBlur={() => void flush()}
              />
            </label>
          </div>
        </details>
      </div>

      <div className="board-frames">
        <FrameSlot projectId={projectId} label="首帧" asset={firstFrame} onPick={() => onPickFrame('first')} onClear={() => void onPatch(shot.id, { first_frame_asset_id: null })} />
        <FrameSlot projectId={projectId} label="尾帧" asset={lastFrame} onPick={() => onPickFrame('last')} onClear={() => void onPatch(shot.id, { last_frame_asset_id: null })} />
        <div className="frame-note dim">
          首帧/尾帧比例不一致时「首尾帧」模式会自动禁用；切换已在生成中的镜头请先取消任务。
        </div>
      </div>

      <div className="board-params">
        <label className="param">
          <span>模型</span>
          <select className="select" value={shot.model_key ?? 'demo-vid'} onChange={(e) => void onPatch(shot.id, { model_key: e.target.value })}>
            {['local', 'cloud'].map((channel) => (
              <optgroup key={channel} label={channel === 'local' ? '本地通道' : '云端通道'}>
                {MODELS.filter((m) => m.kind === 'video' && m.channel === channel).map((m) => (
                  <option key={m.key} value={m.key}>{m.name}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="param">
          <span>比例</span>
          <select className="select" value={shot.aspect_ratio} onChange={(e) => void onPatch(shot.id, { aspect_ratio: e.target.value })}>
            {ASPECT_RATIOS.map((r) => <option key={r.key} value={r.key}>{r.key}</option>)}
          </select>
        </label>
        <label className="param param-duration">
          <span>时长 <b className="mono">{shot.duration_sec}s</b></span>
          <input
            type="range"
            min={minDur}
            max={maxDur}
            value={shot.duration_sec}
            onChange={(e) => void onPatch(shot.id, { duration_sec: Number(e.target.value) })}
          />
        </label>
        <label className="param">
          <span>运镜</span>
          <select
            className="select"
            value={cameraMove(shot.camera_json)}
            onChange={(e) => void onPatch(shot.id, { camera_json: JSON.stringify({ move: e.target.value, speed: 0.5 }) })}
          >
            {CAMERA_MOVES.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
        </label>
        <div className="spacer" />
        <div className="param-cost dim">
          {model.price_per_sec ? `约 ¥${(model.price_per_sec * shot.duration_sec).toFixed(2)}` : `本地约 ${Math.round(shot.duration_sec * 0.9)}s GPU`}
          {' · '}预计 {Math.round(model.eta_sec + shot.duration_sec * 0.6)}s
        </div>
        <button className="btn primary" onClick={() => void flush().then(() => onGenerate(shot))} disabled={Boolean(active)}>
          {active ? <Loader2 size={14} className="spin" /> : <Zap size={14} />}
          {active ? '生成中' : '生成'}
        </button>
      </div>

      {shot.versions.length ? (
        <div className="board-versions">
          <div className="versions-head">
            <Star size={12} /> 版本胶片条
            <span className="dim">{shot.versions.length} 个版本 · 点击切换当前版本</span>
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => onCompare(shot)}>
              <Copy size={12} /> 并排对比
            </button>
          </div>
          <div className="versions-strip">
            {shot.versions.map((version, i) => (
              <div key={version.id} className={classNames('version-cell', version.id === selected?.id && 'active')}>
                <button className="version-thumb" onClick={() => onSelectVersion(shot.id, version.id)} title={`版本 ${shot.versions.length - i}`}>
                  <img src={fileUrl(projectId, version.thumb_path ?? version.poster_path ?? '')} alt="" />
                  {version.is_favorite ? <span className="version-fav"><Star size={10} fill="currentColor" /></span> : null}
                  <span className="version-time mono">{formatRelative(version.created_at)}</span>
                </button>
                <div className="version-meta">
                  <span className="mono">v{shot.versions.length - i}</span>
                  <span className="dim">{version.duration_sec}s</span>
                  <div className="spacer" />
                  <button className="icon-btn" title="收藏版本" onClick={() => onToggleFavorite(shot.id, version.id, !version.is_favorite)}>
                    <Star size={12} />
                  </button>
                  <button className="icon-btn" title="版本加入资产库" onClick={() => onSyncAsset(shot)}>
                    <ImagePlus size={12} />
                  </button>
                  <button className="icon-btn danger" title="删除版本" onClick={() => onDeleteVersion(shot.id, version.id)}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
          {selected ? (
            <div className="version-detail dim">
              <span className="mono">seed {selected.seed ?? '—'}</span>
              <span>{selected.model_key}</span>
              <span>{formatRelative(selected.created_at)}</span>
              <span className="spacer" />
              <span>参数快照已冻结 · {percent(shot.versions.filter((v) => v.is_favorite).length, shot.versions.length)}% 已标记收藏</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function FrameSlot({
  projectId,
  label,
  asset,
  onPick,
  onClear,
}: {
  projectId: string;
  label: string;
  asset: Asset | null;
  onPick: () => void;
  onClear: () => void;
}) {
  return (
    <div className={classNames('frame-slot', asset && 'filled')}>
      <div className="frame-slot__label">{label}</div>
      {asset ? (
        <>
          <img src={fileUrl(projectId, asset.thumb_path ?? asset.file_path)} alt="" />
          <button className="frame-clear" title="移除" onClick={onClear}><Trash2 size={11} /></button>
          <span className="frame-name ellipsis">{asset.name}</span>
        </>
      ) : (
        <button className="frame-add" onClick={onPick}>
          <ImagePlus size={16} />
          <span>从资产库选择</span>
        </button>
      )}
    </div>
  );
}

function cameraMove(cameraJson: string | null): string {
  if (!cameraJson) return 'static';
  try {
    return (JSON.parse(cameraJson) as { move?: string }).move ?? 'static';
  } catch {
    return 'static';
  }
}
