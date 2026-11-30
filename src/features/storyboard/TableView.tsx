import { useEffect, useRef, useState } from 'react';
import { Check, Clapperboard, Copy, GitCompare, Loader2, MoreHorizontal, Trash2, Zap } from 'lucide-react';
import type { ShotWithVersions } from '../../../shared/types.ts';
import { GEN_MODES, SHOT_STATUS_META } from '../../../shared/constants.ts';
import { classNames, formatRelative } from '../../lib/format.ts';
import { Badge } from '../../components/ui.tsx';

export function TableView({
  shots,
  currentId,
  selectedIds,
  onSelect,
  onToggleSelect,
  onToggleAll,
  onPatch,
  onGenerate,
  onDuplicate,
  onDelete,
  onCompare,
  onOpenBoard,
}: {
  shots: ShotWithVersions[];
  currentId: string | null;
  selectedIds: Set<string>;
  onSelect: (id: string) => void;
  onToggleSelect: (id: string) => void;
  onToggleAll: () => void;
  onPatch: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onGenerate: (shot: ShotWithVersions) => void;
  onDuplicate: (shot: ShotWithVersions) => void;
  onDelete: (shot: ShotWithVersions) => void;
  onCompare: (shot: ShotWithVersions) => void;
  onOpenBoard: (shot: ShotWithVersions) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [hoverId, setHoverId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editingId) {
      const shot = shots.find((s) => s.id === editingId);
      setDraft(shot?.prompt ?? '');
      setTimeout(() => textareaRef.current?.focus(), 30);
    }
  }, [editingId]);

  const commit = async (shotId: string) => {
    const shot = shots.find((s) => s.id === shotId);
    if (shot && draft !== shot.prompt) await onPatch(shotId, { prompt: draft });
    setEditingId(null);
  };

  const allSelected = shots.length > 0 && shots.every((s) => selectedIds.has(s.id));

  return (
    <div className="sb-table">
      <div className="sb-tr sb-thead">
        <span className="sb-td check">
          <input type="checkbox" checked={allSelected} onChange={onToggleAll} aria-label="全选" />
        </span>
        <span className="sb-td no">#</span>
        <span className="sb-td scene">场景 / 台词</span>
        <span className="sb-td prompt">提示词</span>
        <span className="sb-td sec">时长</span>
        <span className="sb-td mode">模式</span>
        <span className="sb-td status">状态</span>
        <span className="sb-td ver">版本</span>
        <span className="sb-td ops">操作</span>
      </div>
      <div className="sb-tbody">
        {shots.map((shot) => {
          const status = SHOT_STATUS_META[shot.status] ?? SHOT_STATUS_META.draft;
          const active = shot.active_task && (shot.active_task.status === 'running' || shot.active_task.status === 'queued');
          const isEditing = editingId === shot.id;
          return (
            <div
              key={shot.id}
              className={classNames('sb-tr', currentId === shot.id && 'current', selectedIds.has(shot.id) && 'selected')}
              onMouseEnter={() => setHoverId(shot.id)}
              onMouseLeave={() => setHoverId(null)}
              onClick={() => onSelect(shot.id)}
            >
              <span className="sb-td check" onClick={(e) => e.stopPropagation()}>
                <input type="checkbox" checked={selectedIds.has(shot.id)} onChange={() => onToggleSelect(shot.id)} aria-label={`选择分镜 ${shot.no}`} />
              </span>
              <span className="sb-td no mono">
                {String(shot.no).padStart(2, '0')}
              </span>
              <span className="sb-td scene">
                <input
                  className="cell-input scene-name"
                  defaultValue={shot.scene_name ?? ''}
                  placeholder="场景名"
                  onBlur={(e) => {
                    if (e.target.value !== (shot.scene_name ?? '')) void onPatch(shot.id, { scene_name: e.target.value });
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  onClick={(e) => e.stopPropagation()}
                />
                <input
                  className="cell-input dialogue"
                  defaultValue={shot.dialogue ?? ''}
                  placeholder="台词 / 旁白"
                  onBlur={(e) => {
                    if (e.target.value !== (shot.dialogue ?? '')) void onPatch(shot.id, { dialogue: e.target.value });
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                  onClick={(e) => e.stopPropagation()}
                />
              </span>
              <span
                className="sb-td prompt"
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingId(shot.id);
                }}
              >
                {isEditing ? (
                  <textarea
                    ref={textareaRef}
                    className="cell-textarea"
                    rows={3}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => void commit(shot.id)}
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setEditingId(null);
                      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void commit(shot.id).then(() => onGenerate(shot));
                      }
                    }}
                  />
                ) : (
                  <span className={classNames('prompt-text', !shot.prompt && 'empty')} title={shot.prompt}>
                    {shot.prompt || '双击输入提示词，用 @ 引用资产'}
                  </span>
                )}
                {shot.refs.length && !isEditing ? (
                  <span className="ref-chips">
                    {shot.refs.slice(0, 3).map((ref) => (
                      <span key={`${ref.id}-${ref.role}`} className="ref-chip">@{ref.name}</span>
                    ))}
                  </span>
                ) : null}
              </span>
              <span className="sb-td sec">
                <input
                  className="cell-input sec-input"
                  type="number"
                  min={1}
                  max={30}
                  defaultValue={shot.duration_sec}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    const value = Number(e.target.value);
                    if (value && value !== shot.duration_sec) void onPatch(shot.id, { duration_sec: value });
                  }}
                  onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                />
                <span className="dim" style={{ fontSize: 10 }}>秒</span>
              </span>
              <span className="sb-td mode">
                <button
                  className="mode-chip"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenBoard(shot);
                  }}
                  title={GEN_MODES.find((m) => m.key === shot.gen_mode)?.name}
                >
                  {GEN_MODES.find((m) => m.key === shot.gen_mode)?.short ?? '文生'}
                </button>
              </span>
              <span className="sb-td status">
                <Badge tone={status.tone as never} dot>
                  {active ? (shot.status === 'queued' ? '排队中' : '生成中') : status.name}
                </Badge>
              </span>
              <span className="sb-td ver">
                {shot.versions.length ? (
                  <button className="ver-btn" onClick={(e) => { e.stopPropagation(); onCompare(shot); }} title="版本对比">
                    <GitCompare size={12} />
                    {Math.max(1, shot.versions.findIndex((v) => v.id === shot.selected_version_id) + 1)}/{shot.versions.length}
                  </button>
                ) : (
                  <span className="dim" style={{ fontSize: 11 }}>—</span>
                )}
              </span>
              <span className="sb-td ops" onClick={(e) => e.stopPropagation()}>
                <button className="icon-btn" title="生成（⌘↵）" onClick={() => onGenerate(shot)} disabled={Boolean(active)}>
                  {active ? <Loader2 size={14} className="spin" /> : <Zap size={14} />}
                </button>
                <button className="icon-btn" title="复制分镜" onClick={() => onDuplicate(shot)}>
                  <Copy size={14} />
                </button>
                <button className="icon-btn" title="在卡片视图打开" onClick={() => onOpenBoard(shot)}>
                  <Clapperboard size={14} />
                </button>
                <button className="icon-btn danger" title="删除分镜" onClick={() => onDelete(shot)}>
                  <Trash2 size={14} />
                </button>
              </span>
            </div>
          );
        })}
        {shots.length === 0 ? <div className="sb-empty">没有符合筛选条件的分镜</div> : null}
      </div>
      <div className="sb-table-foot dim">
        <Check size={12} /> 双击提示词进入编辑 · Enter 保存 · Esc 取消 · ⌘↵ 直接生成
        {hoverId ? <span className="spacer" /> : null}
        {hoverId ? <span>更新于 {formatRelative(shots.find((s) => s.id === hoverId)?.updated_at)}</span> : null}
      </div>
    </div>
  );
}
