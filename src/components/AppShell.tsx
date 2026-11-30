import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Boxes,
  ChevronDown,
  Clapperboard,
  Command,
  FolderKanban,
  Image as ImageIcon,
  LayoutGrid,
  Layers,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { ProjectSummary } from '../../shared/types.ts';
import { classNames, initials } from '../lib/format.ts';
import { navigate, projectPath, useRoute, type View } from '../lib/router.ts';
import { useApp } from '../lib/store.ts';
import { CommandPalette } from './CommandPalette.tsx';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { TaskCenter } from './TaskCenter.tsx';
import { ToastHost } from './ui.tsx';

const VIEW_LABEL: Record<string, string> = {
  overview: '项目概览',
  script: '剧本',
  storyboard: '分镜',
  canvas: '画布',
  assets: '资产',
  delivery: '交付',
  settings: '项目设置',
};

export function AppShell({ children }: { children: ReactNode }) {
  const route = useRoute();
  const settings = useApp((s) => s.settings);
  const setSettings = useApp((s) => s.setSettings);
  const collapsed = settings.sidebar_collapsed;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        useApp.getState().setCmdOpen(!useApp.getState().cmdOpen);
      } else if (e.key === ',') {
        e.preventDefault();
        navigate(route.name === 'project' ? projectPath(route.projectId, 'settings') : '/settings');
      } else if (e.key.toLowerCase() === 'b') {
        e.preventDefault();
        void setSettings({ sidebar_collapsed: !collapsed });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [collapsed, route, setSettings]);

  return (
    <div className="app">
      <Sidebar />
      <div className="main">
        <TopBar />
        <main className="content">
          <ErrorBoundary key={`${route.name}:${route.name === 'project' ? route.projectId : ''}:${route.name === 'project' ? route.view : ''}`}>{children}</ErrorBoundary>
        </main>
      </div>
      <TaskCenter />
      <CommandPalette />
      <ToastHost />
    </div>
  );
}

/* ───────────────────────── 侧栏 ───────────────────────── */

function Sidebar() {
  const route = useRoute();
  const settings = useApp((s) => s.settings);
  const setSettings = useApp((s) => s.setSettings);
  const projects = useApp((s) => s.projects);
  const collapsed = settings.sidebar_collapsed;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement>(null);

  const projectId = route.name === 'project' ? route.projectId : null;
  const project = projects.find((p) => p.id === projectId) ?? null;

  useEffect(() => {
    if (!switcherOpen) return;
    const onDown = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) setSwitcherOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [switcherOpen]);

  const go = (view: View) => {
    if (!projectId) {
      const target = settings.last_project_id ?? projects[0]?.id;
      if (target) navigate(projectPath(target, view));
      else navigate('/');
      return;
    }
    navigate(projectPath(projectId, view));
  };

  const isActive = (view: string) => route.name === 'project' && route.view === view;

  const navGroups: { title: string; items: { key: string; label: string; icon: ReactNode; active: boolean; onClick: () => void; kbd?: string }[] }[] = [
    {
      title: '创作',
      items: [
        { key: 'overview', label: '项目', icon: <LayoutGrid size={16} />, active: route.name === 'home' || isActive('overview'), onClick: () => (projectId ? go('overview') : navigate('/')) },
        { key: 'script', label: '剧本', icon: <MessagesSquare size={16} />, active: isActive('script'), onClick: () => go('script') },
        { key: 'storyboard', label: '分镜', icon: <Clapperboard size={16} />, active: isActive('storyboard'), onClick: () => go('storyboard') },
        { key: 'canvas', label: '画布', icon: <Boxes size={16} />, active: isActive('canvas'), onClick: () => go('canvas') },
      ],
    },
    {
      title: '资源',
      items: [
        { key: 'assets', label: '资产库', icon: <ImageIcon size={16} />, active: isActive('assets'), onClick: () => go('assets') },
        { key: 'delivery', label: '交付', icon: <Layers size={16} />, active: isActive('delivery'), onClick: () => go('delivery') },
      ],
    },
    {
      title: '系统',
      items: [
        {
          key: 'tasks',
          label: '任务中心',
          icon: <Zap size={16} />,
          active: false,
          onClick: () => useApp.getState().setTaskDrawer(true),
        },
        {
          key: 'settings',
          label: '设置',
          icon: <Settings size={16} />,
          active: route.name === 'settings' || isActive('settings'),
          onClick: () => (projectId ? go('settings') : navigate('/settings')),
          kbd: '⌘,',
        },
      ],
    },
  ];

  return (
    <aside className={classNames('sidebar', collapsed && 'collapsed')}>
      <div className="brand" role="button" tabIndex={0} onClick={() => navigate('/')} style={{ cursor: 'pointer' }}>
        <div className="brand-mark">
          <Sparkles size={14} />
        </div>
        <div className="brand-text">
          <b>叙光 Studio</b>
          <span>AIGC STORY DESK</span>
        </div>
      </div>

      <div ref={switcherRef} style={{ position: 'relative' }}>
        <button className="project-switch" onClick={() => setSwitcherOpen((v) => !v)} title={project ? '切换项目' : '选择项目'}>
          <span className="project-switch__dot">{project ? initials(project.name) : <FolderKanban size={13} />}</span>
          <span className="project-switch__meta">
            <b>{project ? project.name : '全部项目'}</b>
            <span>{project ? `${project.stats.chapter_count} 集 · ${project.stats.shot_count} 条分镜` : `${projects.length} 个项目 · 点击切换`}</span>
          </span>
          <ChevronDown size={13} style={{ color: 'var(--dim)', marginLeft: 'auto' }} />
        </button>
        {switcherOpen ? (
          <div className="project-pop glass">
            <div className="project-pop__head">切换项目</div>
            {projects.slice(0, 8).map((p) => (
              <button
                key={p.id}
                className={classNames('project-pop__item', p.id === projectId && 'active')}
                onClick={() => {
                  setSwitcherOpen(false);
                  navigate(projectPath(p.id, 'overview'));
                }}
              >
                <span className="project-switch__dot" style={{ width: 22, height: 22, flex: '0 0 22px' }}>
                  {initials(p.name)}
                </span>
                <span className="project-pop__meta">
                  <b>{p.name}</b>
                  <span>
                    {p.stats.generated_count}/{p.stats.shot_count} 已生成
                  </span>
                </span>
              </button>
            ))}
            <div className="hairline" />
            <button
              className="project-pop__item"
              onClick={() => {
                setSwitcherOpen(false);
                navigate('/');
              }}
            >
              <FolderKanban size={14} />
              <span className="project-pop__meta">
                <b>所有项目</b>
              </span>
            </button>
          </div>
        ) : null}
      </div>

      <nav className="nav">
        {navGroups.map((group) => (
          <div className="nav-group" key={group.title}>
            <div className="nav-group__title">{group.title}</div>
            {group.items.map((item) => (
              <button key={item.key} className={classNames('nav-item', item.active && 'active')} onClick={item.onClick} title={item.label}>
                {item.icon}
                <span className="label">{item.label}</span>
                {item.kbd ? <span className="nav-kbd">{item.kbd}</span> : null}
              </button>
            ))}
          </div>
        ))}
      </nav>

      <div className="sidebar-foot">
        <button className="side-foot-btn" onClick={() => useApp.getState().setCmdOpen(true)} title="命令面板">
          <Command size={15} />
          <span className="side-foot__label">命令面板</span>
          <span className="nav-kbd" style={{ marginLeft: 'auto' }}>
            ⌘K
          </span>
        </button>
        <button
          className="side-foot-btn"
          onClick={() => void setSettings({ sidebar_collapsed: !collapsed })}
          title={collapsed ? '展开侧栏' : '收起侧栏'}
        >
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          <span className="side-foot__label">{collapsed ? '展开' : '收起侧栏'}</span>
          <span className="nav-kbd" style={{ marginLeft: 'auto' }}>
            ⌘B
          </span>
        </button>
      </div>
    </aside>
  );
}

/* ───────────────────────── 顶栏 ───────────────────────── */

function TopBar() {
  const route = useRoute();
  const projects = useApp((s) => s.projects);
  const counts = useApp((s) => s.counts);
  const project = route.name === 'project' ? projects.find((p) => p.id === route.projectId) : null;

  return (
    <header className="topbar">
      <div className="crumbs">
        <button className="crumb-link" onClick={() => navigate('/')}>
          工作台
        </button>
        {route.name === 'settings' ? (
          <>
            <span className="sep">/</span>
            <b>设置</b>
          </>
        ) : null}
        {project ? (
          <>
            <span className="sep">/</span>
            <button className="crumb-link" onClick={() => navigate(projectPath(project.id, 'overview'))} title={project.id}>
              {project.name}
            </button>
            <span className="sep">/</span>
            <b>{route.name === 'project' ? VIEW_LABEL[route.view] ?? '项目' : '项目'}</b>
          </>
        ) : null}
      </div>
      <div className="topbar-right">
        <button className="task-pill" onClick={() => useApp.getState().setTaskDrawer(true)} title="打开任务中心">
          <span className={classNames('pulse', (counts.running > 0 || counts.queued > 0) && 'busy')} />
          {counts.running > 0 ? `${counts.running} 运行中` : counts.queued > 0 ? `${counts.queued} 排队` : '任务中心'}
          {counts.queued > 0 && counts.running > 0 ? <span className="dim">· {counts.queued} 排队</span> : null}
          {counts.failed > 0 ? <span style={{ color: 'var(--err)' }}>· {counts.failed} 失败</span> : null}
        </button>
        <button className="icon-btn" onClick={() => useApp.getState().setCmdOpen(true)} title="命令面板（⌘K）">
          <Command size={16} />
        </button>
        <button
          className="icon-btn"
          onClick={() => navigate(route.name === 'project' ? projectPath(route.projectId, 'settings') : '/settings')}
          title="设置"
        >
          <Settings size={16} />
        </button>
        <div className="avatar" title="本地单机 · 无需登录">
          叙
        </div>
      </div>
    </header>
  );
}

export type { ProjectSummary };
