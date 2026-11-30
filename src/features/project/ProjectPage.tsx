import { useEffect, useMemo } from 'react';
import { AlertTriangle, ArrowRight, Boxes, Clapperboard, FileText, FolderOpen, Layers, Loader2, Settings } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import type { ChapterListItem, ProjectSummary } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { navigate, projectPath, type View } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Empty } from '../../components/ui.tsx';
import { ScriptPage } from '../script/ScriptPage.tsx';
import { StoryboardPage } from '../storyboard/StoryboardPage.tsx';
import { CanvasPage } from '../canvas/CanvasPage.tsx';
import { AssetsPage } from '../assets/AssetsPage.tsx';
import { DeliveryPage } from '../delivery/DeliveryPage.tsx';
import { ProjectSettings } from '../settings/ProjectSettings.tsx';
import { ProjectOverview } from './ProjectOverview.tsx';

export function ProjectPage({ projectId, view, query }: { projectId: string; view: View; query: URLSearchParams }) {
  const booted = useApp((s) => s.booted);
  const projectVersion = useApp((s) => s.versions.project);
  const taskVersion = useApp((s) => s.tasks);
  const shotVersion = useApp((s) => s.versions.shot);
  const toast = useApp((s) => s.toast);

  const project = useAsync<ProjectSummary>(() => api.projects.get(projectId), [projectId, projectVersion, taskVersion]);

  const chapters = useAsync<ChapterListItem[]>(() => api.chapters.list(projectId), [projectId, projectVersion, shotVersion]);

  useEffect(() => {
    if (!project.data) return;
    const timer = setTimeout(() => {
      void api.projects.open(projectId, JSON.stringify({ view, chapter: query.get('chapter') ?? null })).catch(() => undefined);
    }, 400);
    return () => clearTimeout(timer);
  }, [projectId, view, query, project.data]);

  if (!booted) {
    return (
      <div className="loading-block">
        <Loader2 size={16} style={{ animation: 'spin .9s linear infinite' }} /> 正在打开工作台…
      </div>
    );
  }

  if (project.error) {
    return (
      <div className="page">
        <Empty
          icon={AlertTriangle}
          title="打不开这个项目"
          description={project.error}
          action={
            <button className="btn primary" onClick={() => navigate('/')}>
              返回工作台
            </button>
          }
        />
      </div>
    );
  }

  if (!project.data) {
    return (
      <div className="page">
        <div className="skeleton" style={{ height: 150, marginBottom: 16 }} />
        <div className="skeleton" style={{ height: 300 }} />
      </div>
    );
  }

  const summary = project.data;
  const chapterList = chapters.data ?? [];
  const activeChapterId = query.get('chapter') ?? chapterList[0]?.id ?? null;
  const setChapters: Dispatch<SetStateAction<ChapterListItem[]>> = (value) =>
    chapters.setData((prev) => {
      const next = typeof value === 'function' ? (value as (p: ChapterListItem[]) => ChapterListItem[])(prev ?? []) : value;
      return next;
    });

  const common = {
    project: summary,
    chapters: chapterList,
    refreshChapters: () => chapters.reload(),
    refreshProject: () => project.reload(),
  };

  switch (view) {
    case 'script':
      return <ScriptPage {...common} activeChapterId={activeChapterId} onActiveChapter={(id) => navigate(projectPath(projectId, 'script', { chapter: id }), { replace: true })} />;
    case 'storyboard':
      return <StoryboardPage {...common} activeChapterId={activeChapterId} onActiveChapter={(id) => navigate(projectPath(projectId, 'storyboard', { chapter: id }), { replace: true })} query={query} />;
    case 'canvas':
      return <CanvasPage project={summary} query={query} />;
    case 'assets':
      return <AssetsPage project={summary} query={query} />;
    case 'delivery':
      return <DeliveryPage project={summary} chapters={chapterList} />;
    case 'settings':
      return <ProjectSettings project={summary} onSaved={project.reload} />;
    default:
      return <ProjectOverview {...common} activeChapterId={activeChapterId} />;
  }
}
