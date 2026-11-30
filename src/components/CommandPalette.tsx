import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  Boxes,
  Clapperboard,
  Command,
  CornerDownLeft,
  FolderKanban,
  Image as ImageIcon,
  Keyboard,
  Layers,
  MessagesSquare,
  Plus,
  Search,
  Settings,
  Sparkles,
  Zap,
} from 'lucide-react';
import type { Asset, Canvas, ChapterListItem } from '../../shared/types.ts';
import { api } from '../lib/api.ts';
import { classNames } from '../lib/format.ts';
import { navigate, projectPath, useRoute } from '../lib/router.ts';
import { useApp } from '../lib/store.ts';

interface Cmd {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const open = useApp((s) => s.cmdOpen);
  const setOpen = useApp((s) => s.setCmdOpen);
  const projects = useApp((s) => s.projects);
  const route = useRoute();
  const projectId = route.name === 'project' ? route.projectId : null;
  const project = projects.find((p) => p.id === projectId) ?? null;

  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [chapters, setChapters] = useState<ChapterListItem[]>([]);
  const [canvases, setCanvases] = useState<Canvas[]>([]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, setOpen]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setIndex(0);
    setTimeout(() => inputRef.current?.focus(), 20);
    if (!projectId) {
      setChapters([]);
      setCanvases([]);
      setAssets([]);
      return;
    }
    let cancelled = false;
    void Promise.all([
      api.chapters.list(projectId),
      api.canvases.list(projectId),
      api.assets.list(projectId),
    ])
      .then(([chapterList, canvasList, assetList]) => {
        if (cancelled) return;
        setChapters(chapterList);
        setCanvases(canvasList);
        setAssets(assetList.slice(0, 24));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  const close = () => setOpen(false);

  const commands = useMemo<Cmd[]>(() => {
    const list: Cmd[] = [
      {
        id: 'new-project',
        group: '操作',
        label: '新建项目',
        hint: '从空白或示例开始',
        icon: <Plus size={15} />,
        run: () => {
          close();
          navigate('/?new=1');
        },
      },
      {
        id: 'tasks',
        group: '操作',
        label: '打开任务中心',
        hint: '查看排队 / 失败 / 已完成',
        icon: <Zap size={15} />,
        run: () => {
          close();
          useApp.getState().setTaskDrawer(true);
        },
      },
      {
        id: 'settings',
        group: '操作',
        label: projectId ? '打开项目设置' : '打开设置',
        hint: '模型、并发、日志',
        icon: <Settings size={15} />,
        run: () => {
          close();
          navigate(projectId ? projectPath(projectId, 'settings') : '/settings');
        },
      },
      {
        id: 'shortcuts',
        group: '操作',
        label: '查看快捷键',
        icon: <Keyboard size={15} />,
        run: () => {
          close();
          navigate(projectId ? projectPath(projectId, 'settings', { tab: 'shortcuts' }) : '/settings?tab=shortcuts');
        },
      },
    ];
    const projectCmds: Cmd[] = projects.slice(0, 8).map((p) => ({
      id: `project-${p.id}`,
      group: '项目',
      label: p.name,
      hint: `${p.stats.chapter_count} 集 · ${p.stats.shot_count} 条分镜`,
      icon: <FolderKanban size={15} />,
      run: () => {
        close();
        navigate(projectPath(p.id, 'overview'));
      },
    }));

    const currentCmds: Cmd[] = [];
    if (project) {
      currentCmds.push({
        id: 'current-script',
        group: '当前项目',
        label: '打开剧本',
        hint: project.name,
        icon: <MessagesSquare size={15} />,
        run: () => {
          close();
          navigate(projectPath(project.id, 'script'));
        },
      });
      for (const chapter of chapters) {
        currentCmds.push({
          id: `chapter-${chapter.id}`,
          group: '剧集',
          label: `第 ${chapter.no} 集 · ${chapter.title ?? '未命名'}`,
          hint: `${chapter.shot_count} 条分镜 · ${chapter.status === 'done' ? '已完成' : chapter.status === 'writing' ? '创作中' : '草稿'}`,
          icon: <Clapperboard size={15} />,
          run: () => {
            close();
            navigate(projectPath(project.id, 'script', { chapter: chapter.id }));
          },
        });
      }
      for (const canvas of canvases) {
        currentCmds.push({
          id: `canvas-${canvas.id}`,
          group: '画布',
          label: canvas.name,
          hint: '打开无限画布',
          icon: <Boxes size={15} />,
          run: () => {
            close();
            navigate(projectPath(project.id, 'canvas', { canvas: canvas.id }));
          },
        });
      }
      for (const asset of assets) {
        currentCmds.push({
          id: `asset-${asset.id}`,
          group: '资产',
          label: asset.name,
          hint: `${asset.kind} · ${asset.source === 'canvas' ? '画布产物' : asset.source === 'generated' ? 'AI 生成' : '导入'}`,
          icon: <ImageIcon size={15} />,
          run: () => {
            close();
            navigate(projectPath(project.id, 'assets', { asset: asset.id }));
          },
        });
      }
    }
    return [...list, ...projectCmds, ...currentCmds];
  }, [projects, project, chapters, canvases, assets]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands.slice(0, 40);
    return commands
      .filter((cmd) => `${cmd.label} ${cmd.hint ?? ''} ${cmd.group}`.toLowerCase().includes(q))
      .slice(0, 40);
  }, [commands, query]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('.cmdk-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;

  const runAt = (i: number) => {
    const cmd = filtered[i];
    if (!cmd) return;
    cmd.run();
  };

  const grouped = filtered.reduce<Record<string, Cmd[]>>((acc, cmd) => {
    (acc[cmd.group] ??= []).push(cmd);
    return acc;
  }, {});

  let flatIndex = -1;

  return createPortal(
    <div className="overlay cmdk-overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="cmdk" onMouseDown={(e) => e.stopPropagation()}>
        <div className="cmdk-input">
          <Search size={16} />
          <input
            ref={inputRef}
            value={query}
            placeholder="搜索项目、剧集、画布、资产，或输入操作…"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runAt(index);
              } else if (e.key === 'Escape') {
                close();
              }
            }}
          />
          <span className="kbd">Esc</span>
        </div>
        <div className="cmdk-list" ref={listRef}>
          {filtered.length === 0 ? <div className="cmdk-empty">没有匹配项</div> : null}
          {Object.entries(grouped).map(([group, items]) => (
            <div key={group} className="cmdk-group">
              <div className="cmdk-group__title">{group}</div>
              {items.map((cmd) => {
                flatIndex += 1;
                const active = flatIndex === index;
                return (
                  <button
                    key={cmd.id}
                    className={classNames('cmdk-item', active && 'active')}
                    onMouseEnter={() => setIndex(filtered.indexOf(cmd))}
                    onClick={() => runAt(filtered.indexOf(cmd))}
                  >
                    <span className="cmdk-item__icon">{cmd.icon}</span>
                    <span className="cmdk-item__label">{cmd.label}</span>
                    {cmd.hint ? <span className="cmdk-item__hint">{cmd.hint}</span> : null}
                    {active ? <CornerDownLeft size={13} className="cmdk-enter" /> : null}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cmdk-foot">
          <span>
            <span className="kbd">↑</span> <span className="kbd">↓</span> 选择
          </span>
          <span>
            <span className="kbd">↵</span> 打开
          </span>
          <span className="spacer" />
          <span className="row" style={{ gap: 5 }}>
            <Sparkles size={12} /> 叙光 Studio
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
