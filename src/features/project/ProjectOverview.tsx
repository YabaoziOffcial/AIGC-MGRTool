import { useMemo } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Clock3,
  Clapperboard,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  Palette,
  Plus,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { ChapterListItem, ProjectSummary, TaskView } from '../../../shared/types.ts';
import { STYLES, TASK_STATUS_META, TASK_TYPE_META } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { classNames, fileUrl, formatDuration, formatRelative, percent } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Empty, Progress } from '../../components/ui.tsx';
import './project.css';

export function ProjectOverview({
  project,
  chapters,
}: {
  project: ProjectSummary;
  chapters: ChapterListItem[];
  refreshChapters: () => void;
  refreshProject: () => void;
  activeChapterId: string | null;
}) {
  const tasks = useApp((s) => s.tasks);
  const assetVersion = useApp((s) => s.versions.asset);
  const shotVersion = useApp((s) => s.versions.shot);
  const projectVersion = useApp((s) => s.versions.project);

  const activeChapter = chapters.find((c) => c.generated_count > 0) ?? chapters[0] ?? null;
  const shots = useAsync(() => (activeChapter ? api.shots.list(activeChapter.id) : Promise.resolve([])), [activeChapter?.id, shotVersion, projectVersion]);
  const assets = useAsync(() => api.assets.list(project.id), [project.id, assetVersion]);
  const canvases = useAsync(() => api.canvases.list(project.id), [project.id, projectVersion]);
  const projectTasks = useMemo(() => tasks.filter((t) => t.project_id === project.id).slice(0, 6), [tasks, project.id]);
  const style = STYLES.find((s) => s.id === project.style_preset);

  const generatedShots = (shots.data ?? []).filter((s) => s.versions.length > 0).slice(0, 6);
  const progress = percent(project.stats.generated_count, Math.max(1, project.stats.shot_count));

  const stages = [
    {
      key: 'script',
      icon: FileText,
      title: '剧本',
      desc: `${chapters.length} 集 · ${chapters.reduce((acc, c) => acc + (c.content_text?.length ?? 0), 0).toLocaleString()} 字`,
      action: '继续写',
      view: 'script' as const,
      done: chapters.some((c) => c.status === 'done'),
    },
    {
      key: 'storyboard',
      icon: Clapperboard,
      title: '分镜',
      desc: `${project.stats.shot_count} 条 · 已生成 ${project.stats.generated_count}`,
      action: '去排分镜',
      view: 'storyboard' as const,
      done: progress >= 100,
    },
    {
      key: 'canvas',
      icon: Boxes,
      title: '画布',
      desc: `${canvases.data?.length ?? 0} 张画布 · 发散与试拍`,
      action: '打开画布',
      view: 'canvas' as const,
      done: (canvases.data?.length ?? 0) > 0,
    },
    {
      key: 'delivery',
      icon: Layers,
      title: '交付',
      desc: '成片 · 分镜表 · 字幕 · 素材清单',
      action: '导出交付',
      view: 'delivery' as const,
      done: false,
    },
  ];

  return (
    <div className="page project-overview">
      <header className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <h1 className="page-title">{project.name}</h1>
            <Badge tone="run">{project.genre}</Badge>
            <Badge tone="idle">{style?.name ?? '自定义画风'}</Badge>
            <Badge tone="idle">{project.aspect_ratio}</Badge>
          </div>
          <div className="page-sub">
            {project.description || '还没有项目简介'}
            <span className="dim">· 创建于 {formatRelative(project.created_at)}</span>
          </div>
        </div>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => navigate(projectPath(project.id, 'settings'))}>
          <Palette size={14} /> 项目设置
        </button>
        <button className="btn primary" onClick={() => navigate(projectPath(project.id, 'storyboard'))}>
          <Clapperboard size={14} /> 进入分镜
        </button>
      </header>

      <section className="ov-stats">
        {[
          { label: '剧集', value: project.stats.chapter_count, icon: FileText, accent: '#7c5cff' },
          { label: '分镜', value: project.stats.shot_count, icon: Clapperboard, accent: '#22d3ee' },
          { label: '已生成', value: `${project.stats.generated_count}/${project.stats.shot_count}`, icon: Sparkles, accent: '#3ddc97' },
          { label: '资产', value: project.stats.asset_count, icon: ImageIcon, accent: '#f5b642' },
          { label: '总时长', value: formatDuration(project.stats.duration_sec), icon: Clock3, accent: '#ff5c7a' },
          { label: '本集进度', value: `${progress}%`, icon: Zap, accent: '#a48bff' },
        ].map((stat) => (
          <div className="ov-stat" key={stat.label}>
            <span className="ov-stat__icon" style={{ color: stat.accent, background: `${stat.accent}14` }}>
              <stat.icon size={15} />
            </span>
            <div>
              <b>{stat.value}</b>
              <span>{stat.label}</span>
            </div>
          </div>
        ))}
      </section>

      <section className="ov-pipeline">
        {stages.map((stage, index) => (
          <button key={stage.key} className={classNames('ov-stage', stage.done && 'done')} onClick={() => navigate(projectPath(project.id, stage.view))}>
            <span className="ov-stage__no">{String(index + 1).padStart(2, '0')}</span>
            <span className="ov-stage__icon">
              <stage.icon size={18} />
            </span>
            <span className="ov-stage__text">
              <b>{stage.title}</b>
              <span>{stage.desc}</span>
            </span>
            <span className="ov-stage__action">
              {stage.action} <ArrowRight size={13} />
            </span>
          </button>
        ))}
      </section>

      <div className="ov-grid">
        <section className="panel ov-wall">
          <div className="panel-head">
            <Clapperboard size={14} style={{ color: 'var(--muted)' }} />
            镜头墙
            <span className="dim" style={{ fontWeight: 400, fontSize: 11.5 }}>
              {activeChapter ? `第 ${activeChapter.no} 集 · ${activeChapter.title ?? '未命名'}` : '暂无剧集'}
            </span>
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => navigate(projectPath(project.id, 'storyboard', { chapter: activeChapter?.id ?? null }))}>
              全部 <ArrowRight size={12} />
            </button>
          </div>
          {generatedShots.length ? (
            <div className="wall-grid">
              {generatedShots.map((shot) => {
                const version = shot.versions.find((v) => v.id === shot.selected_version_id) ?? shot.versions[0];
                const src = version?.poster_path ?? version?.thumb_path;
                return (
                  <button
                    key={shot.id}
                    className="wall-cell"
                    onClick={() => navigate(projectPath(project.id, 'storyboard', { chapter: shot.chapter_id, shot: shot.id }))}
                  >
                    <img src={src ? fileUrl(project.id, src) : ''} alt="" loading="lazy" />
                    <span className="wall-no">#{String(shot.no).padStart(2, '0')}</span>
                    <span className="wall-meta">
                      <span className="ellipsis">{shot.scene_name ?? '未命名场景'}</span>
                      <span className="mono">{shot.duration_sec}s</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <Empty
              icon={Clapperboard}
              title="这一集还没有生成画面"
              description="先在分镜表里排好镜头，再用默认参数批量生成一条看看效果。"
              action={
                <button className="btn primary" onClick={() => navigate(projectPath(project.id, 'storyboard'))}>
                  去排分镜 <ArrowRight size={13} />
                </button>
              }
            />
          )}
        </section>

        <aside className="ov-side">
          <section className="panel pad">
            <div className="ov-side-head">
              <FolderOpen size={14} /> 项目信息
            </div>
            <dl className="kv">
              <dt>项目文件夹</dt>
              <dd className="mono ellipsis" title={project.root_path}>{project.root_path.replace(/^.*[\\/]projects[\\/]/, 'data/projects/')}</dd>
              <dt>画幅 / 画风</dt>
              <dd>{project.aspect_ratio} · {style?.name ?? '—'}</dd>
              <dt>默认视频模型</dt>
              <dd className="ellipsis">{project.default_video_model} · {project.default_duration_sec}s</dd>
              <dt>最近编辑</dt>
              <dd>{formatRelative(project.updated_at)}</dd>
              <dt>占用空间</dt>
              <dd>{(project.stats.storage_bytes / 1024 / 1024).toFixed(1)} MB</dd>
            </dl>
          </section>

          <section className="panel">
            <div className="panel-head">
              <Zap size={14} style={{ color: 'var(--warn)' }} /> 最近任务
              <div className="spacer" />
              <button className="icon-btn" onClick={() => useApp.getState().setTaskDrawer(true)} title="任务中心">
                <ArrowUpRight size={14} />
              </button>
            </div>
            <div className="ov-tasks">
              {projectTasks.length ? (
                projectTasks.map((task) => (
                  <div className="ov-task" key={task.id}>
                    <span className="ov-task__type">{TASK_TYPE_META[task.type]?.name ?? task.type}</span>
                    <span className="ov-task__label ellipsis">{task.target_label}</span>
                    <Badge tone={(TASK_STATUS_META[task.status]?.tone ?? 'idle') as never}>{TASK_STATUS_META[task.status]?.name ?? task.status}</Badge>
                  </div>
                ))
              ) : (
                <div className="dim" style={{ padding: '14px 16px', fontSize: 12 }}>
                  还没有任务记录
                </div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <ImageIcon size={14} style={{ color: 'var(--muted)' }} /> 资产速览
              <div className="spacer" />
              <button className="btn sm ghost" onClick={() => navigate(projectPath(project.id, 'assets'))}>
                资产库 <ArrowRight size={12} />
              </button>
            </div>
            <div className="ov-assets">
              {(assets.data ?? []).slice(0, 8).map((asset) => (
                <button key={asset.id} className="ov-asset" onClick={() => navigate(projectPath(project.id, 'assets', { asset: asset.id }))} title={asset.name}>
                  <img src={fileUrl(project.id, asset.thumb_path ?? asset.file_path)} alt="" loading="lazy" />
                </button>
              ))}
              {!assets.data?.length ? (
                <div className="dim" style={{ padding: '10px 16px 16px', fontSize: 12 }}>
                  还没有资产 · 从分镜或画布同步即可入库
                </div>
              ) : null}
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}

export function progressLabel(done: number, total: number): string {
  return `${done}/${total}`;
}

export type { TaskView };
