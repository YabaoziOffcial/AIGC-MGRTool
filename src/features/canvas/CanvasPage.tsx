import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Boxes,
  ChevronDown,
  Download,
  Layers,
  LayoutDashboard,
  LayoutTemplate,
  Loader2,
  Mic,
  Maximize,
  Minus,
  MonitorUp,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Upload,
  Undo2,
  Redo2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentAction,
  Asset,
  Canvas,
  CanvasEdge,
  CanvasNode,
  NodeGroup,
  NodeType,
  NodeVersion,
  ProjectSummary,
  TaskView,
} from '../../../shared/types.ts';
import { ASPECT_RATIOS, CAMERA_MOVES, GEN_MODES, MODELS, NODE_TYPES, SHOT_STATUS_META } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { useHistory } from '../../lib/history.ts';
import { classNames, fileUrl, formatRelative, randomRequestId } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Drawer, Empty, Field, Modal, Progress, useConfirm } from '../../components/ui.tsx';
import { CanvasStage, type Viewport } from './CanvasStage.tsx';
import { AgentPanel } from './AgentPanel.tsx';
import { NodeAgentModal } from './NodeAgentModal.tsx';
import { WORKFLOW_TEMPLATES, type WorkflowTemplate } from './workflowTemplates.ts';
import { quoteFor } from '../storyboard/utils.ts';
import './canvas.css';

const GEN_TYPES: NodeType[] = ['image', 'video', 'upscale', 'inpaint', 'extract'];

function readData(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/** 简化 Sugiyama：按连线做最长路径分层，同层纵向排列。 */
function autoLayoutPositions(nodes: CanvasNode[], edges: CanvasEdge[]): { id: string; x: number; y: number }[] {
  const ids = new Set(nodes.map((n) => n.id));
  const adjacency = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const node of nodes) indegree.set(node.id, 0);
  for (const edge of edges) {
    if (!ids.has(edge.src_id) || !ids.has(edge.dst_id)) continue;
    const list = adjacency.get(edge.src_id) ?? [];
    list.push(edge.dst_id);
    adjacency.set(edge.src_id, list);
    indegree.set(edge.dst_id, (indegree.get(edge.dst_id) ?? 0) + 1);
  }
  const queue = nodes.filter((n) => (indegree.get(n.id) ?? 0) === 0).map((n) => n.id);
  const layer = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const ordered: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    ordered.push(id);
    for (const next of adjacency.get(id) ?? []) {
      layer.set(next, Math.max(layer.get(next) ?? 0, (layer.get(id) ?? 0) + 1));
      indegree.set(next, (indegree.get(next) ?? 0) - 1);
      if ((indegree.get(next) ?? 0) === 0) queue.push(next);
    }
  }
  for (const node of nodes) if (!ordered.includes(node.id)) ordered.push(node.id);

  const byLayer = new Map<number, CanvasNode[]>();
  for (const node of nodes) {
    const index = layer.get(node.id) ?? 0;
    const list = byLayer.get(index) ?? [];
    list.push(node);
    byLayer.set(index, list);
  }
  const startX = 80;
  const startY = 80;
  const gapX = 360;
  const gapY = 220;
  const positions: { id: string; x: number; y: number }[] = [];
  for (const [index, list] of [...byLayer.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.y - b.y || a.type.localeCompare(b.type) || a.id.localeCompare(b.id));
    list.forEach((node, row) => {
      positions.push({ id: node.id, x: Math.round(startX + index * gapX), y: Math.round(startY + row * gapY) });
    });
  }
  return positions;
}

/** 资源面板的分类筛选 */
const RES_CATEGORIES: { key: string; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'character', label: '角色' },
  { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' },
  { key: 'style', label: '风格' },
  { key: 'voice', label: '音色' },
  { key: 'other', label: '其他' },
];

export function CanvasPage({ project, query }: { project: ProjectSummary; query: URLSearchParams }) {
  const toast = useApp((s) => s.toast);
  const nodeVersion = useApp((s) => s.versions.node);
  const assetVersion = useApp((s) => s.versions.asset);
  const projectVersion = useApp((s) => s.versions.project);
  const tasks = useApp((s) => s.tasks);
  const { confirm, node: confirmNode } = useConfirm();

  const canvases = useAsync(() => api.canvases.list(project.id), [project.id, projectVersion, nodeVersion]);
  const [canvasId, setCanvasId] = useState<string | null>(query.get('canvas'));
  const [nodes, setNodes] = useState<CanvasNode[]>([]);
  const [edges, setEdges] = useState<CanvasEdge[]>([]);
  const [groups, setGroups] = useState<NodeGroup[]>([]);
  const [viewport, setViewport] = useState<Viewport>({ x: 80, y: 60, zoom: 0.8 });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [nodeAgentId, setNodeAgentId] = useState<string | null>(null);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(true);
  const [resourcesOpen, setResourcesOpen] = useState(true);
  const [agentOpen, setAgentOpen] = useState(true);
  const [splitTarget, setSplitTarget] = useState<{ node: CanvasNode; version: NodeVersion } | null>(null);
  const [resQuery, setResQuery] = useState('');
  const [resCategory, setResCategory] = useState<string>('all');
  const [batchOpen, setBatchOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [newCanvasOpen, setNewCanvasOpen] = useState(false);
  const [savingState, setSavingState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const history = useHistory(50);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const viewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clipboard = useRef<{ type: NodeType; title: string; data: Record<string, unknown>; w: number | null; h: number | null }[]>([]);
  const lastAgentNode = useRef<CanvasNode | null>(null);
  const nudgeRef = useRef<{
    ids: string[];
    base: { id: string; x: number; y: number }[];
    dx: number;
    dy: number;
    timer: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const canvasList = canvases.data ?? [];
  const activeCanvas = canvasList.find((c) => c.id === canvasId) ?? null;

  useEffect(() => {
    if (!canvases.data) return;
    if (canvasId && canvases.data.some((c) => c.id === canvasId)) return;
    const preferred = query.get('canvas');
    const next = canvases.data.find((c) => c.id === preferred) ?? canvases.data[0] ?? null;
    setCanvasId(next?.id ?? null);
  }, [canvases.data, canvasId, query]);

  const graph = useAsync(() => (canvasId ? api.canvases.graph(canvasId) : Promise.resolve(null)), [canvasId, nodeVersion, assetVersion]);

  useEffect(() => {
    if (!graph.data) return;
    setNodes(graph.data.nodes);
    setEdges(graph.data.edges);
    setGroups(graph.data.groups);
  }, [graph.data]);

  useEffect(() => {
    if (!graph.data) return;
    try {
      const parsed = JSON.parse(graph.data.canvas.viewport_json ?? 'null') as Viewport | null;
      if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.zoom)) setViewport(parsed);
    } catch {
      /* default */
    }
    // 只在切换画布时恢复视口，节点刷新不打断当前视角
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph.data?.canvas.id]);

  const assets = useAsync(() => api.assets.list(project.id), [project.id, assetVersion]);

  /** 资源面板里按分类 + 关键词过滤后的资产 */
  const resAssets = useMemo(() => {
    const list = assets.data ?? [];
    const q = resQuery.trim().toLowerCase();
    return list.filter((asset) => {
      if (resCategory !== 'all' && (asset.category ?? 'other') !== resCategory) return false;
      if (!q) return true;
      return (asset.name ?? '').toLowerCase().includes(q) || (asset.prompt ?? '').toLowerCase().includes(q);
    });
  }, [assets.data, resQuery, resCategory]);

  const liveTasks = useMemo(() => {
    const map = new Map<string, TaskView>();
    for (const task of tasks) if (task.target_type === 'node') map.set(task.target_id, task);
    return map;
  }, [tasks]);

  const mergedNodes = useMemo(
    () =>
      nodes.map((node) => {
        const live = liveTasks.get(node.id);
        const liveActive = live && (live.status === 'running' || live.status === 'queued') ? live : null;
        return { ...node, active_task: liveActive ?? node.active_task };
      }),
    [nodes, liveTasks],
  );

  const drawerNode = mergedNodes.find((n) => n.id === drawerId) ?? null;
  const selectedNodes = mergedNodes.filter((n) => selected.has(n.id));

  const markSaved = () => {
    setSavingState('saved');
    setTimeout(() => setSavingState('idle'), 1400);
  };

  useEffect(() => {
    history.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId]);

  const doUndo = async () => {
    try {
      const label = await history.undo();
      if (label) toast(`已撤销：${label}`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const doRedo = async () => {
    try {
      const label = await history.redo();
      if (label) toast(`已重做：${label}`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const persistViewport = (next: Viewport) => {
    setViewport(next);
    if (!canvasId) return;
    if (viewTimer.current) clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => {
      void api.canvases.update(canvasId, { viewport_json: JSON.stringify(next) }).catch(() => undefined);
    }, 500);
  };

  const refresh = () => {
    if (canvasId) graph.reload();
  };

  /* ── 拖拽落点 ── */
  const applyMoves = async (updates: { id: string; x: number; y: number }[]) => {
    setNodes((prev) => prev.map((n) => { const u = updates.find((item) => item.id === n.id); return u ? { ...n, x: u.x, y: u.y } : n; }));
    if (!canvasId) return;
    setSavingState('saving');
    try {
      await api.canvases.moveNodes(canvasId, updates);
      markSaved();
    } catch (err) {
      toast((err as Error).message, 'err');
      throw err;
    }
  };

  const moveNodes = async (updates: { id: string; x: number; y: number }[]) => {
    if (!canvasId || !updates.length) return;
    const before = nodes
      .filter((n) => updates.some((u) => u.id === n.id))
      .map((n) => ({ id: n.id, x: n.x, y: n.y }));
    if (!before.length) return;
    const after = updates.map((u) => ({ id: u.id, x: Math.round(u.x), y: Math.round(u.y) }));
    await applyMoves(after);
    history.push({
      label: '移动节点',
      undo: () => applyMoves(before),
      redo: () => applyMoves(after),
    });
  };

  const createNode = async (type: NodeType, x: number, y: number, data: Record<string, unknown> = {}) => {
    if (!canvasId) return null;
    const meta = NODE_TYPES.find((n) => n.type === type)!;
    try {
      const node = await api.canvases.createNode(canvasId, {
        type,
        x: Math.round(x),
        y: Math.round(y),
        w: meta.w,
        h: meta.h,
        title: meta.name,
        data_json: data,
      });
      setNodes((prev) => [...prev, node]);
      setSelected(new Set([node.id]));
      setPicker(null);
      history.push({
        label: `新建「${meta.name}」`,
        undo: async () => {
          await api.canvases.deleteNode(node.id);
          setNodes((prev) => prev.filter((n) => n.id !== node.id));
          setSelected((prev) => {
            const next = new Set(prev);
            next.delete(node.id);
            return next;
          });
        },
        redo: async () => {
          const created = await api.canvases.createNode(canvasId, {
            type,
            x: Math.round(x),
            y: Math.round(y),
            w: meta.w,
            h: meta.h,
            title: meta.name,
            data_json: data,
          });
          setNodes((prev) => [...prev, created]);
          setSelected(new Set([created.id]));
        },
      });
      toast(`已新建「${meta.name}」节点`, 'ok');
      return node;
    } catch (err) {
      toast((err as Error).message, 'err');
      return null;
    }
  };

  const centerViewport = () => {
    const el = document.querySelector('.canvas-stage');
    const rect = el?.getBoundingClientRect();
    return {
      x: ((rect?.width ?? 900) / 2 - viewport.x) / viewport.zoom,
      y: ((rect?.height ?? 600) / 2 - viewport.y) / viewport.zoom,
    };
  };

  const removeNode = async (node: CanvasNode) => {
    const ok = await confirm({
      title: `删除节点「${node.title ?? '未命名'}」？`,
      message: '与它相连的连线会一起删除；节点产物文件保留在项目 renders 目录。',
      confirmText: '删除节点',
      danger: true,
    });
    if (!ok) return;
    const snapshot = nodes.find((n) => n.id === node.id) ?? node;
    const incident = edges.filter((e) => e.src_id === node.id || e.dst_id === node.id);
    try {
      await api.canvases.deleteNode(node.id);
      setNodes((prev) => prev.filter((n) => n.id !== node.id));
      setEdges((prev) => prev.filter((e) => e.src_id !== node.id && e.dst_id !== node.id));
      setSelected((prev) => {
        const next = new Set(prev);
        next.delete(node.id);
        return next;
      });
      if (drawerId === node.id) setDrawerId(null);
      if (canvasId) {
        history.push({
          label: `删除「${node.title ?? '节点'}」`,
          undo: async () => {
            await api.canvases.restoreNode(canvasId, {
              node: snapshot,
              versions: snapshot.versions ?? [],
              edges: incident.map((e) => ({ src_id: e.src_id, dst_id: e.dst_id, src_port: e.src_port, dst_port: e.dst_port })),
            });
            refresh();
          },
          redo: async () => {
            await api.canvases.deleteNode(node.id);
            setNodes((prev) => prev.filter((n) => n.id !== node.id));
            setEdges((prev) => prev.filter((e) => e.src_id !== node.id && e.dst_id !== node.id));
          },
        });
      }
      toast('节点已删除，可用 ⌘Z 撤销', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const duplicateNode = async (node: CanvasNode) => {
    try {
      const copy = await api.canvases.duplicateNode(node.id);
      setNodes((prev) => [...prev, copy]);
      setSelected(new Set([copy.id]));
      history.push({
        label: '复制节点',
        undo: async () => {
          await api.canvases.deleteNode(copy.id);
          setNodes((prev) => prev.filter((n) => n.id !== copy.id));
        },
        redo: async () => {
          const again = await api.canvases.duplicateNode(node.id);
          setNodes((prev) => [...prev, again]);
          setSelected(new Set([again.id]));
        },
      });
      toast('已复制节点', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const connectNodes = async (srcId: string, dstId: string) => {
    if (!canvasId) return;
    const src = mergedNodes.find((n) => n.id === srcId);
    const dst = mergedNodes.find((n) => n.id === dstId);
    if (!src || !dst) return;
    const port = (() => {
      if (src.type === 'image' && dst.type === 'video') {
        const hasFirst = edges.some((e) => e.dst_id === dstId && e.dst_port === 'first_frame');
        return hasFirst ? 'last_frame' : 'first_frame';
      }
      if (src.type === 'image' && (dst.type === 'upscale' || dst.type === 'inpaint')) return 'image';
      if (src.type === 'video' && dst.type === 'extract') return 'video';
      return 'prompt';
    })();
    try {
      const result = await api.canvases.connect(canvasId, srcId, dstId, port);
      let activeEdgeId = result.edge.id;
      refresh();
      history.push({
        label: '连接节点',
        undo: async () => {
          await api.canvases.disconnect(activeEdgeId);
          refresh();
        },
        redo: async () => {
          const again = await api.canvases.connect(canvasId, srcId, dstId, port);
          activeEdgeId = again.edge.id;
          refresh();
        },
      });
      toast(port === 'prompt' ? '已连接为提示词输入' : port === 'first_frame' ? '已设为首帧' : '已连接', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const deleteEdge = async (edgeId: string) => {
    if (!canvasId) return;
    const edge = edges.find((e) => e.id === edgeId);
    try {
      await api.canvases.disconnect(edgeId);
      setEdges((prev) => prev.filter((e) => e.id !== edgeId));
      if (edge) {
        let activeEdgeId = edgeId;
        history.push({
          label: '断开连线',
          undo: async () => {
            const again = await api.canvases.connect(canvasId, edge.src_id, edge.dst_id, edge.dst_port);
            activeEdgeId = again.edge.id;
            refresh();
          },
          redo: async () => {
            await api.canvases.disconnect(activeEdgeId);
            refresh();
          },
        });
      }
      toast('连线已断开', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const createGroup = async () => {
    if (!canvasId || !selected.size) return;
    const nodeIds = [...selected];
    const name = `分组 ${groups.length + 1}`;
    try {
      const result = await api.canvases.createGroup(canvasId, { node_ids: nodeIds, name });
      let activeGroupId = result.group.id;
      setGroups((prev) => [...prev, result.group]);
      setNodes((prev) => prev.map((n) => (result.node_ids.includes(n.id) ? { ...n, group_id: result.group.id } : n)));
      history.push({
        label: '创建分组',
        undo: async () => {
          await api.canvases.deleteGroup(activeGroupId);
          setGroups((prev) => prev.filter((g) => g.id !== activeGroupId));
          setNodes((prev) => prev.map((n) => (n.group_id === activeGroupId ? { ...n, group_id: null } : n)));
        },
        redo: async () => {
          const again = await api.canvases.createGroup(canvasId, { node_ids: result.node_ids, name: result.group.name ?? undefined });
          activeGroupId = again.group.id;
          setGroups((prev) => [...prev, again.group]);
          setNodes((prev) => prev.map((n) => (again.node_ids.includes(n.id) ? { ...n, group_id: again.group.id } : n)));
        },
      });
      toast(`已创建「${result.group.name}」`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const toggleGroup = async (group: NodeGroup) => {
    const next = !group.collapsed;
    try {
      const updated = await api.canvases.updateGroup(group.id, { collapsed: next });
      setGroups((prev) => prev.map((g) => (g.id === group.id ? updated : g)));
      if (next) {
        setSelected((prev) => {
          const memberIds = new Set(nodes.filter((n) => n.group_id === group.id).map((n) => n.id));
          const copy = new Set(prev);
          for (const id of memberIds) copy.delete(id);
          return copy;
        });
      }
      history.push({
        label: next ? '折叠分组' : '展开分组',
        undo: async () => {
          const back = await api.canvases.updateGroup(group.id, { collapsed: !next });
          setGroups((prev) => prev.map((g) => (g.id === group.id ? back : g)));
        },
        redo: async () => {
          const again = await api.canvases.updateGroup(group.id, { collapsed: next });
          setGroups((prev) => prev.map((g) => (g.id === group.id ? again : g)));
        },
      });
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const renameGroup = async (group: NodeGroup, name: string) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === group.name) return;
    try {
      const updated = await api.canvases.updateGroup(group.id, { name: trimmed });
      setGroups((prev) => prev.map((g) => (g.id === group.id ? updated : g)));
      history.push({
        label: '重命名分组',
        undo: async () => {
          const back = await api.canvases.updateGroup(group.id, { name: group.name ?? undefined });
          setGroups((prev) => prev.map((g) => (g.id === group.id ? back : g)));
        },
        redo: async () => {
          const again = await api.canvases.updateGroup(group.id, { name: trimmed });
          setGroups((prev) => prev.map((g) => (g.id === group.id ? again : g)));
        },
      });
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const ungroup = async (group: NodeGroup) => {
    if (!canvasId) return;
    const memberIds = nodes.filter((n) => n.group_id === group.id).map((n) => n.id);
    try {
      await api.canvases.deleteGroup(group.id);
      setGroups((prev) => prev.filter((g) => g.id !== group.id));
      setNodes((prev) => prev.map((n) => (n.group_id === group.id ? { ...n, group_id: null } : n)));
      let activeGroupId = group.id;
      history.push({
        label: '取消分组',
        undo: async () => {
          const again = await api.canvases.createGroup(canvasId, { node_ids: memberIds, name: group.name ?? undefined, color: group.color ?? undefined });
          activeGroupId = again.group.id;
          setGroups((prev) => [...prev, again.group]);
          setNodes((prev) => prev.map((n) => (again.node_ids.includes(n.id) ? { ...n, group_id: again.group.id } : n)));
        },
        redo: async () => {
          await api.canvases.deleteGroup(activeGroupId);
          setGroups((prev) => prev.filter((g) => g.id !== activeGroupId));
          setNodes((prev) => prev.map((n) => (n.group_id === activeGroupId ? { ...n, group_id: null } : n)));
        },
      });
      toast('已取消分组，节点保留', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const autoLayout = async () => {
    if (!canvasId || !mergedNodes.length) return;
    const before = mergedNodes.map((n) => ({ id: n.id, x: n.x, y: n.y }));
    const after = autoLayoutPositions(mergedNodes, edges);
    try {
      await applyMoves(after);
      history.push({ label: '自动排版', undo: () => applyMoves(before), redo: () => applyMoves(after) });
      const stage = document.querySelector('.canvas-stage')?.getBoundingClientRect();
      const width = stage?.width ?? 1000;
      const height = stage?.height ?? 700;
      const minX = Math.min(...after.map((p) => p.x));
      const minY = Math.min(...after.map((p) => p.y));
      const sizeById = new Map(mergedNodes.map((n) => [n.id, { w: n.w ?? 260, h: n.h ?? 180 }]));
      const maxX = Math.max(...after.map((p) => p.x + (sizeById.get(p.id)?.w ?? 260)));
      const maxY = Math.max(...after.map((p) => p.y + (sizeById.get(p.id)?.h ?? 180)));
      const zoom = Math.min(1, Math.max(0.2, Math.min((width - 120) / Math.max(1, maxX - minX), (height - 120) / Math.max(1, maxY - minY))));
      persistViewport({
        zoom,
        x: width / 2 - ((minX + maxX) / 2) * zoom,
        y: height / 2 - ((minY + maxY) / 2) * zoom,
      });
      toast('已按连线分层排版', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const applyWorkflowTemplate = async (template: WorkflowTemplate, record = true) => {
    if (!canvasId) return;
    const anchor = centerViewport();
    const offsetX = mergedNodes.length ? Math.max(...mergedNodes.map((node) => node.x + (node.w ?? 260))) + 160 : anchor.x - 560;
    const offsetY = mergedNodes.length ? Math.min(...mergedNodes.map((node) => node.y)) : anchor.y - 120;
    const created: Record<string, CanvasNode> = {};
    try {
      for (const spec of template.nodes) {
        const data: Record<string, unknown> = {};
        if (spec.type === 'text') {
          data.prompt = spec.prompt ?? '';
          data.text = spec.prompt ?? '';
        } else if (spec.type === 'note') {
          data.text = spec.prompt ?? '';
        } else if (spec.type === 'image') {
          data.prompt = spec.prompt ?? '';
          data.mode = 'generate';
          data.ratio = project.aspect_ratio;
          if (spec.count) data.count = spec.count;
        } else if (spec.type === 'video') {
          data.prompt = spec.prompt ?? '';
          data.mode = 'generate';
          data.ratio = project.aspect_ratio;
          data.duration_sec = spec.duration ?? 5;
        } else if (spec.type === 'upscale') {
          data.prompt = spec.prompt ?? '';
          data.upscale = spec.upscale ?? 2;
        } else {
          data.prompt = spec.prompt ?? '';
        }
        const node = await api.canvases.createNode(canvasId, {
          type: spec.type,
          x: Math.round(offsetX + spec.x),
          y: Math.round(offsetY + spec.y),
          title: spec.title,
          data_json: data,
        });
        created[spec.key] = node;
      }
      for (const edge of template.edges) {
        const src = created[edge.from];
        const dst = created[edge.to];
        if (src && dst) await api.canvases.connect(canvasId, src.id, dst.id, edge.port);
      }
      refresh();
      setSelected(new Set(Object.values(created).map((node) => node.id)));
      const stage = document.querySelector('.canvas-stage')?.getBoundingClientRect();
      const width = stage?.width ?? 1000;
      const height = stage?.height ?? 700;
      const boxes = template.nodes.map((spec) => {
        const meta = NODE_TYPES.find((item) => item.type === spec.type);
        return { x: offsetX + spec.x, y: offsetY + spec.y, w: meta?.w ?? 260, h: meta?.h ?? 200 };
      });
      const minX = Math.min(...boxes.map((box) => box.x));
      const minY = Math.min(...boxes.map((box) => box.y));
      const maxX = Math.max(...boxes.map((box) => box.x + box.w));
      const maxY = Math.max(...boxes.map((box) => box.y + box.h));
      const zoom = Math.min(1, Math.max(0.35, Math.min((width - 120) / Math.max(1, maxX - minX), (height - 140) / Math.max(1, maxY - minY))));
      persistViewport({ zoom, x: width / 2 - ((minX + maxX) / 2) * zoom, y: height / 2 - ((minY + maxY) / 2) * zoom });
      if (record) {
        history.push({
          label: `应用模板「${template.name}」`,
          undo: async () => {
            for (const node of Object.values(created)) {
              try {
                await api.canvases.deleteNode(node.id);
              } catch {
                /* 节点可能已删除 */
              }
            }
            setSelected(new Set());
            refresh();
          },
          redo: () => applyWorkflowTemplate(template, false),
        });
      }
      setTemplateOpen(false);
      toast(`已铺好「${template.name}」，先改提示词再批量执行`, 'ok');
    } catch (err) {
      refresh();
      toast((err as Error).message, 'err');
    }
  };

  const generateNode = async (node: CanvasNode) => {
    const data = readData(node.data_json);
    try {
      const result = await api.canvases.generate(node.id, {
        client_request_id: randomRequestId(),
        prompt: typeof data.prompt === 'string' ? data.prompt : undefined,
        count: Number(data.count ?? 1),
      });
      const n = result.tasks?.length ?? 1;
      toast(n > 1 ? `已提交 ${n} 张，生成后自动成组` : '已提交生成，进度可在节点上查看', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const syncAsset = async (node: CanvasNode) => {
    try {
      const result = await api.canvases.syncAsset(node.id);
      toast(result.duplicate ? '该产物已在资产库' : '已同步到资产库', 'ok');
      useApp.getState().bump('asset');
      refresh();
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const applyNodePatch = async (nodeId: string, patch: Record<string, unknown>) => {
    const updated = await api.canvases.updateNode(nodeId, patch);
    setNodes((prev) => prev.map((n) => (n.id === nodeId ? updated : n)));
    markSaved();
    return updated;
  };

  const updateNode = async (nodeId: string, patch: Record<string, unknown>, record = true) => {
    const current = nodes.find((n) => n.id === nodeId);
    const before: Record<string, unknown> = {};
    for (const key of Object.keys(patch)) {
      if (key === 'ref_ids') continue;
      before[key] = current ? (current as unknown as Record<string, unknown>)[key] : null;
    }
    try {
      const updated = await applyNodePatch(nodeId, patch);
      if (record && Object.keys(before).length && current) {
        history.push({
          label: '编辑节点',
          undo: () => applyNodePatch(nodeId, before),
          redo: () => applyNodePatch(nodeId, patch),
        });
      }
      return updated;
    } catch (err) {
      toast((err as Error).message, 'err');
      return null;
    }
  };

  const updateNodeData = async (node: CanvasNode, patch: Record<string, unknown>) => {
    const next = { ...readData(node.data_json), ...patch };
    return updateNode(node.id, { data_json: next });
  };

  const selectVersion = async (node: CanvasNode, versionId: string) => {
    const beforeId = node.selected_version?.id ?? node.versions?.find((v) => v.selected === 1)?.id ?? null;
    try {
      const updated = await api.canvases.selectVersion(node.id, versionId);
      setNodes((prev) => prev.map((n) => (n.id === node.id ? updated : n)));
      if (beforeId && beforeId !== versionId) {
        history.push({
          label: '切换节点版本',
          undo: async () => {
            const prev = await api.canvases.selectVersion(node.id, beforeId);
            setNodes((items) => items.map((n) => (n.id === node.id ? prev : n)));
          },
          redo: async () => {
            const next = await api.canvases.selectVersion(node.id, versionId);
            setNodes((items) => items.map((n) => (n.id === node.id ? next : n)));
          },
        });
      }
      toast('已切换当前版本', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const fitView = () => {
    if (!mergedNodes.length) {
      persistViewport({ x: 80, y: 60, zoom: 0.8 });
      return;
    }
    const stage = document.querySelector('.canvas-stage')?.getBoundingClientRect();
    const width = stage?.width ?? 1000;
    const height = stage?.height ?? 700;
    const minX = Math.min(...mergedNodes.map((n) => n.x));
    const minY = Math.min(...mergedNodes.map((n) => n.y));
    const maxX = Math.max(...mergedNodes.map((n) => n.x + (n.w ?? 260)));
    const maxY = Math.max(...mergedNodes.map((n) => n.y + (n.h ?? 240)));
    const pad = 60;
    const zoom = Math.min(1.2, Math.max(0.2, Math.min((width - pad * 2) / (maxX - minX), (height - pad * 2) / (maxY - minY))));
    persistViewport({ zoom, x: (width - (maxX - minX) * zoom) / 2 - minX * zoom, y: (height - (maxY - minY) * zoom) / 2 - minY * zoom });
  };

  const zoomBy = (factor: number) => {
    const stage = document.querySelector('.canvas-stage')?.getBoundingClientRect();
    const cx = stage?.width ?? 900;
    const cy = stage?.height ?? 600;
    const wx = (cx / 2 - viewport.x) / viewport.zoom;
    const wy = (cy / 2 - viewport.y) / viewport.zoom;
    const zoom = Math.min(2.4, Math.max(0.18, viewport.zoom * factor));
    persistViewport({ zoom, x: cx / 2 - wx * zoom, y: cy / 2 - wy * zoom });
  };

  const createCanvas = async (name: string) => {
    try {
      const canvas = await api.canvases.create(project.id, name);
      await canvases.reload();
      setCanvasId(canvas.id);
      setNewCanvasOpen(false);
      toast('画布已创建', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const renameCanvas = async (name: string) => {
    if (!activeCanvas) return;
    try {
      await api.canvases.update(activeCanvas.id, { name });
      await canvases.reload();
      setRenameOpen(false);
      toast('画布已重命名', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const deleteCanvas = async () => {
    if (!activeCanvas) return;
    const ok = await confirm({
      title: `删除画布「${activeCanvas.name}」？`,
      message: '画布上的节点与连线会一起删除，节点产物文件仍保留在项目目录中。',
      confirmText: '删除画布',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.canvases.remove(activeCanvas.id);
      setCanvasId(null);
      await canvases.reload();
      toast('画布已删除', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const importFiles = async (files: File[], x: number, y: number) => {
    for (const file of files) {
      try {
        const asset = await api.assets.upload(project.id, file, { kind: file.type.startsWith('video') ? 'video' : 'image' });
        await createNode(asset.kind === 'video' ? 'video' : 'image', x, y, { asset_id: asset.id, mode: 'upload', prompt: asset.prompt ?? '' });
        useApp.getState().bump('asset');
        toast(`已导入 ${file.name}`, 'ok');
      } catch (err) {
        toast((err as Error).message, 'err');
      }
      y += 40;
    }
  };

  const dropAsset = async (assetId: string, x: number, y: number) => {
    const asset = assets.data?.find((a) => a.id === assetId);
    if (!asset) return;
    await createNode(asset.kind === 'video' ? 'video' : 'image', x, y, {
      asset_id: asset.id,
      // 记血缘：这个节点的产物若入库，parent_asset_id 指向源资产
      source_asset_id: asset.id,
      mode: 'upload',
      prompt: asset.prompt ?? '',
      ratio: '16:9',
    });
  };

  /** 批量入库：把画布上（有选中则只处理选中）的节点产物一次性同步到资产库 */
  const syncAllAssets = async () => {
    if (!canvasId) return;
    const ids = selected.size ? [...selected] : undefined;
    try {
      const result = await api.canvases.syncAssets(canvasId, ids);
      useApp.getState().bump('asset');
      refresh();
      const parts = [`新增 ${result.created.length} 个`];
      if (result.duplicated) parts.push(`已存在 ${result.duplicated} 个`);
      if (result.skipped.length) parts.push(`跳过 ${result.skipped.length} 个`);
      toast(`入库完成：${parts.join(' · ')}`, result.created.length ? 'ok' : 'warn');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  /** 按标题 / id 找节点：找不到就退回当前选中或最近用的节点 */
  const resolveAgentNode = (title?: string, id?: string): CanvasNode | null => {
    if (id) {
      const byId = mergedNodes.find((node) => node.id === id);
      if (byId) return byId;
    }
    if (title) {
      const exact = mergedNodes.find((node) => (node.title ?? '') === title);
      if (exact) return exact;
      const fuzzy = mergedNodes.find((node) => (node.title ?? '').includes(title) || title.includes(node.title ?? '\u0000'));
      if (fuzzy) return fuzzy;
    }
    const selectedNode = mergedNodes.find((node) => selected.has(node.id));
    return selectedNode ?? lastAgentNode.current ?? null;
  };

  /** 执行 Agent 拿到的动作（用画布现有 API 落地） */
  const runAgentAction = async (action: AgentAction) => {
    const center = centerViewport();
    if (action.type === 'create_node') {
      const created = await createNode(action.node_type, center.x, center.y, {
        prompt: action.prompt ?? '',
        mode: 'generate',
        ...(action.count ? { count: action.count } : {}),
      });
      if (created) {
        if (action.title) await applyNodePatch(created.id, { title: action.title.slice(0, 40) });
        lastAgentNode.current = { ...created, title: action.title ?? created.title };
      }
      return created;
    }
    if (action.type === 'generate') {
      const target =
        (action.node_id ? mergedNodes.find((node) => node.id === action.node_id) : undefined) ??
        (action.node_title ? mergedNodes.find((node) => (node.title ?? '') === action.node_title) : undefined) ??
        lastAgentNode.current ??
        [...mergedNodes].reverse().find((node) => node.type === 'image' || node.type === 'video');
      if (!target) {
        toast('没找到要生成的节点', 'err');
        return null;
      }
      let targetNode = target;
      if (action.count) {
        const nextData = { ...readData(target.data_json), count: action.count };
        const updated = await applyNodePatch(target.id, { data_json: nextData });
        if (updated) targetNode = updated;
      }
      await generateNode(targetNode);
      return target;
    }
    if (action.type === 'sync_assets') {
      await syncAllAssets();
      return null;
    }
    if (action.type === 'auto_layout') {
      await autoLayout();
      return null;
    }
    if (action.type === 'open_node') {
      const target = resolveAgentNode(action.node_title, action.node_id);
      if (target) setDrawerId(target.id);
      else toast('没有找到这个节点', 'err');
      return target ?? null;
    }
    if (action.type === 'update_prompt') {
      const target = resolveAgentNode(action.node_title, action.node_id);
      if (!target) {
        toast('没有找到要改的节点', 'err');
        return null;
      }
      const next = { ...readData(target.data_json), prompt: action.prompt };
      await applyNodePatch(target.id, { data_json: next });
      lastAgentNode.current = target;
      return target;
    }
    if (action.type === 'connect') {
      const from = resolveAgentNode(action.from_title, undefined);
      const to = resolveAgentNode(action.to_title, undefined);
      if (!from || !to) {
        toast('连线失败：没找到起点或终点节点', 'err');
        return null;
      }
      try {
        await api.canvases.connect(canvasId ?? '', from.id, to.id, action.port ?? 'prompt');
        toast(`已连接「${from.title ?? '节点'}」→「${to.title ?? '节点'}」`, 'ok');
        refresh();
      } catch (err) {
        toast((err as Error).message, 'err');
      }
      return null;
    }
    if (action.type === 'delete_node') {
      const target = resolveAgentNode(action.node_title, action.node_id);
      if (!target) {
        toast('没有找到要删除的节点', 'err');
        return null;
      }
      try {
        await api.canvases.deleteNode(target.id);
        setNodes((prev) => prev.filter((node) => node.id !== target.id));
        setEdges((prev) => prev.filter((edge) => edge.src_id !== target.id && edge.dst_id !== target.id));
        toast(`已删除「${target.title ?? '节点'}」`, 'ok');
        refresh();
      } catch (err) {
        toast((err as Error).message, 'err');
      }
      return null;
    }
    return null;
  };

  /** 组内单图操作：超分 / 宫格切分 / 局部重绘 */
  const handleItemAction = async (node: CanvasNode, version: NodeVersion, action: 'upscale' | 'split' | 'inpaint') => {
    if (action === 'split') {
      setSplitTarget({ node, version });
      return;
    }
    // 超分 / 重绘都走「上游图片」端口，先把这张设为当前，下游才会读到它
    await selectVersion(node, version.id);
    const type: NodeType = action === 'upscale' ? 'upscale' : 'inpaint';
    const created = await createNode(type, node.x + (node.w ?? 264) + 70, node.y, {
      prompt: action === 'inpaint' ? String(readData(node.data_json).prompt ?? '') : '',
    });
    if (!created) return;
    try {
      await api.canvases.connect(canvasId ?? '', node.id, created.id, 'image');
      refresh();
      toast(action === 'upscale' ? '已建高清节点，设好倍数后点生成' : '已建重绘节点，写清重绘内容后生成', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const nudgeSelected = (dx: number, dy: number) => {
    const ids = [...selected];
    if (!ids.length) return;
    if (!nudgeRef.current || nudgeRef.current.ids.join(',') !== ids.join(',')) {
      const base = mergedNodes.filter((n) => selected.has(n.id)).map((n) => ({ id: n.id, x: n.x, y: n.y }));
      nudgeRef.current = { ids, base, dx: 0, dy: 0, timer: null };
    }
    const n = nudgeRef.current;
    n.dx += dx;
    n.dy += dy;
    setNodes((prev) =>
      prev.map((node) => {
        const base = n.base.find((b) => b.id === node.id);
        return base ? { ...node, x: base.x + n.dx, y: base.y + n.dy } : node;
      }),
    );
    if (n.timer) clearTimeout(n.timer);
    n.timer = setTimeout(() => {
      const before = n.base;
      const after = n.base.map((b) => ({ id: b.id, x: b.x + n.dx, y: b.y + n.dy }));
      nudgeRef.current = null;
      if (before.every((b, i) => b.x === after[i].x && b.y === after[i].y)) return;
      void applyMoves(after)
        .then(() => history.push({ label: '移动节点', undo: () => applyMoves(before), redo: () => applyMoves(after) }))
        .catch(() => undefined);
    }, 450);
  };

  /* 画布键盘操作 */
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
      if (mod && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        void createGroup();
        return;
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelected(new Set(mergedNodes.map((n) => n.id)));
      } else if (e.key === 'Escape') {
        setSelected(new Set());
        setPicker(null);
        setDrawerId(null);
      } else if (mod && e.key === '0') {
        e.preventDefault();
        fitView();
      } else if (mod && e.key === '1') {
        e.preventDefault();
        persistViewport({ ...viewport, zoom: 1 });
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedNodes.length) {
          e.preventDefault();
          void (async () => {
            const snapshots = selectedNodes.map((node) => ({ node, versions: node.versions ?? [] }));
            const seen = new Set<string>();
            const edgeSnapshots = edges
              .filter((ed) => selected.has(ed.src_id) || selected.has(ed.dst_id))
              .filter((ed) => {
                if (seen.has(ed.id)) return false;
                seen.add(ed.id);
                return true;
              });
            for (const node of selectedNodes) {
              try {
                await api.canvases.deleteNode(node.id);
              } catch {
                /* continue */
              }
            }
            setNodes((prev) => prev.filter((n) => !selected.has(n.id)));
            setEdges((prev) => prev.filter((ed) => !selected.has(ed.src_id) && !selected.has(ed.dst_id)));
            setSelected(new Set());
            if (canvasId) {
              history.push({
                label: `删除 ${snapshots.length} 个节点`,
                undo: async () => {
                  for (const item of snapshots) {
                    await api.canvases.restoreNode(canvasId, { node: item.node, versions: item.versions, edges: [] });
                  }
                  if (snapshots[0]) {
                    await api.canvases.restoreNode(canvasId, {
                      node: snapshots[0].node,
                      versions: [],
                      edges: edgeSnapshots.map((ed) => ({ src_id: ed.src_id, dst_id: ed.dst_id, src_port: ed.src_port, dst_port: ed.dst_port })),
                    });
                  }
                  refresh();
                },
                redo: async () => {
                  for (const item of snapshots) {
                    try {
                      await api.canvases.deleteNode(item.node.id);
                    } catch {
                      /* continue */
                    }
                  }
                  refresh();
                },
              });
            }
            toast('已删除选中节点，可用 ⌘Z 撤销', 'ok');
          })();
        }
      } else if (mod && e.key.toLowerCase() === 'c') {
        clipboard.current = selectedNodes.map((n) => ({ type: n.type, title: n.title ?? '', data: readData(n.data_json), w: n.w, h: n.h }));
      } else if (mod && e.key.toLowerCase() === 'v' && clipboard.current.length) {
        e.preventDefault();
        const center = centerViewport();
        void (async () => {
          for (const item of clipboard.current) {
            await createNode(item.type, center.x + Math.random() * 30, center.y + Math.random() * 30, item.data);
          }
        })();
      } else if (mod && e.key.toLowerCase() === 'd' && selectedNodes.length === 1) {
        e.preventDefault();
        void duplicateNode(selectedNodes[0]);
      } else if (e.key.startsWith('Arrow') && selectedNodes.length) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        nudgeSelected(dx, dy);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mergedNodes, selected, selectedNodes, viewport]);

  /* 粘贴图片 */
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const items = [...(e.clipboardData?.items ?? [])];
      const image = items.find((item) => item.type.startsWith('image/'));
      if (!image || !canvasId) return;
      const file = image.getAsFile();
      if (!file) return;
      e.preventDefault();
      const center = centerViewport();
      await importFiles([file], center.x, center.y);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [canvasId, viewport, project.id]);


  const generativeNodes = mergedNodes.filter((n) => GEN_TYPES.includes(n.type));

  if (!canvases.loading && !canvasList.length) {
    return (
      <div className="page">
        <Empty
          icon={Boxes}
          title="还没有画布"
          description="画布用来试拍、发散创意，满意的产物可以一键同步到资产库给分镜用。"
          action={<button className="btn primary" onClick={() => setNewCanvasOpen(true)}><Plus size={14} /> 新建画布</button>}
        />
        <NewCanvasModal open={newCanvasOpen} onClose={() => setNewCanvasOpen(false)} onSubmit={createCanvas} />
      </div>
    );
  }

  return (
    <div className="page wide canvas-page">
      <div className="cv-top">
        <div className="cv-select">
          <Boxes size={14} style={{ color: 'var(--accent)' }} />
          <select
            value={canvasId ?? ''}
            onChange={(e) => setCanvasId(e.target.value)}
            className="cv-select-input"
          >
            {canvasList.map((canvas) => (
              <option key={canvas.id} value={canvas.id}>{canvas.name}</option>
            ))}
          </select>
          <ChevronDown size={13} className="cv-select-caret" />
          <button className="icon-btn" title="重命名画布" onClick={() => setRenameOpen(true)}><Wand2 size={13} /></button>
          <button className="icon-btn" title="新建画布" onClick={() => setNewCanvasOpen(true)}><Plus size={14} /></button>
          <button className="icon-btn danger" title="删除画布" onClick={deleteCanvas}><Trash2 size={13} /></button>
        </div>
        <div className="spacer" />
        <span className="cv-save dim">
          {savingState === 'saving' ? <><Loader2 size={12} className="spin" /> 保存中…</> : savingState === 'saved' ? <><Save size={12} /> 已保存</> : <><Save size={12} /> 自动保存</>}
        </span>
        <button className="icon-btn" disabled={!history.canUndo} title={history.undoLabel ? `撤销：${history.undoLabel}（⌘Z）` : '撤销（⌘Z）'} onClick={() => void doUndo()}>
          <Undo2 size={15} />
        </button>
        <button className="icon-btn" disabled={!history.canRedo} title={history.redoLabel ? `重做：${history.redoLabel}（⌘⇧Z）` : '重做（⌘⇧Z）'} onClick={() => void doRedo()}>
          <Redo2 size={15} />
        </button>
        <button className="icon-btn" disabled={!mergedNodes.length} title="自动排版（按连线分层）" onClick={() => void autoLayout()}>
          <LayoutDashboard size={15} />
        </button>
        <button className="btn sm ghost" onClick={() => setTemplateOpen(true)} title="工作流模板：一键铺漫剧生产线">
          <LayoutTemplate size={13} /> 模板
        </button>
        <button className="icon-btn" disabled={!selected.size} title="分组选中节点（⌘G）" onClick={() => void createGroup()}>
          <Boxes size={15} />
        </button>
        <button className={classNames('icon-btn', paletteOpen && 'active')} title="节点面板" onClick={() => setPaletteOpen((v) => !v)}>
          {paletteOpen ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
        </button>
        <button
          className="btn sm"
          onClick={() => setBatchOpen(true)}
          disabled={!generativeNodes.length}
          title="批量执行选中 / 全部可生成节点"
        >
          <Zap size={13} /> 批量执行
        </button>
        <button className={classNames('icon-btn', resourcesOpen && 'active')} title="资源面板" onClick={() => setResourcesOpen((v) => !v)}>
          {resourcesOpen ? <PanelRightClose size={15} /> : <PanelRightOpen size={15} />}
        </button>
        <button className={classNames('icon-btn', agentOpen && 'active')} title="画布助手" onClick={() => setAgentOpen((v) => !v)}>
          <Bot size={15} />
        </button>
      </div>

      <div className="cv-body">
        {paletteOpen ? (
          <aside className="cv-palette">
            <div className="cv-panel-head">
              <span>节点</span>
              <span className="dim">双击空白也可新建</span>
            </div>
            <div className="cv-palette-list">
              {NODE_TYPES.map((meta) => (
                <button
                  key={meta.type}
                  className="cv-palette-item"
                  onClick={() => {
                    const center = centerViewport();
                    void createNode(meta.type, center.x, center.y);
                  }}
                  title={meta.description}
                >
                  <span className="cv-palette-icon" style={{ color: meta.accent, background: `${meta.accent}18` }}>
                    <span style={{ fontSize: 10, fontWeight: 700 }}>{meta.name.slice(0, 1)}</span>
                  </span>
                  <span className="cv-palette-text">
                    <b>{meta.name}</b>
                    <span>{meta.description}</span>
                  </span>
                  {meta.shortcut ? <span className="kbd">{meta.shortcut}</span> : null}
                </button>
              ))}
            </div>
            <div className="cv-palette-tip">
              空格 + 拖拽平移 · 滚轮缩放<br />Ctrl+V 粘贴图片 · Del 删除节点<br />双击节点打开详情
            </div>
          </aside>
        ) : null}

        <div className="cv-stage-wrap">
          <CanvasStage
            projectId={project.id}
            nodes={mergedNodes}
            edges={edges}
            groups={groups}
            viewport={viewport}
            selected={selected}
            onViewport={persistViewport}
            onSelect={setSelected}
            onOpenNode={(node) => setNodeAgentId(node.id)}
            onSelectVersion={(node, versionId) => void selectVersion(node, versionId)}
            onItemAction={(node, version, action) => void handleItemAction(node, version, action)}
            onMoveNodes={moveNodes}
            onCreateAt={(x, y) => setPicker({ x, y })}
            onConnect={connectNodes}
            onDeleteEdge={deleteEdge}
            onDropAsset={dropAsset}
            onDropFiles={importFiles}
            onToggleGroup={(group) => void toggleGroup(group)}
            onRenameGroup={(group, name) => void renameGroup(group, name)}
            onUngroup={(group) => void ungroup(group)}
            actions={{
              rerun: (node) => void generateNode(node),
              duplicate: (node) => void duplicateNode(node),
              remove: (node) => void removeNode(node),
              syncAsset: (node) => void syncAsset(node),
              selectVersion: (node) => setDrawerId(node.id),
              open: (node) => setDrawerId(node.id),
            }}
          />
          <div className="cv-toolbar">
            <button className="cv-tool" disabled={!history.canUndo} title="撤销" onClick={() => void doUndo()}>
              <Undo2 size={14} />
            </button>
            <button className="cv-tool" disabled={!history.canRedo} title="重做" onClick={() => void doRedo()}>
              <Redo2 size={14} />
            </button>
            <span className="cv-tool-sep" />
            <button className="cv-tool" title="缩小" onClick={() => zoomBy(1 / 1.15)}>
              <Minus size={14} />
            </button>
            <span className="cv-zoom mono">{Math.round(viewport.zoom * 100)}%</span>
            <button className="cv-tool" title="放大" onClick={() => zoomBy(1.15)}>
              <Plus size={14} />
            </button>
            <span className="cv-tool-sep" />
            <button className="cv-tool wide" onClick={fitView} title="适应视图">
              <Maximize size={12} /> 适应
            </button>
          </div>
          <div className="cv-selection-bar">
            {selected.size ? <span className="badge run">{selected.size} 个节点</span> : <span className="dim">拖拽框选 · Shift 加选</span>}
            {selected.size ? (
              <>
                <button className="btn sm ghost" onClick={() => setBatchOpen(true)}><Zap size={12} /> 执行选中</button>
                <button className="btn sm ghost" onClick={() => setSelected(new Set())}>取消</button>
              </>
            ) : null}
          </div>
          <Minimap nodes={mergedNodes} viewport={viewport} stage=".canvas-stage" onJump={(next) => persistViewport(next)} />
        </div>

        {resourcesOpen ? (
          <aside className="cv-resources">
            <div className="cv-panel-head">
              <span>资源</span>
              <span className="dim">拖到画布即引用</span>
            </div>
            <div className="cv-res-search">
              <input
                className="input"
                placeholder="搜索名称 / 提示词"
                value={resQuery}
                onChange={(e) => setResQuery(e.target.value)}
              />
            </div>
            <div className="cv-res-filters">
              {RES_CATEGORIES.map((item) => (
                <button
                  key={item.key}
                  className={classNames('chip', resCategory === item.key && 'active')}
                  onClick={() => setResCategory(item.key)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <div className="cv-res-tabs">
              <span className="badge run">
                {resAssets.length}
                {resAssets.length === (assets.data?.length ?? 0) ? '' : ` / ${assets.data?.length ?? 0}`} 个资产
              </span>
              <button className="btn sm ghost" onClick={() => void syncAllAssets()} title="把画布节点产物批量同步到资产库">
                <Layers size={12} /> {selected.size ? '入库选中' : '全部入库'}
              </button>
              <button className="btn sm ghost" onClick={() => navigate(projectPath(project.id, 'assets'))}>管理</button>
            </div>
            <div className="cv-res-grid">
              {resAssets.map((asset) => (
                <button
                  key={asset.id}
                  className={classNames('cv-res-item', asset.category === 'voice' && 'voice')}
                  draggable={asset.category !== 'voice'}
                  onDragStart={(e) => {
                    if (asset.category === 'voice') return;
                    e.dataTransfer.setData('application/x-xg-asset', asset.id);
                  }}
                  onDoubleClick={() => {
                    if (asset.category === 'voice') return;
                    const center = centerViewport();
                    void dropAsset(asset.id, center.x, center.y);
                  }}
                  title={asset.category === 'voice' ? `${asset.name} · 音色资产` : `${asset.name} · 双击加入画布`}
                >
                  {asset.category === 'voice' ? (
                    <span className="cv-res-voice"><Mic size={16} /></span>
                  ) : (
                    <img src={fileUrl(project.id, asset.thumb_path ?? asset.file_path)} alt="" loading="lazy" />
                  )}
                  <span className="ellipsis">{asset.name}</span>
                </button>
              ))}
              {!resAssets.length ? (
                <div className="dim" style={{ padding: 14, fontSize: 11.5 }}>
                  {assets.data?.length ? '没有符合条件的资产' : '还没有资产'}
                </div>
              ) : null}
            </div>
            <div className="cv-import">
              <label className="btn sm ghost block">
                <Upload size={13} /> 导入图片 / 视频
                <input
                  type="file"
                  multiple
                  accept="image/*,video/*"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    const center = centerViewport();
                    void importFiles(files, center.x, center.y);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
            </div>
          </aside>
        ) : null}

        {agentOpen ? (
          <AgentPanel
            projectId={project.id}
            canvasId={canvasId}
            onAction={runAgentAction}
            onClose={() => setAgentOpen(false)}
          />
        ) : null}
      </div>

      <WorkflowTemplateModal
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        onApply={(template) => void applyWorkflowTemplate(template)}
      />

      <NodeAgentModal
        open={Boolean(nodeAgentId)}
        projectId={project.id}
        canvasId={canvasId}
        node={mergedNodes.find((node) => node.id === nodeAgentId) ?? null}
        onClose={() => setNodeAgentId(null)}
        onAction={runAgentAction}
        onOpenDetails={() => {
          if (nodeAgentId) setDrawerId(nodeAgentId);
          setNodeAgentId(null);
        }}
      />

      <NodeDrawer
        projectId={project.id}
        node={drawerNode}
        onClose={() => setDrawerId(null)}
        onUpdateData={(patch) => drawerNode && updateNodeData(drawerNode, patch)}
        onUpdate={(patch) => drawerNode && updateNode(drawerNode.id, patch)}
        onGenerate={() => drawerNode && generateNode(drawerNode)}
        onSync={() => drawerNode && syncAsset(drawerNode)}
        onSelectVersion={(versionId) => drawerNode && selectVersion(drawerNode, versionId)}
        onOpenAssets={() => navigate(projectPath(project.id, 'assets'))}
      />

      <NodePicker
        open={Boolean(picker)}
        onClose={() => setPicker(null)}
        onPick={(type) => picker && createNode(type, picker.x, picker.y)}
      />

      <BatchDialog
        open={batchOpen}
        onClose={() => setBatchOpen(false)}
        canvasId={canvasId}
        nodes={selected.size ? selectedNodes.filter((n) => GEN_TYPES.includes(n.type)) : generativeNodes}
        onDone={(count) => {
          setBatchOpen(false);
          toast(`已入队 ${count} 个任务`, 'ok');
          refresh();
        }}
      />

      <SplitGridModal
        target={splitTarget}
        onClose={() => setSplitTarget(null)}
        onDone={(count) => {
          useApp.getState().bump('asset');
          refresh();
          toast(`已切出 ${count} 张并入库到资产库`, 'ok');
        }}
      />

      <RenameCanvasModal open={renameOpen} initial={activeCanvas?.name ?? ''} onClose={() => setRenameOpen(false)} onSubmit={renameCanvas} />
      <NewCanvasModal open={newCanvasOpen} onClose={() => setNewCanvasOpen(false)} onSubmit={createCanvas} />
      {confirmNode}
    </div>
  );
}

/* ───────────────────────── 节点详情抽屉 ───────────────────────── */

function NodeDrawer({
  projectId,
  node,
  onClose,
  onUpdateData,
  onUpdate,
  onGenerate,
  onSync,
  onSelectVersion,
  onOpenAssets,
}: {
  projectId: string;
  node: CanvasNode | null;
  onClose: () => void;
  onUpdateData: (patch: Record<string, unknown>) => void;
  onUpdate: (patch: Record<string, unknown>) => void;
  onGenerate: () => void;
  onSync: () => void;
  onSelectVersion: (versionId: string) => void;
  onOpenAssets: () => void;
}) {
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [ratio, setRatio] = useState('16:9');
  const [model, setModel] = useState('demo-img');
  const [duration, setDuration] = useState(5);
  const [seed, setSeed] = useState('');
  const [count, setCount] = useState(1);
  const data = readData(node?.data_json);
  const versions = node?.versions ?? [];
  const selected = versions.find((v) => v.selected === 1) ?? versions[0] ?? null;
  const isVideo = node?.type === 'video';

  useEffect(() => {
    if (!node) return;
    setTitle(node.title ?? '');
    setPrompt(String(readData(node.data_json).prompt ?? ''));
    setRatio(String(readData(node.data_json).ratio ?? '16:9'));
    setModel(String(readData(node.data_json).model_key ?? (node.type === 'video' ? 'demo-vid' : 'demo-img')));
    setDuration(Number(readData(node.data_json).duration_sec ?? 5));
    setSeed(String(readData(node.data_json).seed ?? ''));
    setCount(Number(readData(node.data_json).count ?? 1));
  }, [node?.id]);

  if (!node) return null;
  const meta = NODE_TYPES.find((n) => n.type === node.type)!;
  const readOnly = node.type === 'text' || node.type === 'note';

  return (
    <Drawer
      open
      onClose={onClose}
      width={430}
      title={
        <span className="row">
          <span className="badge run">{meta.name}</span>
          <span className="dim" style={{ fontSize: 11 }}>{node.status === 'done' ? '已完成' : node.status === 'stale' ? '上游已更新' : node.status}</span>
        </span>
      }
      footer={
        <div className="row" style={{ width: '100%', gap: 8 }}>
          <button className="btn ghost sm" onClick={onOpenAssets}><Layers size={13} /> 资产库</button>
          <div className="spacer" />
          <button className="btn sm" onClick={onSync} disabled={!selected}><MonitorUp size={13} /> 同步到资产</button>
          <button className="btn primary sm" onClick={onGenerate} disabled={readOnly || node.active_task?.status === 'running'}>
            <Zap size={13} /> {readOnly ? '不参与生成' : '重跑生成'}
          </button>
        </div>
      }
    >
      <div className="nd-body">
        <Field label="节点标题">
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title !== (node.title ?? '') && onUpdate({ title })}
          />
        </Field>

        {readOnly ? (
          <Field label={node.type === 'text' ? '提示词文本（会驱动下游节点）' : '备注'}>
            <textarea
              className="textarea"
              rows={6}
              value={prompt}
              placeholder={node.type === 'text' ? '写下提示词，连线到图片 / 视频节点后会自动拼接' : '写点备注…'}
              onChange={(e) => setPrompt(e.target.value)}
              onBlur={() => prompt !== String(data.prompt ?? '') && onUpdateData({ prompt, text: prompt })}
            />
          </Field>
        ) : (
          <>
            <Field label="提示词">
              <textarea
                className="textarea"
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onBlur={() => prompt !== String(data.prompt ?? '') && onUpdateData({ prompt })}
              />
            </Field>
            <div className="form-grid">
              <Field label="模型">
                <select
                  className="select"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                    onUpdateData({ model_key: e.target.value });
                  }}
                >
                  {['local', 'cloud'].map((channel) => (
                    <optgroup key={channel} label={channel === 'local' ? '本地通道' : '云端通道'}>
                      {MODELS.filter((m) => m.kind === (isVideo ? 'video' : 'image') && m.channel === channel).map((m) => (
                        <option key={m.key} value={m.key}>{m.name}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </Field>
              <Field label="比例">
                <select className="select" value={ratio} onChange={(e) => { setRatio(e.target.value); onUpdateData({ ratio: e.target.value }); }}>
                  {ASPECT_RATIOS.map((r) => <option key={r.key} value={r.key}>{r.key}</option>)}
                </select>
              </Field>
              {!isVideo ? (
                <Field label="张数（多图组）">
                  <select
                    className="select"
                    value={count}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setCount(next);
                      onUpdateData({ count: next });
                    }}
                  >
                    {[1, 2, 3, 4].map((n) => (
                      <option key={n} value={n}>{n} 张</option>
                    ))}
                  </select>
                </Field>
              ) : null}
              {isVideo ? (
                <Field label={`时长 ${duration}s`}>
                  <input
                    type="range"
                    min={3}
                    max={30}
                    value={duration}
                    onChange={(e) => setDuration(Number(e.target.value))}
                    onMouseUp={() => onUpdateData({ duration_sec: duration })}
                  />
                </Field>
              ) : null}
              <Field label="种子">
                <input
                  className="input"
                  placeholder="随机"
                  value={seed}
                  onChange={(e) => setSeed(e.target.value.replace(/[^\d]/g, ''))}
                  onBlur={() => onUpdateData({ seed: seed ? Number(seed) : null })}
                />
              </Field>
            </div>
          </>
        )}

        <div className="nd-versions">
          <div className="nd-section-title">
            <Sparkles size={12} /> 产物版本 <span className="dim">{versions.length}</span>
          </div>
          {versions.length ? (
            <div className="nd-version-grid">
              {versions.map((version, index) => (
                <button
                  key={version.id}
                  className={classNames('nd-version', version.selected === 1 && 'active')}
                  onClick={() => onSelectVersion(version.id)}
                  title={formatRelative(version.created_at)}
                >
                  <img src={fileUrl(projectId, version.thumb_path ?? version.file_path)} alt="" />
                  <span className="mono">v{versions.length - index}</span>
                  {version.asset_id ? <i className="nd-synced">已入库</i> : null}
                </button>
              ))}
            </div>
          ) : (
            <div className="dim" style={{ fontSize: 11.5 }}>还没有产物 · 点「重跑生成」试试</div>
          )}
          {selected ? (
            <div className="nd-params mono dim">
              <span>seed {String(readData(selected.params_json ?? '').seed ?? '—')}</span>
              <span>{selected.kind}</span>
              <span>{formatRelative(selected.created_at)}</span>
            </div>
          ) : null}
        </div>

        <div className="nd-edges dim">
          <span>入边 {node.id ? '' : ''}</span>
          <span>双击节点外的连线可断开；拖节点右侧圆点到目标节点建立数据流。</span>
        </div>
      </div>
    </Drawer>
  );
}

/* ───────────────────────── 节点选择器 ───────────────────────── */

function NodePicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (type: NodeType) => void }) {
  return (
    <Modal open={open} onClose={onClose} title="新建节点" description="选择节点类型，落在双击的位置" width={560}>
      <div className="node-picker">
        {NODE_TYPES.map((meta) => (
          <button key={meta.type} className="node-picker-item" onClick={() => onPick(meta.type)}>
            <span className="node-picker-icon" style={{ color: meta.accent, background: `${meta.accent}18` }}>
              {meta.name.slice(0, 1)}
            </span>
            <span>
              <b>{meta.name}</b>
              <span>{meta.description}</span>
            </span>
            {meta.shortcut ? <span className="kbd">{meta.shortcut}</span> : null}
          </button>
        ))}
      </div>
    </Modal>
  );
}

/* ───────────────────────── 批量执行 ───────────────────────── */

function BatchDialog({
  open,
  onClose,
  canvasId,
  nodes,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  canvasId: string | null;
  nodes: CanvasNode[];
  onDone: (count: number) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [forceStale, setForceStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const quote = useMemo(
    () =>
      quoteFor(
        nodes.map((node) => {
          const data = readData(node.data_json);
          return {
            duration_sec: Number(data.duration_sec ?? 5),
            model_key: String(data.model_key ?? (node.type === 'video' ? 'demo-vid' : 'demo-img')),
          };
        }),
      ),
    [nodes],
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      width={560}
      title={`批量执行 ${nodes.length} 个节点`}
      description="按连线拓扑顺序入队；上游失败会跳过下游，标黄节点默认也会执行。"
      footer={
        <>
          <div className="dim" style={{ fontSize: 11.5 }}>
            {quote.count} 个任务 · 预计 {Math.round(quote.eta)}s {quote.cost ? `· 约 ¥${quote.cost.toFixed(2)}` : `· 本地约 ${quote.gpu}s GPU`}
          </div>
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button
            className="btn primary"
            disabled={busy || !nodes.length || !canvasId}
            onClick={async () => {
              if (!canvasId) return;
              setBusy(true);
              try {
                const result = await api.canvases.batch(canvasId, nodes.map((n) => n.id), randomRequestId(), forceStale);
                onDone(result.tasks.length);
              } catch (err) {
                toast((err as Error).message, 'err');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <span className="spinner" /> : <Zap size={14} />} 入队执行
          </button>
        </>
      }
    >
      <div className="batch-list">
        {nodes.map((node) => (
          <div className="batch-row" key={node.id}>
            <span className="dim">{NODE_TYPES.find((n) => n.type === node.type)?.name}</span>
            <span className="ellipsis" style={{ flex: 1 }}>{node.title ?? '未命名节点'}</span>
            {node.status === 'stale' ? <Badge tone="warn">待重跑</Badge> : null}
            <Badge tone={node.status === 'failed' ? 'err' : node.status === 'done' ? 'ok' : 'idle'}>
              {node.status === 'done' ? '已完成' : node.status === 'failed' ? '失败' : node.status === 'stale' ? '过期' : '未执行'}
            </Badge>
          </div>
        ))}
        {!nodes.length ? <div className="dim" style={{ padding: 16 }}>选中的节点里没有可生成类型（文本 / 备注不参与生成）。</div> : null}
      </div>
      <div className="batch-options">
        <label className="row" style={{ justifyContent: 'space-between' }}>
          <span>强制重跑「上游已更新」的节点</span>
          <input type="checkbox" checked={forceStale} onChange={(e) => setForceStale(e.target.checked)} />
        </label>
      </div>
    </Modal>
  );
}

/* ───────────────────────── 小地图 ───────────────────────── */

function Minimap({ nodes, viewport, stage, onJump }: { nodes: CanvasNode[]; viewport: Viewport; stage: string; onJump: (v: Viewport) => void }) {
  const width = 176;
  const height = 112;
  if (!nodes.length) return null;
  const minX = Math.min(...nodes.map((n) => n.x));
  const minY = Math.min(...nodes.map((n) => n.y));
  const maxX = Math.max(...nodes.map((n) => n.x + (n.w ?? 260)));
  const maxY = Math.max(...nodes.map((n) => n.y + (n.h ?? 240)));
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(width / spanX, height / spanY) * 0.9;
  const stageRect = document.querySelector(stage)?.getBoundingClientRect();
  const view = {
    x: -viewport.x / viewport.zoom,
    y: -viewport.y / viewport.zoom,
    w: (stageRect?.width ?? 900) / viewport.zoom,
    h: (stageRect?.height ?? 600) / viewport.zoom,
  };
  const [dragging, setDragging] = useState(false);
  const jumpTo = (clientX: number, clientY: number, rect: DOMRect) => {
    const wx = minX + (clientX - rect.left) / scale;
    const wy = minY + (clientY - rect.top) / scale;
    onJump({
      zoom: viewport.zoom,
      x: -(wx * viewport.zoom) + (stageRect?.width ?? 900) / 2,
      y: -(wy * viewport.zoom) + (stageRect?.height ?? 600) / 2,
    });
  };
  return (
    <div className="cv-minimap" title="拖动小地图跳转视口">
      <svg
        width={width}
        height={height}
        style={{ cursor: dragging ? 'grabbing' : 'crosshair' }}
        onPointerDown={(e) => {
          const target = e.currentTarget as unknown as SVGSVGElement;
          target.setPointerCapture(e.pointerId);
          setDragging(true);
          jumpTo(e.clientX, e.clientY, target.getBoundingClientRect());
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          jumpTo(e.clientX, e.clientY, (e.currentTarget as unknown as SVGSVGElement).getBoundingClientRect());
        }}
        onPointerUp={(e) => {
          setDragging(false);
          try {
            (e.currentTarget as unknown as SVGSVGElement).releasePointerCapture(e.pointerId);
          } catch {
            /* 已释放 */
          }
        }}
      >
        {nodes.map((node) => (
          <rect
            key={node.id}
            x={(node.x - minX) * scale + 4}
            y={(node.y - minY) * scale + 4}
            width={Math.max(4, (node.w ?? 240) * scale)}
            height={Math.max(3, (node.h ?? 200) * scale)}
            rx={2}
            fill={node.status === 'stale' ? '#bdb08a55' : node.status === 'failed' ? '#c08d9355' : node.status === 'done' ? '#9a9aa455' : '#6b6b7655'}
            stroke={node.status === 'done' ? '#9a9aa4' : '#8a8a96'}
            strokeOpacity={0.5}
          />
        ))}
        <rect
          x={(view.x - minX) * scale + 4}
          y={(view.y - minY) * scale + 4}
          width={Math.max(8, view.w * scale)}
          height={Math.max(6, view.h * scale)}
          fill="rgba(255,255,255,.08)"
          stroke="#c9c9d2"
          strokeWidth={1}
        />
      </svg>
    </div>
  );
}

function WorkflowTemplateModal({
  open,
  onClose,
  onApply,
}: {
  open: boolean;
  onClose: () => void;
  onApply: (template: WorkflowTemplate) => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      width={760}
      title="工作流模板"
      description="先铺好节点和连线，再改提示词。只创建节点，不自动提交生成。"
    >
      <div className="wf-templates">
        {WORKFLOW_TEMPLATES.map((template) => (
          <button key={template.key} className="wf-template-card" onClick={() => onApply(template)}>
            <div className="wf-template-card__head">
              <b>{template.name}</b>
              <span className="chip">{template.tag}</span>
            </div>
            <p>{template.description}</p>
            <div className="wf-template-card__meta">
              {template.nodes.length} 个节点 · {template.edges.length} 条连线
            </div>
          </button>
        ))}
      </div>
    </Modal>
  );
}
/* ───────────────────────── 画布重命名 / 新建 ───────────────────────── */

function SplitGridModal({
  target,
  onClose,
  onDone,
}: {
  target: { node: CanvasNode; version: NodeVersion } | null;
  onClose: () => void;
  onDone: (count: number) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [busy, setBusy] = useState<string | null>(null);
  const presets: { label: string; hint: string; rows: number; cols: number }[] = [
    { label: '1 × 3', hint: '三视图 / 横向三联', rows: 1, cols: 3 },
    { label: '3 × 1', hint: '纵向三联', rows: 3, cols: 1 },
    { label: '2 × 2', hint: '四格', rows: 2, cols: 2 },
    { label: '3 × 3', hint: '九宫格', rows: 3, cols: 3 },
  ];

  const run = async (rows: number, cols: number) => {
    if (!target) return;
    const key = `${rows}x${cols}`;
    setBusy(key);
    try {
      const result = await api.canvases.splitGrid(target.version.id, rows, cols);
      onDone(result.created.length);
      onClose();
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={`宫格切分「${target?.node.title ?? '节点'}」`}
      description="按网格切开后，每一格都会成为一个独立资产（打上「切图」标签）"
      width={460}
    >
      <div className="split-grid-presets">
        {presets.map((preset) => (
          <button
            key={preset.label}
            className="split-preset"
            disabled={Boolean(busy)}
            onClick={() => void run(preset.rows, preset.cols)}
          >
            <b>{preset.label}</b>
            <span className="dim">{preset.hint}</span>
            {busy === `${preset.rows}x${preset.cols}` ? <Loader2 size={12} className="spin" /> : null}
          </button>
        ))}
      </div>
    </Modal>
  );
}


/* ───────────────────────── 画布重命名 / 新建 ───────────────────────── */

function RenameCanvasModal({ open, initial, onClose, onSubmit }: { open: boolean; initial: string; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState(initial);
  useEffect(() => setName(initial), [initial, open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="重命名画布"
      width={400}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!name.trim()} onClick={() => onSubmit(name.trim())}>保存</button>
        </>
      }
    >
      <Field label="画布名">
        <input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && onSubmit(name.trim())} />
      </Field>
    </Modal>
  );
}

function NewCanvasModal({ open, onClose, onSubmit }: { open: boolean; onClose: () => void; onSubmit: (name: string) => void }) {
  const [name, setName] = useState('');
  useEffect(() => {
    if (open) setName('新画布');
  }, [open]);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新建画布"
      description="画布属于当前项目，可随时清空或删除"
      width={420}
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={!name.trim()} onClick={() => onSubmit(name.trim())}>创建</button>
        </>
      }
    >
      <Field label="画布名">
        <input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && onSubmit(name.trim())} />
      </Field>
    </Modal>
  );
}
