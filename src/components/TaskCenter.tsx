import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Clapperboard,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Video,
  X,
  Zap,
} from 'lucide-react';
import type { TaskView } from '../../shared/types.ts';
import { TASK_STATUS_META, TASK_TYPE_META } from '../../shared/constants.ts';
import { api } from '../lib/api.ts';
import { classNames, formatRelative, percent } from '../lib/format.ts';
import { navigate, projectPath, useRoute } from '../lib/router.ts';
import { useApp } from '../lib/store.ts';
import { Badge, Drawer, Empty, Loading, Progress } from './ui.tsx';

const STATUS_ORDER: Record<string, number> = { running: 0, queued: 1, interrupted: 2, failed: 3, done: 4, canceled: 5 };

function iconFor(task: TaskView) {
  if (task.type === 'video_gen') return <Video size={15} />;
  if (task.type === 'image_gen') return <ImageIcon size={15} />;
  if (task.type === 'compose') return <Clapperboard size={15} />;
  if (task.type === 'upscale' || task.type === 'inpaint') return <Sparkles size={15} />;
  return <Zap size={15} />;
}

function statusTone(status: string): 'ok' | 'warn' | 'err' | 'run' | 'idle' {
  return (TASK_STATUS_META[status]?.tone ?? 'idle') as 'ok' | 'warn' | 'err' | 'run' | 'idle';
}

export function TaskCenter() {
  const open = useApp((s) => s.taskDrawer);
  const filter = useApp((s) => s.taskFilter);
  const tasks = useApp((s) => s.tasks);
  const counts = useApp((s) => s.counts);
  const setTaskDrawer = useApp((s) => s.setTaskDrawer);
  const refreshTasks = useApp((s) => s.refreshTasks);
  const toast = useApp((s) => s.toast);
  const route = useRoute();
  const [scope, setScope] = useState<'all' | 'project'>('all');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (open) void refreshTasks();
  }, [open, refreshTasks]);

  const projectId = route.name === 'project' ? route.projectId : null;

  const filtered = useMemo(() => {
    let list = [...tasks];
    if (scope === 'project' && projectId) list = list.filter((t) => t.project_id === projectId);
    if (filter === 'running') list = list.filter((t) => t.status === 'running' || t.status === 'queued');
    else if (filter === 'failed') list = list.filter((t) => t.status === 'failed' || t.status === 'interrupted');
    else if (filter === 'done') list = list.filter((t) => t.status === 'done');
    list.sort((a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || b.created_at - a.created_at);
    return list.slice(0, 120);
  }, [tasks, filter, scope, projectId]);

  const groups = useMemo(() => {
    const map = new Map<string, TaskView[]>();
    for (const task of filtered) {
      const key = task.status === 'running' || task.status === 'queued' ? '进行中' : task.status === 'failed' || task.status === 'interrupted' ? '失败 / 中断' : task.status === 'done' ? '已完成' : '已取消';
      const list = map.get(key) ?? [];
      list.push(task);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [filtered]);

  const act = async (task: TaskView, action: 'cancel' | 'retry') => {
    if (!task.project_id) return;
    setBusy(task.id);
    try {
      if (action === 'cancel') await api.tasks.cancel(task.id, task.project_id);
      else await api.tasks.retry(task.id, task.project_id);
      await refreshTasks();
      toast(action === 'cancel' ? '已取消任务' : '已重新排队', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(null);
    }
  };

  const jump = (task: TaskView) => {
    if (!task.project_id) return;
    if (task.target_type === 'node' && task.target_canvas_id) {
      navigate(projectPath(task.project_id, 'canvas', { canvas: task.target_canvas_id, node: task.target_id }));
    } else if (task.target_type === 'shot') {
      navigate(projectPath(task.project_id, 'storyboard', { chapter: task.target_chapter_id ?? null, shot: task.target_id }));
    } else if (task.target_type === 'asset') {
      navigate(projectPath(task.project_id, 'assets'));
    } else {
      navigate(projectPath(task.project_id, 'overview'));
    }
    setTaskDrawer(false);
  };

  const clear = async () => {
    try {
      const res = await api.tasks.clearCompleted(scope === 'project' ? projectId ?? undefined : undefined);
      await refreshTasks();
      toast(`已清理 ${res.removed} 条历史任务`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  return (
    <Drawer
      open={open}
      onClose={() => setTaskDrawer(false)}
      width={430}
      title={
        <span className="row">
          任务中心
          <span className="badge run">{counts.running} 运行</span>
          <span className="badge warn">{counts.queued} 排队</span>
        </span>
      }
      headerExtra={
        <button className="icon-btn" title="清空已完成 / 失败记录" onClick={clear}>
          <Trash2 size={15} />
        </button>
      }
      footer={
        <div className="row" style={{ width: '100%', justifyContent: 'space-between' }}>
          <span className="dim" style={{ fontSize: 11.5 }}>
            队列单卡串行执行，重启后会自动对账
          </span>
          <button className="btn sm ghost" onClick={() => void refreshTasks()}>
            <RotateCcw size={13} />
            刷新
          </button>
        </div>
      }
    >
      <div className="row" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
        <div className="seg">
          {[
            { key: 'all', label: '全部' },
            { key: 'running', label: '进行中' },
            { key: 'failed', label: '失败' },
            { key: 'done', label: '已完成' },
          ].map((tab) => (
            <button key={tab.key} className={classNames(filter === tab.key && 'active')} onClick={() => setTaskDrawer(true, tab.key)}>
              {tab.label}
            </button>
          ))}
        </div>
        {projectId ? (
          <button className="chip" onClick={() => setScope(scope === 'all' ? 'project' : 'all')} title="切换范围">
            {scope === 'all' ? '全部项目' : '仅本项目'}
          </button>
        ) : null}
      </div>

      {!tasks.length ? (
        <Empty icon={Zap} title="队列是空的" description="任何生成动作都会出现在这里：分镜生视频、画布出图、批量重跑，进度实时同步。" />
      ) : null}

      {groups.map(([label, list]) => (
        <div key={label} style={{ marginBottom: 16 }}>
          <div className="tc-group-title">
            {label}
            <span>{list.length}</span>
          </div>
          {list.map((task) => {
            const meta = TASK_STATUS_META[task.status] ?? TASK_STATUS_META.queued;
            const isRunning = task.status === 'running';
            const thumbUrl = task.thumb_path && task.project_id ? `/files/${task.project_id}/${task.thumb_path.split('/').map(encodeURIComponent).join('/')}` : null;
            return (
              <div className="tc-item" key={task.id}>
                <div className="tc-icon" data-tone={statusTone(task.status)}>
                  {task.status === 'running' ? <Loader2 size={15} style={{ animation: 'spin .9s linear infinite' }} /> : iconFor(task)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <b className="tc-title ellipsis">{TASK_TYPE_META[task.type]?.name ?? task.type}</b>
                    <Badge tone={statusTone(task.status)}>{meta.name}</Badge>
                  </div>
                  <div className="tc-sub ellipsis" title={task.target_label}>
                    {task.project_name} · {task.target_label}
                  </div>
                  {isRunning ? (
                    <div style={{ marginTop: 6 }}>
                      <Progress value={task.progress * 100} />
                      <div className="row" style={{ marginTop: 4, justifyContent: 'space-between' }}>
                        <span className="dim" style={{ fontSize: 11 }}>
                          {task.stage ?? '运行中'}
                        </span>
                        <span className="mono dim">{Math.round(task.progress * 100)}%</span>
                      </div>
                    </div>
                  ) : task.status === 'failed' || task.status === 'interrupted' ? (
                    <div className="tc-error">{task.error_msg || '任务中断，可重试'}</div>
                  ) : (
                    <div className="row" style={{ marginTop: 4, gap: 8 }}>
                      <span className="dim" style={{ fontSize: 11 }}>
                        {formatRelative(task.finished_at ?? task.created_at)}
                        {task.status === 'done' ? ' · 用时 ' + Math.max(1, Math.round(((task.finished_at ?? 0) - (task.started_at ?? 0)) / 1000)) + 's' : ''}
                      </span>
                      {thumbUrl ? <img src={thumbUrl} alt="" className="tc-thumb" /> : null}
                    </div>
                  )}
                </div>
                <div className="tc-actions">
                  {isRunning || task.status === 'queued' ? (
                    <button className="icon-btn" title="取消任务" disabled={busy === task.id} onClick={() => act(task, 'cancel')}>
                      <Square size={13} />
                    </button>
                  ) : null}
                  {task.status === 'failed' || task.status === 'interrupted' || task.status === 'canceled' ? (
                    <button className="icon-btn" title="重试" disabled={busy === task.id} onClick={() => act(task, 'retry')}>
                      <RotateCcw size={14} />
                    </button>
                  ) : null}
                  {task.status === 'done' ? (
                    <button className="icon-btn" title="查看产物" onClick={() => jump(task)}>
                      <ArrowUpRight size={14} />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ))}
      {tasks.length > 0 && filtered.length === 0 ? <Empty icon={CheckCircle2} title="这个筛选下没有任务" /> : null}
    </Drawer>
  );
}
