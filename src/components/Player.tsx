import { useEffect, useRef, useState } from 'react';
import { Maximize2, Pause, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import { classNames, fileUrl, formatClock } from '../lib/format.ts';

export function Player({
  projectId,
  src,
  poster,
  duration,
  isVideo = true,
  className,
  controls = true,
  autoPlay = false,
  fit = 'cover',
}: {
  projectId: string;
  src: string | null;
  poster?: string | null;
  duration: number;
  isVideo?: boolean;
  className?: string;
  controls?: boolean;
  autoPlay?: boolean;
  fit?: 'cover' | 'contain';
}) {
  const realVideo = Boolean(src && /\.(mp4|webm|mov|m4v)$/i.test(src));
  const url = src ? fileUrl(projectId, src) : null;
  const posterUrl = poster ? fileUrl(projectId, poster) : url;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(autoPlay && !realVideo);
  const [elapsed, setElapsed] = useState(0);
  const [muted, setMuted] = useState(true);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef(0);

  useEffect(() => {
    if (!isVideo || realVideo || !playing) return;
    startRef.current = performance.now() - elapsed * 1000;
    const tick = () => {
      const e = (performance.now() - startRef.current) / 1000;
      if (e >= duration) {
        setElapsed(0);
        startRef.current = performance.now();
      } else {
        setElapsed(e);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, duration, realVideo, isVideo]);

  useEffect(() => {
    if (!playing) setElapsed(0);
  }, [playing]);

  const fullscreen = () => {
    const el = wrapRef.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.();
  };

  if (!url) {
    return (
      <div className={classNames('player player--empty', className)}>
        <span>暂无画面</span>
      </div>
    );
  }

  if (realVideo) {
    return (
      <div className={classNames('player', className)} style={{ background: '#050509' }}>
        <video
          src={url}
          poster={posterUrl ?? undefined}
          controls
          muted={muted}
          loop
          autoPlay={autoPlay}
          playsInline
          preload="metadata"
          className="player-video"
        />
      </div>
    );
  }

  return (
    <div ref={wrapRef} className={classNames('player', playing && 'is-playing', className)}>
      <img
        src={url}
        alt="分镜预览"
        className="player-fill"
        style={{ objectFit: fit, animationDuration: `${Math.max(4, duration)}s` }}
        draggable={false}
      />
      {isVideo && !controls ? (
        <button
          className="player-play-mini"
          onClick={() => setPlaying((v) => !v)}
          title={playing ? '暂停预览' : '播放预览'}
        >
          {playing ? <Pause size={14} /> : <Play size={14} />}
        </button>
      ) : null}
      {controls ? (
        <div className="player-controls">
          <button className="player-btn" onClick={() => setPlaying((v) => !v)} title={playing ? '暂停' : '播放'}>
            {playing ? <Pause size={15} /> : <Play size={15} />}
          </button>
          <button
            className="player-btn"
            onClick={() => {
              setElapsed(0);
              startRef.current = performance.now();
              setPlaying(true);
            }}
            title="重播"
          >
            <RotateCcw size={14} />
          </button>
          <span className="player-time mono">
            {formatClock(elapsed)} / {formatClock(duration)}
          </span>
          <div className="player-track" onClick={(e) => {
            const rect = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
            const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
            setElapsed(ratio * duration);
            startRef.current = performance.now() - ratio * duration * 1000;
          }}>
            <i style={{ width: `${(elapsed / duration) * 100}%` }} />
          </div>
          <button className="player-btn" onClick={() => setMuted((v) => !v)} title={muted ? '静音' : '取消静音'}>
            {muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>
          <button className="player-btn" onClick={fullscreen} title="全屏">
            <Maximize2 size={14} />
          </button>
        </div>
      ) : null}
      {isVideo && !playing && controls ? (
        <button className="player-center-play" onClick={() => setPlaying(true)} aria-label="播放">
          <Play size={22} />
        </button>
      ) : null}
      {isVideo && !realVideo ? <span className="player-demo-tag">演示预览</span> : null}
    </div>
  );
}
