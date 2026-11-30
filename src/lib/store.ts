import { create } from 'zustand';
import type { AppSettings, ProjectSummary, TaskCounts, TaskView } from '../../shared/types.ts';
import { DEFAULT_SETTINGS } from '../../shared/constants.ts';
import { api, openTaskStream, type SseEvent } from './api.ts';

export type Tone = 'ok' | 'warn' | 'err' | 'info';

export interface ToastItem {
  id: number;
  tone: Tone;
  message: string;
  title?: string;
}

export type VersionKind = 'shot' | 'node' | 'asset' | 'project' | 'chapter';

interface AppStore {
  booted: boolean;
  bootError: string | null;
  projects: ProjectSummary[];
  settings: AppSettings;
  tasks: TaskView[];
  counts: TaskCounts;
  toasts: ToastItem[];
  taskDrawer: boolean;
  taskFilter: string;
  cmdOpen: boolean;
  versions: Record<VersionKind, number>;
  init: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshTasks: () => Promise<void>;
  setSettings: (patch: Partial<AppSettings>) => Promise<void>;
  toast: (message: string, tone?: Tone, title?: string) => void;
  dismissToast: (id: number) => void;
  setTaskDrawer: (open: boolean, filter?: string) => void;
  setCmdOpen: (open: boolean) => void;
  bump: (kind: VersionKind) => void;
}

let initPromise: Promise<void> | null = null;
let toastSeq = 0;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let streamStarted = false;

function scheduleTaskRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void useApp.getState().refreshTasks();
  }, 350);
}

function handleEvent(event: SseEvent): void {
  const store = useApp.getState();
  switch (event.type) {
    case 'task':
      scheduleTaskRefresh();
      break;
    case 'shot':
      store.bump('shot');
      scheduleTaskRefresh();
      break;
    case 'node':
      store.bump('node');
      scheduleTaskRefresh();
      break;
    case 'asset':
      store.bump('asset');
      break;
    case 'project':
      store.bump('project');
      void store.refreshProjects();
      break;
    case 'toast':
      store.toast(event.message, event.tone);
      break;
  }
}

function deriveCounts(tasks: TaskView[]): TaskCounts {
  const counts: TaskCounts = { running: 0, queued: 0, failed: 0, done: 0 };
  for (const task of tasks) {
    if (task.status === 'running') counts.running++;
    else if (task.status === 'queued') counts.queued++;
    else if (task.status === 'failed' || task.status === 'interrupted') counts.failed++;
    else if (task.status === 'done') counts.done++;
  }
  return counts;
}

export const useApp = create<AppStore>()((set, get) => ({
  booted: false,
  bootError: null,
  projects: [],
  settings: { ...DEFAULT_SETTINGS },
  tasks: [],
  counts: { running: 0, queued: 0, failed: 0, done: 0 },
  toasts: [],
  taskDrawer: false,
  taskFilter: 'all',
  cmdOpen: false,
  versions: { shot: 0, node: 0, asset: 0, project: 0, chapter: 0 },

  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      try {
        const boot = await api.bootstrap();
        set({
          booted: true,
          bootError: null,
          projects: boot.projects,
          settings: { ...DEFAULT_SETTINGS, ...boot.settings },
          counts: boot.task_counts,
        });
        const tasks = await api.tasks.list({ limit: 120 });
        set({ tasks, counts: deriveCounts(tasks) });
        if (!streamStarted) {
          streamStarted = true;
          openTaskStream(handleEvent);
        }
      } catch (err) {
        set({ bootError: (err as Error).message, booted: false });
      }
    })();
    return initPromise;
  },

  refreshProjects: async () => {
    try {
      const projects = await api.projects.list();
      set({ projects });
    } catch {
      /* 保持旧数据 */
    }
  },

  refreshTasks: async () => {
    try {
      const tasks = await api.tasks.list({ limit: 200 });
      set({ tasks, counts: deriveCounts(tasks) });
    } catch {
      /* ignore */
    }
  },

  setSettings: async (patch) => {
    set({ settings: { ...get().settings, ...patch } });
    try {
      const settings = await api.settings.update(patch);
      set({ settings });
    } catch {
      get().toast('设置保存失败', 'err');
    }
  },

  toast: (message, tone = 'info', title) => {
    const id = ++toastSeq;
    set({ toasts: [...get().toasts, { id, tone, message, title }] });
    setTimeout(() => {
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    }, tone === 'err' ? 5200 : 3400);
  },

  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  setTaskDrawer: (open, filter) => set({ taskDrawer: open, taskFilter: filter ?? get().taskFilter }),

  setCmdOpen: (open) => set({ cmdOpen: open }),

  bump: (kind) => set({ versions: { ...get().versions, [kind]: get().versions[kind] + 1 } }),
}));

export function useToast(): (message: string, tone?: Tone, title?: string) => void {
  return useApp((s) => s.toast);
}
