import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Pause, Play, Repeat, Star } from 'lucide-react';
import type { ShotVersion, ShotWithVersions } from '../../../shared/types.ts';
import { classNames, fileUrl, formatClock, formatRelative } from '../../lib/format.ts';
import { Modal } from '../../components/ui.tsx';

function isRealVideo(path: string | null | undefined): boolean {
  return Boolean(path && /\.(mp4|webm|mov|m4v)$/i.test(path));
}

export function VersionCompare({
  open,
  projectId,
  shot,
  onClose,
  onSelect,
  onToggleFavorite,
}: {
  open: boolean;
  projectId: string;
  shot: ShotWithVersions | null;
  onClose: () => void;
  onSelect: (shotId: string, versionId: string) => void;
  onToggleFavorite: (shotId: string, versionId: string, favorite: boolean) => void;
}) {
  const [leftId, setLeftId] = useState<string | null>(null);
  const [rightId, setRightId] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(5);
  const [loop, setLoop] = useState(true);
  const [sync, setSync] = useState(true);
  const [leftDuration, setLeftDuration] = useState<number | null>(null);
  const [rightDuration, setRightDuration] = useState<number | null>(null);
  const leftRef = useRef<HTMLVideoElement | null>(null);
  const rightRef = useRef<HTMLVideoElement | null>(null);
  const timeRef = useRef(0);

  useEffect(() => {
    if (!open || !shot) return;
    setLeftId(shot.versions[0]?.id ?? null);
    setRightId(shot.versions[1]?.id ?? shot.versions[0]?.id ?? null);
    setLeftDuration(null);
    setRightDuration(null);
    setPlaying(false);
    setTime(0);
  }, [open, shot?.id]);

  useEffect(() => {
    setLeftDuration(null);
    setRightDuration(null);
    setPlaying(false);
    setTime(0);
  }, [leftId, rightId]);

  const left: ShotVersion | undefined = shot?.versions.find((v) => v.id === leftId) ?? shot?.versions[0];
  const right: ShotVersion | undefined = shot?.versions.find((v) => v.id === rightId) ?? shot?.versions[1] ?? shot?.versions[0];
  const leftVideo = isRealVideo(left?.video_path);
  const rightVideo = isRealVideo(right?.video_path);

  useEffect(() => {
    const durations = [leftDuration, rightDuration].filter((d): d is number => Boolean(d && Number.isFinite(d) && d > 0.2));
    const next = durations.length ? Math.min(...durations) : shot?.duration_sec ?? 5;
    setDuration(Math.max(0.5, next));
    setTime((prev) => Math.min(prev, Math.max(0.5, next)));
  }, [leftDuration, rightDuration, shot?.duration_sec, left?.id, right?.id]);

  const seek = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(duration, next));
      timeRef.current = clamped;
      setTime(clamped);
      for (const video of [leftRef.current, rightRef.current]) {
        if (video && Number.isFinite(video.duration)) video.currentTime = Math.min(clamped, video.duration - 0.02);
      }
    },
    [duration],
  );

  useEffect(() => {
    timeRef.current = time;
  }, [time]);

  useEffect(() => {
    const videos = [leftRef.current, rightRef.current].filter((v): v is HTMLVideoElement => Boolean(v));
    if (playing) {
      if (timeRef.current >= duration - 0.05) seek(0);
      for (const video of videos) void video.play().catch(() => undefined);
    } else {
      for (const video of videos) video.pause();
    }
  }, [playing, leftId, rightId, duration, seek]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const delta = (now - last) / 1000;
      last = now;
      const leftVideoEl = leftRef.current;
      const rightVideoEl = rightRef.current;
      const master = leftVideoEl && leftVideoEl.readyState >= 2 ? leftVideoEl : rightVideoEl && rightVideoEl.readyState >= 2 ? rightVideoEl : null;
      let next: number;
      if (master) {
        next = master.currentTime;
        for (const other of [leftVideoEl, rightVideoEl]) {
          if (sync && other && other !== master && Number.isFinite(other.duration) && Math.abs(other.currentTime - next) > 0.12) {
            other.currentTime = Math.min(next, Math.max(0, other.duration - 0.05));
          }
        }
      } else {
        next = timeRef.current + delta;
      }
      if (next >= duration - 0.02) {
        if (loop) {
          next = 0;
          for (const video of [leftVideoEl, rightVideoEl]) if (video) video.currentTime = 0;
        } else {
          setPlaying(false);
          next = duration;
        }
      }
      timeRef.current = next;
      setTime(next);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, duration, loop, sync]);

  const step = useCallback(
    (delta: number) => {
      setPlaying(false);
      seek(timeRef.current + delta);
    },
    [seek],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === '[') {
        e.preventDefault();
        step(-1 / 24);
      } else if (e.key === ']') {
        e.preventDefault();
        step(1 / 24);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, step]);

  if (!shot) return null;
  const versionLabel = (version: ShotVersion) => `v${shot.versions.length - shot.versions.findIndex((v) => v.id === version.id)}`;

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={1120}
      title={`版本对比 · #${String(shot.no).padStart(2, '0')} ${shot.scene_name ?? ''}`}
      description="同一镜头多版并排、同步走时间轴；空格播放，[ / ] 逐帧。"
    >
      <div className="compare-grid synced">
        {[left, right].map((version, index) => {
          if (!version) {
            return (
              <div key={index} className="compare-cell empty">
                只有一个版本，再生成一条即可对比
              </div>
            );
          }
          const active = version.id === shot.selected_version_id;
          const isVideo = index === 0 ? leftVideo : rightVideo;
          const poster = fileUrl(projectId, version.poster_path ?? version.thumb_path ?? '');
          const videoSrc = fileUrl(projectId, version.video_path ?? '');
          return (
            <div key={version.id} className={classNames('compare-cell', active && 'active')}>
              <div className="compare-stage">
                {isVideo ? (
                  <video
                    ref={index === 0 ? leftRef : rightRef}
                    src={videoSrc}
                    poster={poster}
                    muted
                    playsInline
                    preload="metadata"
                    className="compare-video"
                    onLoadedMetadata={(e) => {
                      const d = e.currentTarget.duration;
                      if (Number.isFinite(d)) (index === 0 ? setLeftDuration : setRightDuration)(d);
                    }}
                  />
                ) : (
                  <img src={poster} alt={`版本 ${versionLabel(version)}`} className="compare-video" />
                )}
                <span className="compare-type">{isVideo ? 'mp4 · 同步播放' : '静态预览 · 演示'}</span>
                {active ? <span className="compare-current">当前使用</span> : null}
              </div>
              <div className="compare-meta">
                <div className="row" style={{ gap: 8 }}>
                  <b className="mono">{versionLabel(version)}</b>
                  <span className="dim">{formatRelative(version.created_at)}</span>
                  <div className="spacer" />
                  <button className="icon-btn" title="收藏" onClick={() => onToggleFavorite(shot.id, version.id, !version.is_favorite)}>
                    <Star size={13} fill={version.is_favorite ? 'currentColor' : 'none'} />
                  </button>
                </div>
                <div className="compare-params dim mono">
                  <span>seed {version.seed ?? '—'}</span>
                  <span>{version.duration_sec}s</span>
                  <span>{version.model_key}</span>
                  <span>{version.cost_amount ? `¥${version.cost_amount}` : '本地'}</span>
                </div>
                <div className="compare-foot">
                  <select className="select" value={version.id} onChange={(e) => (index === 0 ? setLeftId(e.target.value) : setRightId(e.target.value))}>
                    {shot.versions.map((v, i) => (
                      <option key={v.id} value={v.id}>
                        v{shot.versions.length - i} · {formatRelative(v.created_at)}
                      </option>
                    ))}
                  </select>
                  <button className="btn sm" disabled={active} onClick={() => onSelect(shot.id, version.id)}>
                    <Check size={12} /> 设为当前
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="compare-transport">
        <button className="transport-btn primary" onClick={() => setPlaying((p) => !p)} title={playing ? '暂停（空格）' : '同步播放（空格）'}>
          {playing ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button className="transport-btn" onClick={() => step(-1 / 24)} title="上一帧（[）">
          <ChevronLeft size={15} />
        </button>
        <button className="transport-btn" onClick={() => step(1 / 24)} title="下一帧（]）">
          <ChevronRight size={15} />
        </button>
        <span className="transport-time mono">
          {formatClock(time)}.{(Math.floor((time % 1) * 24) + '').padStart(2, '0')} / {formatClock(duration)}
        </span>
        <input
          className="transport-range"
          type="range"
          min={0}
          max={duration}
          step={1 / 24}
          value={Math.min(time, duration)}
          onChange={(e) => {
            setPlaying(false);
            seek(Number(e.target.value));
          }}
        />
        <label className={classNames('transport-toggle', sync && 'on')}>
          <input type="checkbox" checked={sync} onChange={(e) => setSync(e.target.checked)} />
          <Repeat size={12} /> 同步
        </label>
        <label className={classNames('transport-toggle', loop && 'on')}>
          <input type="checkbox" checked={loop} onChange={(e) => setLoop(e.target.checked)} />
          循环
        </label>
        <span className="transport-hint dim">空格 播放 · [ ] 逐帧</span>
      </div>

      {(!leftVideo || !rightVideo) && shot.versions.length > 1 ? (
        <div className="compare-note dim">
          演示版本为程序化静帧，时间轴仍同步但画面不会动；真实模型输出 mp4 后即可逐帧对比。
        </div>
      ) : null}
    </Modal>
  );
}
