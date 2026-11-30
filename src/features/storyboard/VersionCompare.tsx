import { useEffect, useState } from 'react';
import { Check, Star } from 'lucide-react';
import type { ShotWithVersions } from '../../../shared/types.ts';
import { classNames, fileUrl, formatRelative } from '../../lib/format.ts';
import { Modal } from '../../components/ui.tsx';
import { Player } from '../../components/Player.tsx';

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

  useEffect(() => {
    if (!open || !shot) return;
    setLeftId(shot.versions[0]?.id ?? null);
    setRightId(shot.versions[1]?.id ?? shot.versions[0]?.id ?? null);
  }, [open, shot?.id]);

  if (!shot) return null;
  const left = shot.versions.find((v) => v.id === leftId) ?? shot.versions[0];
  const right = shot.versions.find((v) => v.id === rightId) ?? shot.versions[1] ?? shot.versions[0];

  return (
    <Modal open={open} onClose={onClose} width={1080} title={`版本对比 · #${String(shot.no).padStart(2, '0')} ${shot.scene_name ?? ''}`} description="同一镜头多版并排，比完再定稿。点击「设为当前」切换分镜使用的版本。">
      <div className="compare-grid">
        {[left, right].map((version, index) => {
          if (!version) return <div key={index} className="compare-cell empty">还没有版本</div>;
          const active = version.id === shot.selected_version_id;
          return (
            <div key={version.id} className={classNames('compare-cell', active && 'active')}>
              <div className="compare-stage">
                <Player projectId={projectId} src={version.video_path} poster={version.poster_path} duration={version.duration_sec ?? shot.duration_sec} isVideo controls />
              </div>
              <div className="compare-meta">
                <div className="row" style={{ gap: 8 }}>
                  <b className="mono">v{shot.versions.length - shot.versions.findIndex((v) => v.id === version.id)}</b>
                  <span className="dim">{formatRelative(version.created_at)}</span>
                  {active ? <span className="badge ok">当前使用</span> : null}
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
                <img className="compare-poster" src={fileUrl(projectId, version.poster_path ?? version.thumb_path ?? '')} alt="" />
                <div className="compare-foot">
                  <select className="select" value={version.id} onChange={(e) => (index === 0 ? setLeftId(e.target.value) : setRightId(e.target.value))}>
                    {shot.versions.map((v, i) => (
                      <option key={v.id} value={v.id}>v{shot.versions.length - i} · {formatRelative(v.created_at)}</option>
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
    </Modal>
  );
}
