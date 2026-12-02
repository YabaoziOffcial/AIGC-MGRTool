import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Boxes,
  Clapperboard,
  Clock3,
  FolderOpen,
  Image as ImageIcon,
  Layers,
  MoreHorizontal,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Wand2,
  Zap,
} from 'lucide-react';
import type { AspectRatio, ProjectSummary } from '../../../shared/types.ts';
import { ASPECT_RATIOS, STYLES } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { classNames, fileUrl, formatRelative, greeting, initials, percent } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Empty, Field, Modal, Progress, SearchInput, useConfirm } from '../../components/ui.tsx';
import './home.css';

export function HomePage() {
  const projects = useApp((s) => s.projects);
  const refreshProjects = useApp((s) => s.refreshProjects);
  const counts = useApp((s) => s.counts);
  const toast = useApp((s) => s.toast);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const { confirm, node: confirmNode } = useConfirm();

  useEffect(() => {
    const [hashPath, hashQuery] = window.location.hash.replace(/^#/, '').split('?');
    if ((!hashPath || hashPath === '/') && hashQuery && new URLSearchParams(hashQuery).get('new') === '1') {
      setCreateOpen(true);
      navigate('/', { replace: true });
    }
  }, []);

  useEffect(() => {
    const close = () => setMenuFor(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, []);

  const lastProject = useMemo(() => {
    const lastId = useApp.getState().settings.last_project_id;
    return projects.find((p) => p.id === lastId) ?? projects[0] ?? null;
  }, [projects]);

  const continueView = useMemo(() => {
    if (!lastProject?.last_view_json) return 'canvas';
    try {
      const parsed = JSON.parse(lastProject.last_view_json) as { view?: string; chapter?: string };
      return parsed.view === 'overview' ? 'canvas' : parsed.view ?? 'canvas';
    } catch {
      return 'canvas';
    }
  }, [lastProject]);

  const totals = useMemo(() => {
    return projects.reduce(
      (acc, p) => ({
        shots: acc.shots + p.stats.shot_count,
        generated: acc.generated + p.stats.generated_count,
        assets: acc.assets + p.stats.asset_count,
        duration: acc.duration + p.stats.duration_sec,
      }),
      { shots: 0, generated: 0, assets: 0, duration: 0 },
    );
  }, [projects]);

  const pending = useMemo(() => projects.reduce((acc, p) => acc + Math.max(0, p.stats.shot_count - p.stats.generated_count), 0), [projects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter((p) => `${p.name} ${p.description} ${p.genre}`.toLowerCase().includes(q));
  }, [projects, query]);

  const removeProject = async (project: ProjectSummary) => {
    const ok = await confirm({
      title: `删除「${project.name}」？`,
      message: (
        <>
          项目会立即从工作台移除；文件夹将在下次启动时清理到 <code className="mono">data/trash/</code>，可手动恢复。
          <br />
          其中的 {project.stats.shot_count} 条分镜、{project.stats.asset_count} 个资产将一并离开工作台。
        </>
      ),
      confirmText: '移入废纸篓',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.projects.remove(project.id);
      await refreshProjects();
      toast(`已移除「${project.name}」`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const rename = async (project: ProjectSummary, name: string) => {
    if (!name.trim() || name === project.name) {
      setRenameTarget(null);
      return;
    }
    try {
      await api.projects.update(project.id, { name: name.trim() });
      await refreshProjects();
      setRenameTarget(null);
      toast('项目已重命名', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  return (
    <div className="page home">
      <section className="home-hero">
        <div className="home-hero__copy">
          <div className="home-kicker">
            <Sparkles size={13} /> {greeting()} · 本地工作台
          </div>
          <h1>把一段故事，<br />变成一串能剪的镜头。</h1>
          <p>
            剧本 → 资产 → 分镜 → 画布 → 成片，一条链路走完。项目即文件夹，数据库只存指针，任务队列重启可对账。
          </p>
          <div className="home-hero__actions">
            {lastProject ? (
              <button
                className="btn primary lg"
                onClick={() => {
                  void api.projects.open(lastProject.id);
                  navigate(projectPath(lastProject.id, continueView as never));
                }}
              >
                <ArrowRight size={16} />
                继续「{lastProject.name}」
              </button>
            ) : null}
            <button className="btn ghost lg" onClick={() => setCreateOpen(true)}>
              <Plus size={16} />
              新建项目
            </button>
          </div>
        </div>
        <div className="home-hero__stats">
          <div className="hero-stat">
            <b>{projects.length}</b>
            <span>项目</span>
          </div>
          <div className="hero-stat">
            <b>{totals.shots}</b>
            <span>分镜</span>
          </div>
          <div className="hero-stat">
            <b>{totals.assets}</b>
            <span>资产</span>
          </div>
          <div className="hero-stat">
            <b>{counts.done}</b>
            <span>已完成任务</span>
          </div>
        </div>
      </section>

      <div className="home-grid">
        <section className="home-continue panel hover-lift" onClick={() => lastProject && navigate(projectPath(lastProject.id, continueView as never))}>
          {lastProject ? (
            <>
              <div className="continue-cover" style={coverStyle(lastProject)}>
                {lastProject.cover_path ? (
                  <img src={fileUrl(lastProject.id, lastProject.cover_path)} alt="" onError={(e) => ((e.currentTarget.style.display = 'none'))} />
                ) : null}
                <span className="continue-cover__badge">
                  <FolderOpen size={12} /> 继续上次
                </span>
              </div>
              <div className="continue-meta">
                <div className="row" style={{ gap: 8 }}>
                  <h3 className="ellipsis">{lastProject.name}</h3>
                  <Badge tone="run">{lastProject.genre}</Badge>
                </div>
                <p className="muted ellipsis">
                  {lastProject.last_chapter_title ? `上次停在 · ${lastProject.last_chapter_title}` : `${lastProject.stats.chapter_count} 集`}
                  {' · '}
                  上次编辑 {formatRelative(lastProject.updated_at)}
                </p>
                <div className="continue-progress">
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                    <span className="dim" style={{ fontSize: 11.5 }}>
                      分镜生成进度
                    </span>
                    <span className="mono dim">
                      {lastProject.stats.generated_count}/{lastProject.stats.shot_count}
                    </span>
                  </div>
                  <Progress value={percent(lastProject.stats.generated_count, lastProject.stats.shot_count)} />
                </div>
                <span className="continue-go">
                  进入 {lastProject.last_chapter_title ? '分镜' : '项目'} <ArrowUpRight size={14} />
                </span>
              </div>
            </>
          ) : (
            <Empty
              icon={Clapperboard}
              title="还没有项目"
              description="新建一个空白项目，或者从带 15 条分镜的示例项目开始，先看看整条链路长什么样。"
              action={
                <div className="row">
                  <button className="btn primary" onClick={(e) => { e.stopPropagation(); setCreateOpen(true); }}>
                    <Plus size={14} /> 新建项目
                  </button>
                  <button
                    className="btn ghost"
                    onClick={async (e) => {
                      e.stopPropagation();
                      try {
                        const project = await api.projects.create({ name: '示例 · 雨夜追光', template: 'demo', genre: '悬疑爱情', style_preset: 'rain-neon' });
                        await refreshProjects();
                        navigate(projectPath(project.id, 'canvas'));
                      } catch (err) {
                        toast((err as Error).message, 'err');
                      }
                    }}
                  >
                    <Sparkles size={14} /> 载入示例
                  </button>
                </div>
              }
            />
          )}
        </section>

        <section className="home-todo panel">
          <div className="panel-head">
            <Zap size={14} style={{ color: 'var(--warn)' }} />
            待处理
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => useApp.getState().setTaskDrawer(true)}>
              任务中心
            </button>
          </div>
          <div className="todo-list">
            <button className="todo-row" onClick={() => navigate(lastProject ? projectPath(lastProject.id, 'storyboard') : '/')}>
              <span className="todo-ico" style={{ color: '#a48bff', background: 'rgba(124,92,255,.12)' }}>
                <Clapperboard size={15} />
              </span>
              <span className="todo-main">
                <b>{pending} 条分镜未生成</b>
                <span>可批量提交，先看报价再执行</span>
              </span>
              <ArrowRight size={14} className="todo-arrow" />
            </button>
            <button className="todo-row" onClick={() => useApp.getState().setTaskDrawer(true, 'failed')}>
              <span className="todo-ico" style={{ color: 'var(--err)', background: 'var(--err-soft)' }}>
                <Zap size={15} />
              </span>
              <span className="todo-main">
                <b>{counts.failed} 条失败 / 中断任务</b>
                <span>网络与显存问题可一键重试</span>
              </span>
              <ArrowRight size={14} className="todo-arrow" />
            </button>
            <button className="todo-row" onClick={() => navigate(lastProject ? projectPath(lastProject.id, 'delivery') : '/')}>
              <span className="todo-ico" style={{ color: 'var(--ok)', background: 'var(--ok-soft)' }}>
                <Layers size={15} />
              </span>
              <span className="todo-main">
                <b>导出一次交付包</b>
                <span>成片 · 分镜表 · 字幕 · 素材清单</span>
              </span>
              <ArrowRight size={14} className="todo-arrow" />
            </button>
          </div>
          <div className="todo-foot">
            <Clock3 size={12} /> 队列按单卡串行，刷新页面不丢进度
          </div>
        </section>
      </div>

      <section className="home-projects">
        <div className="section-head">
          <div>
            <h2>我的项目</h2>
            <p className="dim">一个项目 = 一个文件夹，拷贝走就能在另一台机器打开</p>
          </div>
          <div className="spacer" />
          <SearchInput value={query} onChange={setQuery} placeholder="搜索项目…" className="home-search" />
          <button className="btn primary" onClick={() => setCreateOpen(true)}>
            <Plus size={14} /> 新建
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="panel">
            <Empty
              icon={FolderOpen}
              title={query ? '没有匹配的项目' : '工作台还是空的'}
              description={query ? '换个关键词，或者清空搜索。' : '从一个空白项目开始，或者载入示例项目先跑通一遍。'}
              action={
                <button className="btn primary" onClick={() => (query ? setQuery('') : setCreateOpen(true))}>
                  {query ? '清空搜索' : '新建项目'}
                </button>
              }
            />
          </div>
        ) : (
          <div className="project-grid">
            {filtered.map((project) => {
              const style = STYLES.find((s) => s.id === project.style_preset);
              return (
                <article
                  key={project.id}
                  className="project-card hover-lift"
                  onClick={() => {
                    void api.projects.open(project.id);
                    navigate(projectPath(project.id, 'canvas'));
                  }}
                >
                  <div className="project-cover" style={{ background: style ? `linear-gradient(140deg, ${style.gradient[0]}, ${style.gradient[1]} 55%, ${style.gradient[2]})` : undefined }}>
                    {project.cover_path ? (
                      <img src={fileUrl(project.id, project.cover_path)} alt="" onError={(e) => (e.currentTarget.style.display = 'none')} />
                    ) : null}
                    <span className="project-cover__ratio">{project.aspect_ratio}</span>
                    <div className="project-cover__hover">
                      <span className="btn sm primary">
                        打开项目 <ArrowUpRight size={13} />
                      </span>
                    </div>
                  </div>
                  <div className="project-card__body">
                    <div className="row" style={{ gap: 8 }}>
                      <span className="project-avatar">{initials(project.name)}</span>
                      <h3 className="ellipsis" style={{ flex: 1 }}>{project.name}</h3>
                      <div style={{ position: 'relative' }} onClick={(e) => e.stopPropagation()}>
                        <button className="icon-btn" onClick={() => setMenuFor(menuFor === project.id ? null : project.id)}>
                          <MoreHorizontal size={15} />
                        </button>
                        {menuFor === project.id ? (
                          <div className="card-menu">
                            <button onClick={() => navigate(projectPath(project.id, 'canvas'))}>
                              <ArrowRight size={13} /> 打开
                            </button>
                            <button onClick={() => { setMenuFor(null); setRenameTarget(project); }}>
                              <Wand2 size={13} /> 重命名
                            </button>
                            <button className="danger" onClick={() => { setMenuFor(null); void removeProject(project); }}>
                              <Trash2 size={13} /> 删除
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="project-info">
                      <span className="ellipsis">{project.description || '还没有项目简介'}</span>
                    </div>
                    <div className="row" style={{ gap: 6, marginTop: 8 }}>
                      <Badge tone="run">{project.genre}</Badge>
                      <Badge tone="idle">{style?.name ?? '自定义画风'}</Badge>
                      <span className="spacer" />
                      <span className="dim" style={{ fontSize: 11 }}>{formatRelative(project.updated_at)}</span>
                    </div>
                    <div className="project-progress">
                      <Progress value={percent(project.stats.generated_count, Math.max(1, project.stats.shot_count))} />
                      <div className="row" style={{ justifyContent: 'space-between', marginTop: 5 }}>
                        <span className="dim" style={{ fontSize: 11 }}>
                          {project.stats.chapter_count} 集 · {project.stats.shot_count} 条分镜
                        </span>
                        <span className="mono dim" style={{ fontSize: 10.5 }}>
                          {project.stats.generated_count}/{project.stats.shot_count}
                        </span>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async (project) => {
          setCreateOpen(false);
          await refreshProjects();
          navigate(projectPath(project.id, 'canvas'));
          toast(`项目「${project.name}」已创建`, 'ok');
        }}
      />

      <RenameModal project={renameTarget} onClose={() => setRenameTarget(null)} onSubmit={rename} />
      {confirmNode}
    </div>
  );
}

function coverStyle(project: ProjectSummary): React.CSSProperties {
  const style = STYLES.find((s) => s.id === project.style_preset);
  if (!style) return {};
  return { background: `linear-gradient(135deg, ${style.gradient[0]}, ${style.gradient[1]} 55%, ${style.gradient[2]})` };
}

function RenameModal({ project, onClose, onSubmit }: { project: ProjectSummary | null; onClose: () => void; onSubmit: (p: ProjectSummary, name: string) => void }) {
  const [name, setName] = useState('');
  useEffect(() => setName(project?.name ?? ''), [project]);
  return (
    <Modal
      open={Boolean(project)}
      onClose={onClose}
      title="重命名项目"
      width={420}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!name.trim()} onClick={() => project && onSubmit(project, name)}>保存</button>
        </>
      }
    >
      <Field label="项目名">
        <input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && project && onSubmit(project, name)} />
      </Field>
    </Modal>
  );
}

function CreateProjectModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (project: ProjectSummary) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [genre, setGenre] = useState('都市');
  const [style, setStyle] = useState('rain-neon');
  const defaultAspect = useApp((s) => s.settings.default_aspect);
  const [ratio, setRatio] = useState<AspectRatio>(defaultAspect);
  const [template, setTemplate] = useState<'blank' | 'demo'>('blank');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setGenre('都市');
      setStyle('rain-neon');
      setRatio(defaultAspect);
      setTemplate('blank');
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const project = await api.projects.create({
        name: name.trim(),
        description,
        genre,
        style_preset: style,
        aspect_ratio: ratio,
        template,
      });
      onCreated(project);
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={620}
      title="新建项目"
      description="项目会创建一个独立文件夹：project.json + drama.db + assets / renders / exports"
      footer={
        <>
          <span className="dim" style={{ fontSize: 11.5 }}>
            创建后可在项目设置里随时修改默认模型与比例
          </span>
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!name.trim() || busy} onClick={submit}>
            {busy ? <span className="spinner" /> : <Plus size={14} />}
            创建项目
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="项目名" className="span-2">
          <input className="input" placeholder="例如：雨夜追光" value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && submit()} />
        </Field>
        <Field label="题材">
          <input className="input" value={genre} onChange={(e) => setGenre(e.target.value)} placeholder="都市 / 悬疑 / 古风…" />
        </Field>
        <Field label="画幅比例">
          <select className="select" value={ratio} onChange={(e) => setRatio(e.target.value as AspectRatio)}>
            {ASPECT_RATIOS.map((r) => (
              <option key={r.key} value={r.key}>{r.label}</option>
            ))}
          </select>
        </Field>
        <Field label="一句话简介" className="span-2">
          <input className="input" placeholder="可选，用于项目卡与交付说明" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>

      <div className="field" style={{ marginTop: 16 }}>
        <label>画风预设</label>
        <div className="style-picker">
          {STYLES.map((s) => (
            <button
              key={s.id}
              className={classNames('style-tile', style === s.id && 'active')}
              onClick={() => setStyle(s.id)}
              type="button"
            >
              <span className="style-swatch" style={{ background: `linear-gradient(140deg, ${s.gradient[0]}, ${s.gradient[1]} 60%, ${s.gradient[2]})` }} />
              <span className="style-name">{s.name}</span>
              <span className="style-desc">{s.description}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="field" style={{ marginTop: 16 }}>
        <label>起步方式</label>
        <div className="template-row">
          <button className={classNames('template-card', template === 'blank' && 'active')} onClick={() => setTemplate('blank')} type="button">
            <FolderOpen size={17} />
            <b>空白项目</b>
            <span>1 集空剧本 + 1 张空白画布</span>
          </button>
          <button className={classNames('template-card', template === 'demo' && 'active')} onClick={() => setTemplate('demo')} type="button">
            <Sparkles size={17} />
            <b>示例项目</b>
            <span>2 集剧本 · 15 条分镜 · 7 个资产 · 画布</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
