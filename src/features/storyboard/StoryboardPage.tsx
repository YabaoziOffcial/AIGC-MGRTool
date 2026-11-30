import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  Download,
  FolderOpen,
  Image as ImageIcon,
  ListFilter,
  ListOrdered,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Undo2,
  Redo2,
  Video,
  Zap,
} from 'lucide-react';
import type { Asset, ChapterListItem, ProjectSummary, ShotWithVersions, TaskView } from '../../../shared/types.ts';
import { SHOT_STATUS_META, TASK_STATUS_META, TASK_TYPE_META } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { classNames, fileUrl, formatRelative, percent, randomRequestId } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { useHistory } from '../../lib/history.ts';
import { Badge, Empty, Modal, Progress, SearchInput, Segmented, useConfirm } from '../../components/ui.tsx';
import { BoardView } from './BoardView.tsx';
import { GenerateDialog } from './GenerateDialog.tsx';
import { TableView } from './TableView.tsx';
import { VersionCompare } from './VersionCompare.tsx';
import { matchesFilter, needsGeneration, shotThumb, STATUS_FILTERS, type StatusFilter } from './utils.ts';
import './storyboard.css';

type ViewKind = 'table' | 'board';

export function StoryboardPage({
  project,
  chapters,
  refreshChapters,
  activeChapterId,
  onActiveChapter,
  query,
}: {
  project: ProjectSummary;
  chapters: ChapterListItem[];
  refreshChapters: () => void;
  refreshProject: () => void;
  activeChapterId: string | null;
  onActiveChapter: (id: string) => void;
  query: URLSearchParams;
}) {
  const toast = useApp((s) => s.toast);
  const shotVersion = useApp((s) => s.versions.shot);
  const assetVersion = useApp((s) => s.versions.asset);
  const tasks = useApp((s) => s.tasks);
  const setTaskDrawer = useApp((s) => s.setTaskDrawer);
  const { confirm, node: confirmNode } = useConfirm();

  const chapter = chapters.find((c) => c.id === activeChapterId) ?? chapters[0] ?? null;
  const [view, setView] = useState<ViewKind>(() => {
    const requested = query.get('view');
    if (requested === 'board' || requested === 'table') return requested;
    return localStorage.getItem('xg.sb.view') === 'board' ? 'board' : 'table';
  });
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [search, setSearch] = useState('');
  const [shots, setShots] = useState<ShotWithVersions[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [assets, setAssets] = useState<Asset[]>([]);
  const [railOpen, setRailOpen] = useState(() => window.innerWidth >= 1560 && query.get('view') === 'board');
  const [genDialog, setGenDialog] = useState<{ open: boolean; mode: 'single' | 'batch'; ids: string[] }>({ open: false, mode: 'single', ids: [] });
  const [compareShotId, setCompareShotId] = useState<string | null>(null);
  const [framePicker, setFramePicker] = useState<'first' | 'last' | null>(null);
  const [busy, setBusy] = useState(false);
  const history = useHistory(50);

  useEffect(() => {
    history.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapter?.id]);

  const doUndo = async () => {
    try {
      const label = await history.undo();
      if (label) toast(`已撤销：${label}`, 'ok');
      await load();
      refreshChapters();
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const doRedo = async () => {
    try {
      const label = await history.redo();
      if (label) toast(`已重做：${label}`, 'ok');
      await load();
      refreshChapters();
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };
  const draggingId = useRef<string | null>(null);
  const pendingDeepLink = useRef<string | null>(query.get('shot'));

  const load = useCallback(async () => {
    if (!chapter) {
      setShots([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const list = await api.shots.list(chapter.id);
      setShots(list);
    } catch (err) {
      toast((err as Error).message, 'err');
      setShots([]);
    } finally {
      setLoading(false);
    }
  }, [chapter?.id, toast]);

  useEffect(() => {
    void load();
  }, [load, shotVersion]);

  useEffect(() => {
    setSelectedIds(new Set());
    setCurrentId(pendingDeepLink.current);
    pendingDeepLink.current = null;
  }, [chapter?.id]);

  useEffect(() => {
    if (!shots?.length) return;
    if (!currentId || !shots.some((s) => s.id === currentId)) setCurrentId(shots[0].id);
  }, [shots, currentId]);

  useEffect(() => {
    void api.assets
      .list(project.id)
      .then((list) => setAssets(list.filter((a) => a.kind === 'image' || a.kind === 'frame' || a.kind === 'video')))
      .catch(() => undefined);
  }, [project.id, assetVersion]);

  /* 用最新任务覆盖分镜上的进度（服务端 shot 快照可能滞后） */
  const liveTasks = useMemo(() => {
    const map = new Map<string, TaskView>();
    for (const task of tasks) {
      if (task.target_type === 'shot') map.set(task.target_id, task);
    }
    return map;
  }, [tasks]);

  const mergedShots = useMemo(() => {
    if (!shots) return null;
    return shots.map((shot) => {
      const live = liveTasks.get(shot.id);
      return live && (live.status === 'running' || live.status === 'queued') ? { ...shot, active_task: live } : { ...shot, active_task: null };
    });
  }, [shots, liveTasks]);

  const filteredShots = useMemo(() => {
    if (!mergedShots) return [];
    const q = search.trim().toLowerCase();
    return mergedShots.filter((shot) => {
      if (!matchesFilter(shot, filter)) return false;
      if (!q) return true;
      return `${shot.no} ${shot.scene_name ?? ''} ${shot.dialogue ?? ''} ${shot.prompt}`.toLowerCase().includes(q);
    });
  }, [mergedShots, filter, search]);

  const currentShot = useMemo(() => mergedShots?.find((s) => s.id === currentId) ?? null, [mergedShots, currentId]);
  const compareShot = useMemo(() => mergedShots?.find((s) => s.id === compareShotId) ?? null, [mergedShots, compareShotId]);

  const chapterTasks = useMemo(() => {
    if (!chapter) return [];
    const sorted = tasks
      .filter((t) => t.target_type === 'shot' && (t.target_chapter_id === chapter.id || liveTasks.has(t.target_id)))
      .sort((a, b) => {
        const order: Record<string, number> = { running: 0, queued: 1, failed: 2, interrupted: 3, done: 4, canceled: 5 };
        return (order[a.status] ?? 9) - (order[b.status] ?? 9) || b.created_at - a.created_at;
      });
    const seen = new Set<string>();
    return sorted.filter((task) => {
      if (seen.has(task.target_id)) return false;
      seen.add(task.target_id);
      return true;
    }).slice(0, 10);
  }, [tasks, chapter?.id, liveTasks]);

  const applyShotPatch = async (id: string, patch: Record<string, unknown>) => {
    const updated = await api.shots.update(id, patch);
    setShots((prev) => prev?.map((s) => (s.id === id ? { ...updated } : s)) ?? null);
    return updated;
  };

  const patchShot = async (id: string, patch: Record<string, unknown>) => {
    const current = shots?.find((s) => s.id === id);
    const keys = Object.keys(patch).filter((key) => key !== 'ref_ids');
    try {
      await applyShotPatch(id, patch);
      if (current && keys.length) {
        const before: Record<string, unknown> = {};
        for (const key of keys) before[key] = (current as unknown as Record<string, unknown>)[key] ?? null;
        history.push({
          label: '编辑分镜',
          undo: () => applyShotPatch(id, before),
          redo: () => applyShotPatch(id, patch),
        });
      }
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const changeView = (next: ViewKind) => {
    setView(next);
    localStorage.setItem('xg.sb.view', next);
  };

  const selectShot = (id: string) => {
    setCurrentId(id);
    if (view === 'table') {
      const url = new URL(window.location.href);
      const params = new URLSearchParams(url.hash.split('?')[1] ?? '');
      params.set('chapter', chapter?.id ?? '');
      params.set('shot', id);
      window.history.replaceState(null, '', `#${projectPath(project.id, 'storyboard')}?${params.toString()}`);
    }
  };

  const toggleSelect = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleAll = () =>
    setSelectedIds((prev) => {
      if (filteredShots.every((s) => prev.has(s.id))) return new Set();
      return new Set(filteredShots.map((s) => s.id));
    });

  const openGenerate = (ids: string[], mode: 'single' | 'batch') => {
    const valid = ids.filter((id) => mergedShots?.some((s) => s.id === id));
    if (!valid.length) {
      toast('没有可生成的分镜', 'warn');
      return;
    }
    setGenDialog({ open: true, mode, ids: valid });
  };

  const duplicateShot = async (shot: ShotWithVersions) => {
    try {
      const created = await api.shots.duplicate(shot.id);
      await load();
      refreshChapters();
      setCurrentId(created.id);
      history.push({
        label: '复制分镜',
        undo: () => api.shots.remove(created.id),
        redo: async () => {
          const again = await api.shots.duplicate(shot.id);
          setCurrentId(again.id);
        },
      });
      toast('已复制分镜', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const removeShot = async (shot: ShotWithVersions) => {
    const ok = await confirm({
      title: `删除分镜 #${String(shot.no).padStart(2, '0')}？`,
      message: `该分镜的 ${shot.versions.length} 个版本会从列表移除，但文件保留；删除后可按 ⌘Z 恢复。`,
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    const snapshot = shots?.find((s) => s.id === shot.id) ?? shot;
    try {
      await api.shots.remove(shot.id);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(shot.id);
        return next;
      });
      await load();
      refreshChapters();
      if (chapter) {
        history.push({
          label: `删除分镜 #${String(shot.no).padStart(2, '0')}`,
          undo: async () => {
            await api.shots.restoreShot(chapter.id, {
              shot: snapshot,
              versions: snapshot.versions ?? [],
              refs: (snapshot.refs ?? []).map((ref) => ({ asset_id: ref.id, role: ref.role })),
            });
            setCurrentId(snapshot.id);
          },
          redo: () => api.shots.remove(snapshot.id),
        });
      }
      toast('分镜已删除，可用 ⌘Z 撤销', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const removeSelected = async () => {
    if (!selectedIds.size) return;
    const ok = await confirm({
      title: `删除选中的 ${selectedIds.size} 条分镜？`,
      message: '可从列表移除，版本文件保留；删除后可按 ⌘Z 一次性恢复。',
      confirmText: '批量删除',
      danger: true,
    });
    if (!ok) return;
    const snapshots = (shots ?? []).filter((s) => selectedIds.has(s.id));
    setBusy(true);
    try {
      for (const id of selectedIds) await api.shots.remove(id);
      setSelectedIds(new Set());
      await load();
      refreshChapters();
      if (chapter && snapshots.length) {
        history.push({
          label: `批量删除 ${snapshots.length} 条分镜`,
          undo: async () => {
            for (const snapshot of snapshots) {
              await api.shots.restoreShot(chapter.id, {
                shot: snapshot,
                versions: snapshot.versions ?? [],
                refs: (snapshot.refs ?? []).map((ref) => ({ asset_id: ref.id, role: ref.role })),
              });
            }
          },
          redo: async () => {
            for (const snapshot of snapshots) await api.shots.remove(snapshot.id);
          },
        });
      }
      toast('批量删除完成，可用 ⌘Z 撤销', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const applyReorder = async (ids: string[]) => {
    if (!chapter) return null;
    const next = await api.shots.reorder(chapter.id, ids);
    setShots(next);
    return next;
  };

  const reorder = async (ids: string[]) => {
    if (!chapter) return;
    const before = (shots ?? []).map((s) => s.id);
    if (before.join(',') === ids.join(',')) return;
    try {
      await applyReorder(ids);
      history.push({
        label: '调整分镜顺序',
        undo: () => applyReorder(before),
        redo: () => applyReorder(ids),
      });
      toast('顺序已更新', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const moveShot = (id: string, delta: number) => {
    if (!shots) return;
    const ids = shots.map((s) => s.id);
    const index = ids.indexOf(id);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void reorder(ids);
  };

  const dropOn = (targetId: string) => {
    const sourceId = draggingId.current;
    draggingId.current = null;
    if (!sourceId || sourceId === targetId || !shots) return;
    const ids = shots.map((s) => s.id);
    const from = ids.indexOf(sourceId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sourceId);
    void reorder(ids);
  };

  const renumber = async () => {
    if (!chapter) return;
    try {
      const next = await api.shots.renumber(chapter.id);
      setShots(next);
      toast('已重新编号为 1..N', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const createShot = async () => {
    if (!chapter) return;
    try {
      const created = await api.shots.create(chapter.id, { prompt: '' });
      await load();
      refreshChapters();
      setCurrentId(created.id);
      history.push({
        label: '新建分镜',
        undo: () => api.shots.remove(created.id),
        redo: async () => {
          const again = await api.shots.create(chapter.id, { prompt: '' });
          setCurrentId(again.id);
        },
      });
      toast('已新建一条空分镜', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const applyVersionSelect = async (shotId: string, versionId: string) => {
    const updated = await api.shots.updateVersion(shotId, versionId, { select: true });
    setShots((prev) => prev?.map((s) => (s.id === shotId ? { ...updated } : s)) ?? null);
    return updated;
  };

  const selectVersion = async (shotId: string, versionId: string) => {
    const current = shots?.find((s) => s.id === shotId);
    const beforeId = current?.selected_version_id ?? null;
    try {
      await applyVersionSelect(shotId, versionId);
      if (beforeId && beforeId !== versionId) {
        history.push({
          label: '切换当前版本',
          undo: () => applyVersionSelect(shotId, beforeId),
          redo: () => applyVersionSelect(shotId, versionId),
        });
      }
      toast('已切换当前版本', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const toggleFavorite = async (shotId: string, versionId: string, favorite: boolean) => {
    try {
      const updated = await api.shots.updateVersion(shotId, versionId, { is_favorite: favorite });
      setShots((prev) => prev?.map((s) => (s.id === shotId ? { ...updated } : s)) ?? null);
      history.push({
        label: favorite ? '收藏版本' : '取消收藏',
        undo: () => api.shots.updateVersion(shotId, versionId, { is_favorite: !favorite }),
        redo: () => api.shots.updateVersion(shotId, versionId, { is_favorite: favorite }),
      });
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const deleteVersion = async (shotId: string, versionId: string) => {
    const ok = await confirm({ title: '删除这个版本？', message: '版本文件会被移除，当前版本删除后会自动选中最新剩余版本。', confirmText: '删除版本', danger: true });
    if (!ok) return;
    try {
      const updated = await api.shots.deleteVersion(shotId, versionId);
      setShots((prev) => prev?.map((s) => (s.id === shotId ? { ...updated } : s)) ?? null);
      toast('版本已删除', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const generateShotImage = async (shot: ShotWithVersions) => {
    try {
      await api.shots.generateImage(shot.id, {
        client_request_id: randomRequestId(),
        prompt: shot.prompt,
        aspect_ratio: shot.aspect_ratio,
        seed: null,
      });
      toast('已提交分镜静帧生成，完成后可「用此图生成视频」', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const videoFromShotImage = async (shot: ShotWithVersions, versionId: string) => {
    try {
      await api.shots.generate(shot.id, {
        client_request_id: randomRequestId(),
        gen_mode: 'first_frame',
        first_frame_version_id: versionId,
        prompt: shot.prompt,
        duration_sec: shot.duration_sec,
        aspect_ratio: shot.aspect_ratio,
      });
      toast('已用当前静帧提交图生视频任务', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const syncShotVersion = async (shot: ShotWithVersions) => {
    const version = shot.versions.find((v) => v.id === shot.selected_version_id) ?? shot.versions[0];
    if (!version) return;
    try {
      const result = await api.shots.syncVersionAsset(shot.id, version.id);
      useApp.getState().bump('asset');
      toast(result.duplicate ? '该版本已在资产库中' : '已加入资产库，可在提示词里用 @ 引用', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const pickFrame = async (asset: Asset) => {
    if (!currentShot || !framePicker) return;
    const key = framePicker === 'first' ? 'first_frame_asset_id' : 'last_frame_asset_id';
    await patchShot(currentShot.id, { [key]: asset.id });
    setFramePicker(null);
    toast(framePicker === 'first' ? '首帧已设置' : '尾帧已设置', 'ok');
  };

  const createChapter = async () => {
    try {
      const created = await api.chapters.create(project.id);
      await refreshChapters();
      onActiveChapter(created.id);
      toast(`已创建第 ${created.no} 集`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  /* 快捷键 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) void doRedo();
        else void doUndo();
        return;
      }
      if (!mergedShots?.length) return;
      const index = mergedShots.findIndex((s) => s.id === currentId);
      const move = (delta: number) => {
        const next = Math.min(mergedShots.length - 1, Math.max(0, index + delta));
        setCurrentId(mergedShots[next].id);
      };
      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        move(1);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        move(-1);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey && selectedIds.size) openGenerate([...selectedIds], 'batch');
        else if (currentShot) openGenerate([currentShot.id], 'single');
      } else if (e.key === 'd' && currentShot) {
        void duplicateShot(currentShot);
      } else if (e.key === 'Delete' && currentShot) {
        void removeShot(currentShot);
      } else if ((e.metaKey || e.ctrlKey) && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && currentShot) {
        e.preventDefault();
        moveShot(currentShot.id, e.key === 'ArrowUp' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mergedShots, currentId, currentShot, selectedIds]);

  const generateShots = genDialog.ids.map((id) => mergedShots?.find((s) => s.id === id)).filter(Boolean) as ShotWithVersions[];
  const selectedCount = selectedIds.size;
  const pendingCount = (mergedShots ?? []).filter(needsGeneration).length;

  if (!chapters.length) {
    return (
      <div className="page">
        <Empty
          icon={Clapperboard}
          title="还没有剧集"
          description="先去剧本页写一集，再拆分成镜头。"
          action={<button className="btn primary" onClick={createChapter}><Plus size={14} /> 新建第 1 集</button>}
        />
      </div>
    );
  }

  return (
    <div className="page wide storyboard-page">
      <div className="sb-top">
        <div className="sb-chapters">
          {chapters.map((item) => (
            <button key={item.id} className={classNames('sb-chapter', chapter?.id === item.id && 'active')} onClick={() => onActiveChapter(item.id)}>
              <span className="mono">EP{String(item.no).padStart(2, '0')}</span>
              <b className="ellipsis">{item.title || `第 ${item.no} 集`}</b>
              <span className="sb-chapter__count">{item.generated_count}/{item.shot_count}</span>
            </button>
          ))}
          <button className="sb-chapter add" onClick={createChapter} title="新建剧集"><Plus size={14} /></button>
        </div>
        <div className="spacer" />
        <span className="dim" style={{ fontSize: 11.5 }}>
          <FolderOpen size={12} /> {project.name}
        </span>
        <Segmented
          value={view}
          onChange={changeView}
          options={[
            { value: 'table', label: '表格' },
            { value: 'board', label: '卡片' },
          ]}
          size="sm"
        />
        <button className={classNames('icon-btn', railOpen && 'active')} title="显示本集任务" onClick={() => setRailOpen((v) => !v)}>
          <Zap size={15} />
        </button>
      </div>

      <div className="sb-body">
        <aside className="sb-rail">
          <div className="rail-top">
            <b>分镜 <span className="dim">{filteredShots.length}/{mergedShots?.length ?? 0}</span></b>
            <div className="spacer" />
            <button className="icon-btn" title="刷新" onClick={() => void load()}><RefreshCw size={14} /></button>
            <button className="icon-btn" title="新建分镜" onClick={createShot}><Plus size={15} /></button>
          </div>
          <div className="rail-search">
            <SearchInput value={search} onChange={setSearch} placeholder="搜索场景 / 台词 / 提示词" />
          </div>
          <div className="rail-filters">
            {STATUS_FILTERS.map((item) => (
              <button key={item.key} className={classNames('chip', filter === item.key && 'active')} onClick={() => setFilter(item.key)}>
                {item.label}
              </button>
            ))}
          </div>
          <div className="shot-list">
            {loading ? (
              <div className="loading-block" style={{ padding: 30 }}><Loader2 size={14} className="spin" /> 载入分镜…</div>
            ) : null}
            {filteredShots.map((shot) => {
              const meta = SHOT_STATUS_META[shot.status] ?? SHOT_STATUS_META.draft;
              const thumb = shotThumb(shot);
              const activeTask = shot.active_task;
              return (
                <div
                  key={shot.id}
                  className={classNames('shot-item', shot.id === currentId && 'active')}
                  onClick={() => selectShot(shot.id)}
                  draggable
                  onDragStart={() => (draggingId.current = shot.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => dropOn(shot.id)}
                >
                  <span className="shot-item__no mono">{String(shot.no).padStart(2, '0')}</span>
                  <span className="shot-item__thumb">
                    {thumb ? <img src={fileUrl(project.id, thumb)} alt="" loading="lazy" /> : <Clapperboard size={14} />}
                    {shot.versions.length > 1 ? <i className="shot-item__badge">{shot.versions.length}</i> : null}
                  </span>
                  <span className="shot-item__meta">
                    <b className="ellipsis">{shot.scene_name || `分镜 ${shot.no}`}</b>
                    <span className="ellipsis dim">{shot.prompt || '还没有提示词'}</span>
                    <span className="row" style={{ gap: 6, marginTop: 2 }}>
                      <em className={classNames('dot', meta.tone)} />
                      {activeTask ? `${activeTask.stage ?? '处理中'} ${Math.round(activeTask.progress * 100)}%` : `${meta.name} · ${shot.duration_sec}s`}
                    </span>
                  </span>
                  <span className="shot-item__ops">
                    <button className="icon-btn" title="上移" onClick={(e) => { e.stopPropagation(); moveShot(shot.id, -1); }}><ChevronUp size={13} /></button>
                    <button className="icon-btn" title="下移" onClick={(e) => { e.stopPropagation(); moveShot(shot.id, 1); }}><ChevronDown size={13} /></button>
                  </span>
                </div>
              );
            })}
            {!loading && !filteredShots.length ? (
              <Empty
                icon={ListFilter}
                title={shots?.length ? '没有符合筛选的分镜' : '还没有分镜'}
                description={shots?.length ? '换个状态筛选，或清空搜索。' : '从剧本一键拆分，或手动新建一条。'}
                action={
                  <div className="row">
                    <button className="btn sm" onClick={createShot}><Plus size={13} /> 新建分镜</button>
                    <button className="btn sm ghost" onClick={() => navigate(projectPath(project.id, 'script', { chapter: chapter?.id }))}>
                      <ArrowLeft size={13} /> 去剧本拆分
                    </button>
                  </div>
                }
              />
            ) : null}
          </div>
          <div className="rail-foot">
            <button className="btn sm ghost block" onClick={renumber}><ListOrdered size={13} /> 重新编号 1..N</button>
          </div>
        </aside>

        <section className="sb-main">
          {view === 'table' ? (
            <TableView
              shots={filteredShots}
              currentId={currentId}
              selectedIds={selectedIds}
              onSelect={selectShot}
              onToggleSelect={toggleSelect}
              onToggleAll={toggleAll}
              onPatch={patchShot}
              onGenerate={(shot) => openGenerate([shot.id], 'single')}
              onDuplicate={duplicateShot}
              onDelete={removeShot}
              onCompare={(shot) => setCompareShotId(shot.id)}
              onOpenBoard={(shot) => {
                selectShot(shot.id);
                changeView('board');
              }}
            />
          ) : (
            <BoardView
              projectId={project.id}
              shot={currentShot}
              assets={assets}
              saving={false}
              onPatch={patchShot}
              onGenerate={(shot) => openGenerate([shot.id], 'single')}
              onSelectVersion={selectVersion}
              onToggleFavorite={toggleFavorite}
              onDeleteVersion={deleteVersion}
              onCompare={(shot) => setCompareShotId(shot.id)}
              onDuplicate={duplicateShot}
              onDelete={removeShot}
              onPickFrame={(slot) => setFramePicker(slot)}
              onSyncAsset={syncShotVersion}
              onGenerateImage={(shot) => void generateShotImage(shot)}
              onVideoFromImage={(shot, versionId) => void videoFromShotImage(shot, versionId)}
            />
          )}
        </section>

        {railOpen ? (
          <aside className="sb-tasks">
            <div className="rail-top">
              <Zap size={13} style={{ color: 'var(--warn)' }} />
              <b>本集任务</b>
              <div className="spacer" />
              <button className="btn sm ghost" onClick={() => setTaskDrawer(true)}>全部</button>
            </div>
            <div className="sb-task-list">
              {chapterTasks.map((task) => {
                const meta = TASK_STATUS_META[task.status] ?? TASK_STATUS_META.queued;
                return (
                  <button
                    key={task.id}
                    className="sb-task"
                    onClick={() => {
                      if (task.target_type === 'shot' && task.target_id) {
                        selectShot(task.target_id);
                        if (task.status === 'failed') toast(task.error_msg || '任务失败', 'err');
                      }
                    }}
                  >
                    <span className={classNames('sb-task__icon', task.status)}>
                      {task.status === 'running' ? <Loader2 size={13} className="spin" /> : task.type === 'video_gen' ? <Video size={13} /> : <ImageIcon size={13} />}
                    </span>
                    <span className="sb-task__main">
                      <b>{TASK_TYPE_META[task.type]?.name ?? task.type}</b>
                      <span className="ellipsis">{task.target_label}</span>
                      {task.status === 'running' ? <Progress value={task.progress * 100} height={3} /> : null}
                    </span>
                    <Badge tone={meta.tone as never}>{meta.name}</Badge>
                  </button>
                );
              })}
              {!chapterTasks.length ? <div className="dim" style={{ fontSize: 11.5, padding: 14 }}>这一集还没有任务记录</div> : null}
            </div>
            <div className="sb-task-foot">
              <div className="row" style={{ justifyContent: 'space-between', fontSize: 11 }}>
                <span className="dim">队列</span>
                <span>{tasks.filter((t) => t.status === 'running').length} 运行 / {tasks.filter((t) => t.status === 'queued').length} 排队</span>
              </div>
            </div>
          </aside>
        ) : null}
      </div>

      <div className="sb-bottom">
        <div className="sb-bottom__left">
          <span className="dim">{selectedCount ? `已选 ${selectedCount} 条` : `共 ${mergedShots?.length ?? 0} 条 · ${pendingCount} 条待生成`}</span>
          {selectedCount ? (
            <button className="btn sm ghost" onClick={() => setSelectedIds(new Set())}>清空选择</button>
          ) : (
            <button className="btn sm ghost" onClick={toggleAll}>全选</button>
          )}
        </div>
        <div className="spacer" />
        <button className="icon-btn" disabled={!history.canUndo} title={history.undoLabel ? `撤销：${history.undoLabel}（⌘Z）` : '撤销（⌘Z）'} onClick={() => void doUndo()}>
          <Undo2 size={15} />
        </button>
        <button className="icon-btn" disabled={!history.canRedo} title={history.redoLabel ? `重做：${history.redoLabel}（⌘⇧Z）` : '重做（⌘⇧Z）'} onClick={() => void doRedo()}>
          <Redo2 size={15} />
        </button>
        <button className="btn sm ghost" onClick={() => setSelectedIds(new Set((mergedShots ?? []).filter((s) => s.status === 'failed').map((s) => s.id)))}>
          选中失败
        </button>
        <button
          className="btn sm ghost"
          onClick={() => openGenerate((mergedShots ?? []).filter((s) => s.status === 'failed').map((s) => s.id), 'batch')}
          disabled={!mergedShots?.some((s) => s.status === 'failed')}
        >
          <RefreshCw size={13} /> 批量重试失败
        </button>
        <button className="btn sm ghost" disabled={!selectedCount || busy} onClick={removeSelected}>
          <Trash2 size={13} /> 删除选中
        </button>
        <button className="btn sm ghost" onClick={() => navigate(projectPath(project.id, 'delivery'))}>
          <Download size={13} /> 导出分镜表
        </button>
        <button
          className="btn primary sm"
          onClick={() =>
            openGenerate(
              selectedCount ? [...selectedIds] : (mergedShots ?? []).filter((s) => s.status !== 'generating' && s.status !== 'queued').map((s) => s.id),
              'batch',
            )
          }
        >
          <Zap size={13} /> {selectedCount ? `生成选中 ${selectedCount} 条` : '一键生视频'}
        </button>
        <span className="dim sb-hint">J/K 切换 · ⌘↵ 生成 · D 复制 · Del 删除 · ⌘Z 撤销</span>
      </div>

      <GenerateDialog
        open={genDialog.open}
        onClose={() => setGenDialog({ ...genDialog, open: false })}
        mode={genDialog.mode}
        shots={generateShots}
        onDone={() => {
          void load();
          refreshChapters();
        }}
      />

      <VersionCompare
        open={Boolean(compareShotId)}
        projectId={project.id}
        shot={compareShot}
        onClose={() => setCompareShotId(null)}
        onSelect={(shotId, versionId) => void selectVersion(shotId, versionId)}
        onToggleFavorite={(shotId, versionId, favorite) => void toggleFavorite(shotId, versionId, favorite)}
      />

      <Modal
        open={Boolean(framePicker)}
        onClose={() => setFramePicker(null)}
        title={framePicker === 'first' ? '选择首帧' : '选择尾帧'}
        description="从资产库挑一张图作为首帧 / 尾帧；比例不一致时首尾帧模式会被禁用。"
        width={720}
      >
        <div className="frame-picker">
          {assets.map((asset) => (
            <button key={asset.id} className="frame-pick" onClick={() => void pickFrame(asset)}>
              <img src={fileUrl(project.id, asset.thumb_path ?? asset.file_path)} alt="" />
              <span className="ellipsis">{asset.name}</span>
            </button>
          ))}
          {!assets.length ? <div className="dim" style={{ padding: 20 }}>资产库是空的，先从画布同步或导入图片。</div> : null}
        </div>
      </Modal>

      {confirmNode}
    </div>
  );
}
