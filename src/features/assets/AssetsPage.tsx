import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Boxes,
  Copy,
  Image as ImageIcon,
  Loader2,
  Plus,
  Trash2,
  Upload,
  Film,
  Wand2,
} from 'lucide-react';
import type { Asset, AssetDetail, ProjectSummary, Tag } from '../../../shared/types.ts';
import { ASSET_KIND_META } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { useAsync, useDebounced } from '../../lib/hooks.ts';
import { classNames, fileUrl, formatBytes, formatRelative, formatDuration } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Drawer, Empty, Field, Loading, SearchInput, useConfirm } from '../../components/ui.tsx';
import { Player } from '../../components/Player.tsx';
import './assets.css';

const KINDS = [
  { key: 'all', label: '全部' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'frame', label: '帧图' },
  { key: 'audio', label: '声音' },
];

export function AssetsPage({ project, query }: { project: ProjectSummary; query: URLSearchParams }) {
  const toast = useApp((s) => s.toast);
  const assetVersion = useApp((s) => s.versions.asset);
  const { confirm, node: confirmNode } = useConfirm();
  const [kind, setKind] = useState('all');
  const [queryText, setQueryText] = useState('');
  const debouncedQuery = useDebounced(queryText, 350);
  const [tag, setTag] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(query.get('asset'));
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  const fileInput = useRef<HTMLInputElement>(null);

  const assets = useAsync(
    () => api.assets.list(project.id, { kind, q: debouncedQuery, tag: tag ?? undefined }),
    [project.id, kind, debouncedQuery, tag, assetVersion],
  );
  const tags = useAsync(() => api.assets.tags(project.id), [project.id, assetVersion]);

  const filtered = assets.data ?? [];
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const asset of assets.data ?? []) map[asset.kind] = (map[asset.kind] ?? 0) + 1;
    return map;
  }, [assets.data]);

  useEffect(() => {
    setDetailId(query.get('asset'));
  }, [query]);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    let ok = 0;
    for (const file of files) {
      try {
        await api.assets.upload(project.id, file, { tags: [] });
        ok += 1;
      } catch (err) {
        toast(`${file.name}：${(err as Error).message}`, 'err');
      }
    }
    setBusy(false);
    if (ok) {
      useApp.getState().bump('asset');
      toast(`已导入 ${ok} 个素材`, 'ok');
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = [...(e.clipboardData?.items ?? [])];
      const image = items.find((item) => item.type.startsWith('image/'));
      if (!image) return;
      const file = image.getAsFile();
      if (!file) return;
      e.preventDefault();
      void upload([file]);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [project.id]);

  const useInCanvas = async (asset: Asset) => {
    try {
      const canvases = await api.canvases.list(project.id);
      const canvas = canvases[0] ?? (await api.canvases.create(project.id, '素材试拍'));
      const meta = asset.kind === 'video' ? { w: 280, h: 250 } : { w: 264, h: 260 };
      await api.canvases.createNode(canvas.id, {
        type: asset.kind === 'video' ? 'video' : 'image',
        x: 160,
        y: 120,
        ...meta,
        title: asset.name,
        data_json: { asset_id: asset.id, mode: 'upload', prompt: asset.prompt ?? '', ratio: '16:9' },
      });
      toast('已放入画布', 'ok');
      navigate(projectPath(project.id, 'canvas', { canvas: canvas.id }));
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  return (
    <div
      className={classNames('page assets-page', dragOver && 'drag-over')}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void upload([...e.dataTransfer.files]);
      }}
    >
      <header className="page-head">
        <div>
          <h1 className="page-title">资产库</h1>
          <div className="page-sub">
            本地一个库 + 标签；分镜和画布都通过 @ 引用它，改图即全链路生效。
            <span className="dim">拖文件进页面 / Ctrl+V 粘贴即可导入</span>
          </div>
        </div>
        <div className="spacer" />
        <button className={classNames('btn', density === 'compact' ? 'active' : 'ghost')} onClick={() => setDensity('compact')} title="紧凑视图">
          <Boxes size={14} />
        </button>
        <button className={classNames('btn', density === 'comfortable' ? 'active' : 'ghost')} onClick={() => setDensity('comfortable')} title="大图视图">
          <ImageIcon size={14} />
        </button>
        <button className="btn primary" onClick={() => fileInput.current?.click()} disabled={busy}>
          {busy ? <span className="spinner" /> : <Upload size={14} />}
          导入素材
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="image/*,video/*,audio/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            void upload([...(e.target.files ?? [])]);
            e.currentTarget.value = '';
          }}
        />
      </header>

      <div className="assets-toolbar">
        <div className="assets-kinds">
          {KINDS.map((item) => (
            <button key={item.key} className={classNames('chip', kind === item.key && 'active')} onClick={() => setKind(item.key)}>
              {item.label}
              {item.key !== 'all' && counts[item.key] ? <span className="dim">{counts[item.key]}</span> : null}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <SearchInput value={queryText} onChange={setQueryText} placeholder="搜索名称 / 提示词…" className="assets-search" />
      </div>

      <div className="assets-tags">
        <button className={classNames('chip', !tag && 'active')} onClick={() => setTag(null)}>全部标签</button>
        {(tags.data ?? []).map((t: Tag) => (
          <button key={t.id} className={classNames('chip', tag === t.name && 'active')} onClick={() => setTag(tag === t.name ? null : t.name)}>
            {t.name}
          </button>
        ))}
        {!(tags.data ?? []).length ? <span className="dim" style={{ fontSize: 11 }}>还没有标签 · 在素材详情里添加</span> : null}
      </div>

      {assets.loading ? <Loading label="载入资产…" /> : null}
      {assets.error ? <div className="error-block">{assets.error}</div> : null}

      {!assets.loading && !filtered.length ? (
        <div className="panel" style={{ marginTop: 10 }}>
          <Empty
            icon={ImageIcon}
            title={queryText || tag ? '没有匹配的素材' : '资产库还是空的'}
            description={queryText || tag ? '换个关键词或标签。' : '拖入图片 / 视频，或从分镜版本、画布节点同步产物。'}
            action={
              <div className="row">
                <button className="btn primary" onClick={() => fileInput.current?.click()}><Plus size={14} /> 导入素材</button>
                <button className="btn ghost" onClick={() => navigate(projectPath(project.id, 'canvas'))}><Boxes size={14} /> 去画布同步</button>
              </div>
            }
          />
        </div>
      ) : null}

      <div className={classNames('asset-grid', density)}>
        {filtered.map((asset) => (
          <article key={asset.id} className="asset-card hover-lift" onClick={() => setDetailId(asset.id)}>
            <div className="asset-thumb">
              <img src={fileUrl(project.id, asset.thumb_path ?? asset.file_path)} alt={asset.name} loading="lazy" />
              {asset.kind === 'video' ? <span className="asset-play"><Film size={13} /></span> : null}
              <span className="asset-kind" style={{ color: ASSET_KIND_META[asset.kind]?.accent }}>
                {ASSET_KIND_META[asset.kind]?.name ?? asset.kind}
              </span>
            </div>
            <div className="asset-body">
              <b className="ellipsis">{asset.name}</b>
              <span className="asset-sub">
                {asset.source === 'canvas' ? '画布产物' : asset.source === 'generated' ? '分镜生成' : '导入'} · {formatRelative(asset.updated_at)}
              </span>
              <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                {(asset.tags ?? []).slice(0, 3).map((t) => <span key={t.id} className="tag">{t.name}</span>)}
                {asset.file_size ? <span className="dim" style={{ fontSize: 10 }}>{formatBytes(asset.file_size)}</span> : null}
              </div>
            </div>
          </article>
        ))}
      </div>

      {dragOver ? (
        <div className="assets-drop">
          <Upload size={26} />
          <b>松开导入到资产库</b>
          <span>图片 / 视频 / 音频，自动去重</span>
        </div>
      ) : null}

      <AssetDrawer
        project={project}
        assetId={detailId}
        onClose={() => setDetailId(null)}
        onDeleted={() => {
          setDetailId(null);
          useApp.getState().bump('asset');
        }}
        onUseCanvas={useInCanvas}
        onChanged={() => useApp.getState().bump('asset')}
      />
      {confirmNode}
    </div>
  );
}

function AssetDrawer({
  project,
  assetId,
  onClose,
  onDeleted,
  onUseCanvas,
  onChanged,
}: {
  project: ProjectSummary;
  assetId: string | null;
  onClose: () => void;
  onDeleted: () => void;
  onUseCanvas: (asset: Asset) => void;
  onChanged: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const { confirm, node: confirmNode } = useConfirm();
  const detail = useAsync<AssetDetail | null>(() => (assetId ? api.assets.detail(assetId) : Promise.resolve(null)), [assetId]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [tagText, setTagText] = useState('');

  useEffect(() => {
    if (!detail.data) return;
    setName(detail.data.name);
    setPrompt(detail.data.prompt ?? '');
    setTagText((detail.data.tags ?? []).map((t) => t.name).join(', '));
  }, [detail.data?.id]);

  const save = async (patch: { name?: string; prompt?: string; tags?: string[] }) => {
    if (!detail.data) return;
    try {
      await api.assets.update(detail.data.id, patch);
      await detail.reload();
      onChanged();
      toast('素材已更新', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const remove = async () => {
    if (!detail.data) return;
    const usage = detail.data.usage;
    const ok = await confirm({
      title: `删除「${detail.data.name}」？`,
      message: usage.length
        ? `该素材被 ${usage.length} 个分镜引用。删除后分镜里的 @ 引用会失效（生成参数快照不受影响）。`
        : '素材会从库中移除，文件仍保留在项目目录里。',
      confirmText: usage.length ? '仍然删除' : '删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.assets.remove(detail.data.id, true);
      toast('素材已删除', 'ok');
      onDeleted();
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  if (!assetId) return null;

  return (
    <Drawer
      open={Boolean(assetId)}
      onClose={onClose}
      width={460}
      title="素材详情"
      footer={
        <>
          <button className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(detail.data?.file_path ?? '').then(() => toast('路径已复制', 'ok'))}>
            <Copy size={13} /> 复制路径
          </button>
          <div className="spacer" />
          <button className="btn sm danger" onClick={remove}><Trash2 size={13} /> 删除</button>
          <button className="btn primary sm" disabled={!detail.data} onClick={() => detail.data && onUseCanvas(detail.data)}>
            <Boxes size={13} /> 在画布使用
          </button>
        </>
      }
    >
      {detail.loading || !detail.data ? (
        <Loading />
      ) : (
        <div className="asset-detail">
          <div className="asset-preview">
            {detail.data.kind === 'video' ? (
              <Player projectId={project.id} src={detail.data.file_path} poster={detail.data.thumb_path} duration={Math.round((detail.data.duration_ms ?? 5000) / 1000)} isVideo controls />
            ) : (
              <img src={fileUrl(project.id, detail.data.file_path)} alt={detail.data.name} />
            )}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Badge tone="run">{ASSET_KIND_META[detail.data.kind]?.name ?? detail.data.kind}</Badge>
            <span className="dim" style={{ fontSize: 11 }}>
              {detail.data.width && detail.data.height ? `${detail.data.width}×${detail.data.height} · ` : ''}
              {formatBytes(detail.data.file_size)} · 更新于 {formatRelative(detail.data.updated_at)}
            </span>
          </div>

          <Field label="名称">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== detail.data?.name && save({ name })} />
          </Field>
          <Field label="提示词 / 来源说明">
            <textarea className="textarea" rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} onBlur={() => prompt !== (detail.data?.prompt ?? '') && save({ prompt })} />
          </Field>
          <Field label="标签" hint="逗号分隔，例如：角色, 主角, 定妆">
            <input
              className="input"
              value={tagText}
              onChange={(e) => setTagText(e.target.value)}
              onBlur={() => {
                const tags = tagText.split(/[,，]/).map((t) => t.trim()).filter(Boolean);
                save({ tags });
              }}
            />
          </Field>

          <div className="asset-usage">
            <div className="nd-section-title"><Wand2 size={12} /> 被引用（{detail.data.usage.length}）</div>
            {detail.data.usage.length ? (
              detail.data.usage.map((usage) => (
                <button
                  key={`${usage.shot_id}-${usage.role}`}
                  className="usage-row"
                  onClick={() => {
                    onClose();
                    navigate(projectPath(project.id, 'storyboard', { chapter: usage.chapter_id, shot: usage.shot_id }));
                  }}
                >
                  <span>第 {usage.chapter_no} 集 · 分镜 {String(usage.shot_no).padStart(2, '0')}</span>
                  <span className="dim">{usage.role}</span>
                </button>
              ))
            ) : (
              <div className="dim" style={{ fontSize: 11.5 }}>还没有分镜引用这个素材</div>
            )}
          </div>

          <div className="asset-manifest mono dim">
            <div>路径：{detail.data.file_path}</div>
            <div>来源：{detail.data.source} · 模型：{detail.data.model_key ?? '—'}</div>
            <div>入库：{formatRelative(detail.data.created_at)}</div>
            {detail.data.duration_ms ? <div>时长：{formatDuration(detail.data.duration_ms / 1000)}</div> : null}
          </div>
        </div>
      )}
      {confirmNode}
    </Drawer>
  );
}
