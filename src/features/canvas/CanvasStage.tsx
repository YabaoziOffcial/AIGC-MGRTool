import { useEffect, useRef, useState } from 'react';
import {
  Brush,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  Grid2X2,
  Image as ImageIcon,
  Loader2,
  MonitorUp,
  Scissors,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
  Ungroup,
  Video,
  Wand2,
  RotateCw,
  Images,
} from 'lucide-react';
import type { CanvasEdge, CanvasNode, NodeGroup, NodeType, NodeVersion } from '../../../shared/types.ts';
import { NODE_TYPES, SHOT_STATUS_META } from '../../../shared/constants.ts';
import { classNames, fileUrl, percent } from '../../lib/format.ts';

export type Viewport = { x: number; y: number; zoom: number };

export interface NodeAction {
  rerun: (node: CanvasNode) => void;
  duplicate: (node: CanvasNode) => void;
  remove: (node: CanvasNode) => void;
  syncAsset: (node: CanvasNode) => void;
  selectVersion: (node: CanvasNode) => void;
  open: (node: CanvasNode) => void;
}

const ICONS: Record<string, React.ReactNode> = {
  Type: <Type size={13} />,
  Image: <ImageIcon size={13} />,
  Video: <Video size={13} />,
  Sparkles: <Sparkles size={13} />,
  Brush: <Brush size={13} />,
  Scissors: <Scissors size={13} />,
  StickyNote: <StickyNote size={13} />,
};

function nodeMeta(type: NodeType) {
  return NODE_TYPES.find((n) => n.type === type) ?? NODE_TYPES[0];
}

function nodeSize(node: CanvasNode): { w: number; h: number } {
  const meta = nodeMeta(node.type);
  return { w: node.w ?? meta.w, h: node.h ?? meta.h };
}

function nodeStatusTone(status: string): string {
  if (status === 'done') return 'ok';
  if (status === 'running' || status === 'queued') return 'run';
  if (status === 'failed') return 'err';
  if (status === 'stale') return 'warn';
  return 'idle';
}

function statusText(node: CanvasNode): string {
  if (node.status === 'done') return '完成';
  if (node.status === 'running') return `${Math.round((node.active_task?.progress ?? 0) * 100)}%`;
  if (node.status === 'queued') return '排队中';
  if (node.status === 'failed') return '失败';
  if (node.status === 'stale') return '上游已更新';
  return '未执行';
}

export function CanvasStage({
  projectId,
  nodes,
  edges,
  groups,
  viewport,
  selected,
  onViewport,
  onSelect,
  onOpenNode,
  onSelectVersion,
  onItemAction,
  onMoveNodes,
  onCreateAt,
  onConnect,
  onDeleteEdge,
  onDropAsset,
  onDropFiles,
  onToggleGroup,
  onRenameGroup,
  onUngroup,
  actions,
}: {
  projectId: string;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  groups: NodeGroup[];
  viewport: Viewport;
  selected: Set<string>;
  onViewport: (next: Viewport) => void;
  onSelect: (ids: Set<string>) => void;
  onOpenNode: (node: CanvasNode) => void;
  /** 多图组里点选某一张（设为当前） */
  onSelectVersion: (node: CanvasNode, versionId: string) => void;
  /** 组内单图操作：超分 / 宫格切分 / 局部重绘 */
  onItemAction: (node: CanvasNode, version: NodeVersion, action: 'upscale' | 'split' | 'inpaint') => void;
  onMoveNodes: (updates: { id: string; x: number; y: number }[]) => void;
  onCreateAt: (x: number, y: number) => void;
  onConnect: (srcId: string, dstId: string) => void;
  onDeleteEdge: (edgeId: string) => void;
  onDropAsset: (assetId: string, x: number, y: number) => void;
  onDropFiles: (files: File[], x: number, y: number) => void;
  onToggleGroup: (group: NodeGroup) => void;
  onRenameGroup: (group: NodeGroup, name: string) => void;
  onUngroup: (group: NodeGroup) => void;
  actions: NodeAction;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ ids: string[]; dx: number; dy: number; moved: boolean } | null>(null);
  const dragStart = useRef<{ x: number; y: number } | null>(null);
  const [pan, setPan] = useState<{ startX: number; startY: number; ox: number; oy: number } | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number; additive: boolean } | null>(null);
  const [linking, setLinking] = useState<{ srcId: string; x: number; y: number } | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [editingGroup, setEditingGroup] = useState<string | null>(null);
  const [groupName, setGroupName] = useState('');

  const toWorld = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return { x: (clientX - rect.left - viewport.x) / viewport.zoom, y: (clientY - rect.top - viewport.y) / viewport.zoom };
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !['INPUT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nextZoom = Math.min(2.4, Math.max(0.18, viewport.zoom * factor));
      const wx = (mx - viewport.x) / viewport.zoom;
      const wy = (my - viewport.y) / viewport.zoom;
      onViewport({ zoom: nextZoom, x: mx - wx * nextZoom, y: my - wy * nextZoom });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [viewport, onViewport]);

  const onBackgroundPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1 || (spaceDown && e.button === 0)) {
      e.preventDefault();
      setPan({ startX: e.clientX, startY: e.clientY, ox: viewport.x, oy: viewport.y });
      return;
    }
    if (e.button !== 0) return;
    const rect = stageRef.current!.getBoundingClientRect();
    setMarquee({ x1: e.clientX - rect.left, y1: e.clientY - rect.top, x2: e.clientX - rect.left, y2: e.clientY - rect.top, additive: e.shiftKey });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (pan) {
      onViewport({ ...viewport, x: pan.ox + (e.clientX - pan.startX), y: pan.oy + (e.clientY - pan.startY) });
      return;
    }
    if (marquee) {
      const rect = stageRef.current!.getBoundingClientRect();
      setMarquee({ ...marquee, x2: e.clientX - rect.left, y2: e.clientY - rect.top });
      return;
    }
    if (drag && dragStart.current) {
      const dx = (e.clientX - dragStart.current.x) / viewport.zoom;
      const dy = (e.clientY - dragStart.current.y) / viewport.zoom;
      setDrag({ ...drag, dx, dy, moved: Math.abs(dx) + Math.abs(dy) > 2 });
      return;
    }
    if (linking) {
      const world = toWorld(e.clientX, e.clientY);
      setLinking({ ...linking, x: world.x, y: world.y });
    }
  };

  const endInteraction = (e: React.PointerEvent) => {
    if (pan) {
      setPan(null);
      return;
    }
    if (marquee) {
      const rect = stageRef.current!.getBoundingClientRect();
      const x1 = Math.min(marquee.x1, marquee.x2) + rect.left;
      const y1 = Math.min(marquee.y1, marquee.y2) + rect.top;
      const x2 = Math.max(marquee.x1, marquee.x2) + rect.left;
      const y2 = Math.max(marquee.y1, marquee.y2) + rect.top;
      const moved = x2 - x1 > 4 || y2 - y1 > 4;
      if (moved) {
        const ids = new Set(marquee.additive ? selected : []);
        for (const node of nodes) {
          const { w, h } = nodeSize(node);
          const screenX = rect.left + viewport.x + node.x * viewport.zoom;
          const screenY = rect.top + viewport.y + node.y * viewport.zoom;
          const screenW = w * viewport.zoom;
          const screenH = h * viewport.zoom;
          if (screenX < x2 && screenX + screenW > x1 && screenY < y2 && screenY + screenH > y1) ids.add(node.id);
        }
        onSelect(ids);
      } else if (!marquee.additive) {
        onSelect(new Set());
      }
      setMarquee(null);
      return;
    }
    if (drag) {
      if (drag.moved) {
        const updates = nodes
          .filter((n) => drag.ids.includes(n.id))
          .map((n) => ({ id: n.id, x: Math.round(n.x + drag.dx), y: Math.round(n.y + drag.dy) }));
        onMoveNodes(updates);
      }
      setDrag(null);
      dragStart.current = null;
      return;
    }
    if (linking) {
      setLinking(null);
    }
  };

  const startNodeDrag = (e: React.PointerEvent, node: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const additive = e.shiftKey;
    let ids = new Set(selected);
    if (!ids.has(node.id)) {
      ids = additive ? new Set([...ids, node.id]) : new Set([node.id]);
      onSelect(ids);
    }
    if (spaceDown) return;
    dragStart.current = { x: e.clientX, y: e.clientY };
    setDrag({ ids: [...ids], dx: 0, dy: 0, moved: false });
  };

  const startLinking = (e: React.PointerEvent, node: CanvasNode) => {
    e.stopPropagation();
    const world = toWorld(e.clientX, e.clientY);
    setLinking({ srcId: node.id, x: world.x, y: world.y });
  };

  const dragOffset = (id: string) => (drag && drag.ids.includes(id) ? { x: drag.dx, y: drag.dy } : { x: 0, y: 0 });

  const collapsedGroupIds = new Set(groups.filter((g) => g.collapsed === 1).map((g) => g.id));
  const hiddenNodeIds = new Set(nodes.filter((n) => n.group_id && collapsedGroupIds.has(n.group_id)).map((n) => n.id));
  const visibleNodes = nodes.filter((n) => !hiddenNodeIds.has(n.id));

  const groupBounds = (group: NodeGroup) => {
    const members = nodes.filter((n) => n.group_id === group.id);
    if (!members.length) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const member of members) {
      const size = nodeSize(member);
      const off = dragOffset(member.id);
      minX = Math.min(minX, member.x + off.x);
      minY = Math.min(minY, member.y + off.y);
      maxX = Math.max(maxX, member.x + off.x + size.w);
      maxY = Math.max(maxY, member.y + off.y + size.h);
    }
    const collapsed = group.collapsed === 1;
    return {
      x: minX - 26,
      y: minY - 52,
      w: collapsed ? 236 : Math.max(280, maxX - minX + 52),
      h: collapsed ? 40 : maxY - minY + 78,
    };
  };

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  return (
    <div
      ref={stageRef}
      className={classNames('canvas-stage', (spaceDown || pan) && 'is-panning', linking && 'is-linking')}
      onPointerDown={onBackgroundPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endInteraction}
      onPointerLeave={endInteraction}
      onDoubleClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const world = toWorld(e.clientX, e.clientY);
        onCreateAt(world.x, world.y);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const world = toWorld(e.clientX, e.clientY);
        const assetId = e.dataTransfer.getData('application/x-xg-asset');
        if (assetId) {
          onDropAsset(assetId, world.x, world.y);
          return;
        }
        const files = [...e.dataTransfer.files];
        if (files.length) onDropFiles(files, world.x, world.y);
      }}
      style={{
        backgroundSize: `${24 * viewport.zoom}px ${24 * viewport.zoom}px`,
        backgroundPosition: `${viewport.x}px ${viewport.y}px`,
      }}
    >
      <div className="canvas-world" style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})` }}>
        {groups.map((group) => {
          const box = groupBounds(group);
          if (!box) return null;
          const collapsed = group.collapsed === 1;
          const count = nodes.filter((n) => n.group_id === group.id).length;
          return (
            <div
              key={group.id}
              className={classNames('canvas-group', collapsed && 'collapsed')}
              style={{
                left: box.x,
                top: box.y,
                width: box.w,
                height: box.h,
                borderColor: group.color ?? 'rgba(255,255,255,.18)',
              }}
            >
              <div
                className="canvas-group__head"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingGroup(group.id);
                  setGroupName(group.name ?? '');
                }}
              >
                <button
                  className="icon-btn"
                  title={collapsed ? '展开分组' : '折叠分组'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleGroup(group);
                  }}
                >
                  {collapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                </button>
                {editingGroup === group.id ? (
                  <input
                    className="canvas-group__name"
                    autoFocus
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    onPointerDown={(e) => e.stopPropagation()}
                    onBlur={() => {
                      onRenameGroup(group, groupName);
                      setEditingGroup(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                      else if (e.key === 'Escape') setEditingGroup(null);
                    }}
                  />
                ) : (
                  <b className="ellipsis">{group.name}</b>
                )}
                <span className="dim">{count} 节点</span>
                <button
                  className="icon-btn"
                  title="取消分组（节点保留）"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUngroup(group);
                  }}
                >
                  <Ungroup size={12} />
                </button>
              </div>
            </div>
          );
        })}
        <svg className="canvas-edge-layer" width="1" height="1">
          <defs>
            <marker id="xg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" fill="#5a5a70" />
            </marker>
          </defs>
          {edges.map((edge) => {
            const src = nodeById.get(edge.src_id);
            const dst = nodeById.get(edge.dst_id);
            if (!src || !dst || hiddenNodeIds.has(src.id) || hiddenNodeIds.has(dst.id)) return null;
            const s = nodeSize(src);
            const d = nodeSize(dst);
            const offS = dragOffset(src.id);
            const offD = dragOffset(dst.id);
            const sx = src.x + offS.x + s.w;
            const sy = src.y + offS.y + s.h / 2;
            const tx = dst.x + offD.x;
            const ty = dst.y + offD.y + d.h / 2;
            const dx = Math.max(40, Math.abs(tx - sx) * 0.45);
            const path = `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
            const warn = dst.status === 'stale';
            return (
              <g key={edge.id}>
                <path
                  d={path}
                  className={classNames('canvas-edge', warn && 'warn')}
                  markerEnd="url(#xg-arrow)"
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onDeleteEdge(edge.id);
                  }}
                >
                  <title>双击断开连线</title>
                </path>
              </g>
            );
          })}
          {linking
            ? (() => {
                const src = nodeById.get(linking.srcId);
                if (!src) return null;
                const s = nodeSize(src);
                const sx = src.x + s.w;
                const sy = src.y + s.h / 2;
                const dx = Math.max(40, Math.abs(linking.x - sx) * 0.45);
                return (
                  <path
                    d={`M ${sx} ${sy} C ${sx + dx} ${sy}, ${linking.x - dx} ${linking.y}, ${linking.x} ${linking.y}`}
                    className="canvas-edge linking"
                  />
                );
              })()
            : null}
        </svg>

        {visibleNodes.map((node) => {
          const meta = nodeMeta(node.type);
          const size = nodeSize(node);
          const off = dragOffset(node.id);
          const isSelected = selected.has(node.id);
          const version = node.selected_version;
          const file = version?.thumb_path ?? version?.file_path ?? node.asset?.thumb_path ?? node.asset?.file_path ?? null;
          const data = safeData(node.data_json);
          const progress = node.active_task?.progress ?? 0;
          return (
            <div
              key={node.id}
              className={classNames('canvas-node', isSelected && 'selected', node.status === 'stale' && 'stale', node.status === 'failed' && 'failed')}
              style={{ left: node.x + off.x, top: node.y + off.y, width: size.w, height: size.h, zIndex: node.z }}
              onPointerDown={(e) => startNodeDrag(e, node)}
              onPointerUp={(e) => {
                if (linking && linking.srcId !== node.id) {
                  e.stopPropagation();
                  onConnect(linking.srcId, node.id);
                  setLinking(null);
                }
              }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                onOpenNode(node);
              }}
            >
              <div className="canvas-node__head">
                <span className="canvas-node__dot" style={{ background: meta.accent }} title={meta.name} />
                <b className="ellipsis">{node.title || meta.name}</b>
                {node.batch_versions && node.batch_versions.length > 1 ? (
                  <span className="canvas-node__badge">{node.batch_versions.length} 张组</span>
                ) : node.versions && node.versions.length > 1 ? (
                  <span className="canvas-node__badge">{node.versions.length} 版</span>
                ) : null}
              </div>
              <div className="canvas-node__body">
                {file ? (
                  node.batch_versions && node.batch_versions.length > 1 ? (
                    <div
                      className="canvas-node__batch"
                      style={{
                        gridTemplateColumns: `repeat(${node.batch_versions.length === 3 ? 3 : 2}, minmax(0, 1fr))`,
                      }}
                    >
                      {node.batch_versions.map((item, index) => (
                        <div
                          key={item.id}
                          className={classNames('canvas-node__batch-item', item.selected === 1 && 'active')}
                          title={`第 ${index + 1} 张 · 单击设为当前`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectVersion(node, item.id);
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onOpenNode(node);
                          }}
                        >
                          <img
                            src={fileUrl(projectId, item.thumb_path ?? item.file_path)}
                            alt=""
                            draggable={false}
                            loading="lazy"
                          />
                          <div className="canvas-node__item-actions">
                            <button
                              title="超分"
                              onClick={(e) => {
                                e.stopPropagation();
                                onItemAction(node, item, 'upscale');
                              }}
                            >
                              <Sparkles size={10} />
                            </button>
                            <button
                              title="宫格切分入库"
                              onClick={(e) => {
                                e.stopPropagation();
                                onItemAction(node, item, 'split');
                              }}
                            >
                              <Grid2X2 size={10} />
                            </button>
                            <button
                              title="局部重绘"
                              onClick={(e) => {
                                e.stopPropagation();
                                onItemAction(node, item, 'inpaint');
                              }}
                            >
                              <Brush size={10} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <img src={fileUrl(projectId, file)} alt="" draggable={false} loading="lazy" />
                  )
                ) : node.type === 'text' ? (
                  <div className="canvas-node__text">{data.prompt ?? data.text ?? '双击编辑提示词'}</div>
                ) : node.type === 'note' ? (
                  <div className="canvas-node__note">{data.text ?? '备注'}</div>
                ) : (
                  <div className="canvas-node__placeholder">
                    {ICONS[meta.icon]}
                    <span>{node.status === 'queued' ? '排队中' : node.status === 'running' ? '生成中' : '双击打开详情生成'}</span>
                  </div>
                )}
                {node.active_task && (node.active_task.status === 'running' || node.active_task.status === 'queued') ? (
                  <div className="canvas-node__progress">
                    <div className="progress"><i style={{ width: `${progress * 100}%` }} /></div>
                    <span>{node.active_task.stage ?? '处理中'} {Math.round(progress * 100)}%</span>
                  </div>
                ) : null}
                {node.status === 'stale' ? <div className="canvas-node__stale">上游已更新 · 可重跑</div> : null}
              </div>
              <div className="canvas-node__foot">
                <span className="ellipsis">{data.model_key ?? node.asset?.name ?? (node.type === 'text' ? '提示词节点' : meta.name)}</span>
                <span className={classNames('chip', nodeStatusTone(node.status))}>{statusText(node)}</span>
              </div>
              <span className="canvas-port canvas-port--in" title="输入" />
              <span
                className="canvas-port canvas-port--out"
                title="拖出连线"
                onPointerDown={(e) => startLinking(e, node)}
                onPointerUp={(e) => {
                  if (linking && linking.srcId !== node.id) {
                    e.stopPropagation();
                    onConnect(linking.srcId, node.id);
                    setLinking(null);
                  }
                }}
              />
              {isSelected ? (
                <div className="canvas-node__toolbar" onPointerDown={(e) => e.stopPropagation()}>
                  <button title="重跑" onClick={() => actions.rerun(node)}><RotateCw size={13} /></button>
                  <button title="版本" onClick={() => actions.selectVersion(node)}><Images size={13} /></button>
                  <button title="同步到资产" onClick={() => actions.syncAsset(node)}><MonitorUp size={13} /></button>
                  <button title="复制" onClick={() => actions.duplicate(node)}><Copy size={13} /></button>
                  <button title="删除" onClick={() => actions.remove(node)}><Trash2 size={13} /></button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {marquee ? (
        <div
          className="canvas-marquee"
          style={{
            left: Math.min(marquee.x1, marquee.x2),
            top: Math.min(marquee.y1, marquee.y2),
            width: Math.abs(marquee.x2 - marquee.x1),
            height: Math.abs(marquee.y2 - marquee.y1),
          }}
        />
      ) : null}
      {visibleNodes.length === 0 ? (
        <div className="canvas-empty-hint">
          <Wand2 size={22} />
          <b>空白画布</b>
          <span>双击空白新建节点 · 从左侧拖入节点 · Ctrl+V 粘贴图片</span>
        </div>
      ) : null}
    </div>
  );
}

function safeData(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}
