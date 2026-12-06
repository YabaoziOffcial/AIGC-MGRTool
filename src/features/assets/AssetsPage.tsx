import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Boxes,
  Copy,
  GitBranch,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Loader2,
  Mic,
  Plus,
  Trash2,
  Upload,
  Film,
  Mountain,
  Package,
  Sparkles,
  Star,
  UserRound,
  Wand2,
} from 'lucide-react';
import type { Asset, AssetCategory, AssetDetail, AssetLineage, CharacterSummary, ModelSpec, ProjectSummary, Tag } from '../../../shared/types.ts';
import { ASPECT_RATIOS, ASSET_KIND_META } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { useAsync, useDebounced } from '../../lib/hooks.ts';
import { classNames, fileUrl, formatBytes, formatRelative, formatDuration, randomRequestId } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Drawer, Empty, Field, Loading, Modal, SearchInput, useConfirm } from '../../components/ui.tsx';
import { Player } from '../../components/Player.tsx';
import './assets.css';

const CATEGORY_META: Record<AssetCategory, { label: string; icon: React.ReactNode }> = {
  character: { label: '角色', icon: <UserRound size={12} /> },
  scene: { label: '场景', icon: <Mountain size={12} /> },
  prop: { label: '道具', icon: <Package size={12} /> },
  style: { label: '风格', icon: <Sparkles size={12} /> },
  voice: { label: '音色', icon: <Mic size={12} /> },
  other: { label: '其他', icon: <ImageIcon size={12} /> },
};

const GEN_PRESETS = [
  { key: 'look', label: '角色定妆照', category: 'character' as const, role: 'look', ratio: '3:4' as const, prompt: '角色定妆照，全身正面站姿，干净纯色背景，清晰五官，稳定服装设定，电影级柔光，高细节，角色设定图' },
  { key: 'turnaround', label: '三视图', category: 'character' as const, role: 'turnaround', ratio: '16:9' as const, prompt: '角色三视图设定：正面 / 侧面 / 背面，全身，等比例，同一角色，干净背景，设定图排版，服装与发型保持一致' },
  { key: 'expression', label: '表情九宫格', category: 'character' as const, role: 'expression', ratio: '1:1' as const, prompt: '角色表情设定九宫格：喜、怒、哀、惊、思考、微笑、冷漠、害羞、坚定，同一角色，头部特写，干净背景，设定图' },
  { key: 'scene', label: '场景设定', category: 'scene' as const, role: 'scene', ratio: '16:9' as const, prompt: '电影感场景概念图，环境全景，空间层次清晰，光影氛围，材质细节，无人，概念设定图' },
  { key: 'prop', label: '道具设定', category: 'prop' as const, role: 'prop', ratio: '1:1' as const, prompt: '道具设定图，单个物品，产品级展示，干净背景，材质高细节，多角度参考，概念设定' },
];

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
  const [category, setCategory] = useState<'all' | AssetCategory>('all');
  const [characterId, setCharacterId] = useState<string | null>(null);
  const [genOpen, setGenOpen] = useState(false);
  const [newCharacterOpen, setNewCharacterOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [queryText, setQueryText] = useState('');
  const debouncedQuery = useDebounced(queryText, 350);
  const [tag, setTag] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(query.get('asset'));
  const [density, setDensity] = useState<'comfortable' | 'compact'>('comfortable');
  const [sortBy, setSortBy] = useState<'updated' | 'created' | 'name'>('updated');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  /** 资产库范围：本项目 / 全部项目（按项目分组） */
  const [scope, setScope] = useState<'project' | 'all'>('project');
  const fileInput = useRef<HTMLInputElement>(null);

  const assets = useAsync(
    () =>
      api.assets.list(project.id, {
        kind,
        q: debouncedQuery,
        tag: tag ?? undefined,
        category: category === 'all' ? undefined : category,
        character_id: characterId ?? undefined,
      }),
    [project.id, kind, debouncedQuery, tag, category, characterId, assetVersion],
  );
  const library = useAsync(
    () =>
      scope === 'all'
        ? api.assets.library({
            kind,
            q: debouncedQuery,
            tag: tag ?? undefined,
            category: category === 'all' ? undefined : category,
          })
        : Promise.resolve(null),
    [scope, kind, debouncedQuery, tag, category, assetVersion],
  );
  const tags = useAsync(() => api.assets.tags(project.id), [project.id, assetVersion]);
  const characters = useAsync(() => api.characters.list(project.id), [project.id, assetVersion]);

  const groups = useMemo(
    () => (scope === 'all' ? (library.data?.groups ?? []) : null),
    [scope, library.data],
  );
  const sourceList = useMemo(
    () => (groups ? groups.flatMap((group) => group.assets) : (assets.data ?? [])),
    [groups, assets.data],
  );
  const sortAssets = (list: Asset[]) => {
    const next = [...list];
    next.sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name, 'zh-Hans-CN');
      if (sortBy === 'created') return b.created_at - a.created_at;
      return b.updated_at - a.updated_at;
    });
    return next;
  };
  const filtered = useMemo(() => sortAssets(sourceList), [sourceList, sortBy]);
  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const asset of sourceList) map[asset.kind] = (map[asset.kind] ?? 0) + 1;
    return map;
  }, [sourceList]);
  const loading = scope === 'all' ? library.loading : assets.loading;
  const error = scope === 'all' ? library.error : assets.error;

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
    if (asset.category === 'voice') {
      toast('音色资产不能放到画布，请打开音色详情绑定角色', 'warn');
      return;
    }
    const targetProjectId = asset.project_id ?? project.id;
    try {
      const canvases = await api.canvases.list(targetProjectId);
      const canvas = canvases[0] ?? (await api.canvases.create(targetProjectId, '素材试拍'));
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
      navigate(projectPath(targetProjectId, 'canvas', { canvas: canvas.id }));
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const renderCard = (asset: Asset) => {
    const assetProjectId = asset.project_id ?? project.id;
    return (
      <article key={asset.id} className="asset-card hover-lift" onClick={() => setDetailId(asset.id)}>
        <div className="asset-thumb">
          {asset.category === 'voice' ? (
            <div className="asset-voice-thumb">
              <Mic size={22} />
              <span>{JSON.parse(asset.params_json || '{}').voice_id ?? 'TTS 音色'}</span>
            </div>
          ) : (
            <img src={fileUrl(assetProjectId, asset.thumb_path ?? asset.file_path)} alt={asset.name} loading="lazy" />
          )}
          {asset.kind === 'video' ? <span className="asset-play"><Film size={13} /></span> : null}
          <span className="asset-kind" style={{ color: ASSET_KIND_META[asset.kind]?.accent }}>
            {asset.category ? CATEGORY_META[asset.category]?.label : ASSET_KIND_META[asset.kind]?.name ?? asset.kind}
          </span>
          {asset.is_canonical ? <span className="asset-canonical"><Star size={10} fill="currentColor" /> 标准参考</span> : null}
        </div>
        <div className="asset-body">
          <b className="ellipsis">{asset.name}</b>
          <span className="asset-sub">
            {asset.category === 'voice'
              ? `TTS 音色 · ${JSON.parse(asset.params_json || '{}').provider ?? '自定义'}`
              : `${asset.source === 'canvas' ? '画布产物' : asset.source === 'generated' ? 'AI 生成' : '导入'} · ${formatRelative(asset.updated_at)}`}
          </span>
          {asset.usage_count ? <span className="asset-used">已使用 {asset.usage_count} 次</span> : null}
          <div className="row" style={{ gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
            {(asset.tags ?? []).slice(0, 3).map((t) => <span key={t.id} className="tag">{t.name}</span>)}
            {asset.file_size ? <span className="dim" style={{ fontSize: 10 }}>{formatBytes(asset.file_size)}</span> : null}
          </div>
        </div>
      </article>
    );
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
        <button className="btn" onClick={() => setVoiceOpen(true)}>
          <Mic size={14} />
          新建音色
        </button>
        <button className="btn" onClick={() => setNewCharacterOpen(true)}>
          <UserRound size={14} />
          新建角色
        </button>
        <button className="btn primary" onClick={() => setGenOpen(true)}>
          <Sparkles size={14} />
          AI 生成
        </button>
        <button className="btn ghost" onClick={() => fileInput.current?.click()} disabled={busy}>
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

      <div className="assets-scope-bar">
        <div className="assets-scope">
          <button
            className={classNames('chip', scope === 'project' && 'active')}
            onClick={() => setScope('project')}
            title={`只看「${project.name}」的资产`}
          >
            本项目
          </button>
          <button
            className={classNames('chip', scope === 'all' && 'active')}
            onClick={() => setScope('all')}
            title="跨所有项目，按项目分组"
          >
            全部项目
          </button>
        </div>
        {scope === 'all' ? (
          <span className="dim" style={{ fontSize: 11 }}>
            {groups?.length ?? 0} 个项目 · {library.data?.total ?? 0} 个资产
          </span>
        ) : null}
      </div>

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
        <div className="assets-controls">
          <select
            className="select sm"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'updated' | 'created' | 'name')}
            title="排序方式"
          >
            <option value="updated">最近更新</option>
            <option value="created">最近创建</option>
            <option value="name">名称 A→Z</option>
          </select>
          <div className="assets-view-toggle">
            <button
              className={classNames('chip', viewMode === 'grid' && 'active')}
              onClick={() => setViewMode('grid')}
              title="网格视图"
            >
              <LayoutGrid size={13} />
            </button>
            <button
              className={classNames('chip', viewMode === 'list' && 'active')}
              onClick={() => setViewMode('list')}
              title="列表视图"
            >
              <List size={13} />
            </button>
          </div>
        </div>
        <SearchInput value={queryText} onChange={setQueryText} placeholder="搜索名称 / 提示词…" className="assets-search" />
      </div>

      <div className="assets-categories">
        <span className="dim">资产分类</span>
        <button className={classNames('chip', category === 'all' && 'active')} onClick={() => { setCategory('all'); setCharacterId(null); }}>
          全部资产
        </button>
        {(Object.keys(CATEGORY_META) as AssetCategory[]).map((key) => (
          <button
            key={key}
            className={classNames('chip', category === key && 'active')}
            onClick={() => {
              setCategory(key);
              if (key !== 'character') setCharacterId(null);
            }}
          >
            {CATEGORY_META[key].icon}
            {CATEGORY_META[key].label}
          </button>
        ))}
      </div>

      {scope === 'project' && (characters.data?.length || category === 'character') ? (
        <div className="character-strip">
          <span className="dim">角色</span>
          <button
            className={classNames('character-pill', category === 'character' && !characterId && 'active')}
            onClick={() => { setCategory('character'); setCharacterId(null); }}
          >
            <span className="character-pill__avatar"><UserRound size={14} /></span>
            <span>全部</span>
          </button>
          {(characters.data ?? []).map((character) => (
            <button
              key={character.id}
              className={classNames('character-pill', characterId === character.id && 'active')}
              onClick={() => {
                setCategory('character');
                setCharacterId(characterId === character.id ? null : character.id);
              }}
              title={character.description || character.name}
            >
              <span className="character-pill__avatar">
                {character.canonical_asset ? (
                  <img src={fileUrl(project.id, character.canonical_asset.thumb_path ?? character.canonical_asset.file_path)} alt="" />
                ) : (
                  <UserRound size={14} />
                )}
              </span>
              <span className="ellipsis">{character.name}</span>
              {character.voice_asset ? <Mic size={10} /> : null}
              <span className="dim">{character.asset_count}</span>
            </button>
          ))}
          <button className="btn sm ghost character-new" onClick={() => setNewCharacterOpen(true)}>
            <Plus size={12} /> 新建角色
          </button>
        </div>
      ) : null}

      {scope === 'project' ? (
        <div className="assets-tags">
          <button className={classNames('chip', !tag && 'active')} onClick={() => setTag(null)}>全部标签</button>
          {(tags.data ?? []).map((t: Tag) => (
            <button key={t.id} className={classNames('chip', tag === t.name && 'active')} onClick={() => setTag(tag === t.name ? null : t.name)}>
              {t.name}
            </button>
          ))}
          {!(tags.data ?? []).length ? <span className="dim" style={{ fontSize: 11 }}>还没有标签 · 在素材详情里添加</span> : null}
        </div>
      ) : null}

      {loading ? <Loading label="载入资产…" /> : null}
      {error ? <div className="error-block">{error}</div> : null}

      {!loading && !filtered.length ? (
        <div className="panel" style={{ marginTop: 10 }}>
          <Empty
            icon={ImageIcon}
            title={queryText || tag ? '没有匹配的素材' : scope === 'all' ? '所有项目都还没有资产' : '资产库还是空的'}
            description={queryText || tag ? '换个关键词或标签。' : scope === 'all' ? '切回「本项目」导入素材，或在各项目里生成资产。' : '拖入图片 / 视频，或从分镜版本、画布节点同步产物。'}
            action={
              <div className="row">
                <button className="btn primary" onClick={() => setGenOpen(true)}><Sparkles size={14} /> AI 生成</button>
                <button className="btn ghost" onClick={() => fileInput.current?.click()}><Plus size={14} /> 导入素材</button>
                <button className="btn ghost" onClick={() => navigate(projectPath(project.id, 'canvas'))}><Boxes size={14} /> 去画布同步</button>
              </div>
            }
          />
        </div>
      ) : null}

      {scope === 'all' ? (
        <div className="asset-groups">
          {(groups ?? []).map((group) => (
            <section key={group.project_id} className="asset-group">
              <header className="asset-group__head">
                <div className="asset-group__title">
                  <b>{group.project_name}</b>
                  <span className="dim">{group.counts.total} 个资产 · {formatRelative(group.updated_at)}</span>
                </div>
                {group.project_id === project.id ? (
                  <span className="chip active">当前项目</span>
                ) : (
                  <button className="btn sm ghost" onClick={() => navigate(projectPath(group.project_id, 'assets'))}>
                    打开项目
                  </button>
                )}
              </header>
              <div className={classNames('asset-grid', density, viewMode === 'list' && 'list')}>
                {sortAssets(group.assets).map(renderCard)}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <div className={classNames('asset-grid', density, viewMode === 'list' && 'list')}>
          {filtered.map(renderCard)}
        </div>
      )}

      {dragOver ? (
        <div className="assets-drop">
          <Upload size={26} />
          <b>松开导入到资产库</b>
          <span>图片 / 视频 / 音频，自动去重</span>
        </div>
      ) : null}

      <AssetGenerateModal
        open={genOpen}
        project={project}
        characters={characters.data ?? []}
        defaultCharacterId={characterId}
        onClose={() => setGenOpen(false)}
        onSubmitted={(nextCategory) => {
          setCategory(nextCategory);
          useApp.getState().bump('asset');
        }}
      />

      <VoiceModal
        open={voiceOpen}
        project={project}
        onClose={() => setVoiceOpen(false)}
        onCreated={() => {
          useApp.getState().bump('asset');
          setCategory('voice');
          setCharacterId(null);
        }}
      />

      <CharacterModal
        open={newCharacterOpen}
        project={project}
        onClose={() => setNewCharacterOpen(false)}
        onCreated={(character) => {
          characters.reload();
          setCategory('character');
          setCharacterId(character.id);
        }}
      />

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
  // 跨项目资产库里，抽屉要按资产自己的项目取角色 / 拼文件地址
  const pid = detail.data?.project_id ?? project.id;
  const allCharacters = useAsync(() => api.characters.list(pid), [pid, assetId]);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [tagText, setTagText] = useState('');

  useEffect(() => {
    if (!detail.data) return;
    setName(detail.data.name);
    setPrompt(detail.data.prompt ?? '');
    setTagText((detail.data.tags ?? []).map((t) => t.name).join(', '));
  }, [detail.data?.id]);

  const save = async (patch: { name?: string; prompt?: string; tags?: string[]; category?: AssetCategory | null; role?: string | null; character_id?: string | null }) => {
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

  const setCanonical = async () => {
    if (!detail.data?.character_id) return;
    try {
      await api.characters.setCanonical(detail.data.character_id, detail.data.id);
      await detail.reload();
      onChanged();
      toast('已设为该角色的标准参考', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const bindVoice = async (characterId: string) => {
    if (!detail.data || !characterId) return;
    try {
      await api.characters.update(characterId, { voice_asset_id: detail.data.id });
      allCharacters.reload();
      onChanged();
      toast('已绑定角色音色', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const unbindVoice = async () => {
    if (!detail.data) return;
    const bound = (allCharacters.data ?? []).filter((character) => character.voice_asset_id === detail.data?.id);
    try {
      for (const character of bound) await api.characters.update(character.id, { voice_asset_id: null });
      allCharacters.reload();
      onChanged();
      toast('已解除角色绑定', 'ok');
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
  const isVoice = detail.data?.category === 'voice';
  const voiceMeta = (() => {
    if (!isVoice) return {} as Record<string, unknown>;
    try {
      return JSON.parse(detail.data?.params_json || '{}') as Record<string, unknown>;
    } catch {
      return {} as Record<string, unknown>;
    }
  })();
  const boundCharacters = isVoice ? (allCharacters.data ?? []).filter((character) => character.voice_asset_id === detail.data?.id) : [];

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
          {detail.data?.category === 'voice' ? null : (
            <button className="btn primary sm" disabled={!detail.data} onClick={() => detail.data && onUseCanvas(detail.data)}>
              <Boxes size={13} /> 在画布使用
            </button>
          )}
        </>
      }
    >
      {detail.loading || !detail.data ? (
        <Loading />
      ) : (
        <div className="asset-detail">
          <div className={classNames('asset-preview', isVoice && 'asset-preview--voice')}>
            {isVoice ? (
              <div className="voice-preview">
                <Mic size={30} />
                <b>{detail.data.name}</b>
                <span>{String(voiceMeta.provider ?? 'provider')} · {String(voiceMeta.voice_id ?? 'voice_id')}</span>
                <span className="dim">{String(voiceMeta.language ?? 'zh-CN')} · {String(voiceMeta.gender ?? '未指定')}</span>
                {detail.data.file_path ? <audio controls src={fileUrl(pid, detail.data.file_path)} className="voice-sample" /> : null}
              </div>
            ) : detail.data.kind === 'video' ? (
              <Player projectId={pid} src={detail.data.file_path} poster={detail.data.thumb_path} duration={Math.round((detail.data.duration_ms ?? 5000) / 1000)} isVideo controls />
            ) : (
              <img src={fileUrl(pid, detail.data.file_path)} alt={detail.data.name} />
            )}
          </div>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Badge tone="run">{ASSET_KIND_META[detail.data.kind]?.name ?? detail.data.kind}</Badge>
            {detail.data.category ? <Badge tone="idle">{CATEGORY_META[detail.data.category]?.label ?? detail.data.category}</Badge> : null}
            {detail.data.is_canonical ? <Badge tone="ok"><Star size={10} fill="currentColor" /> 标准参考</Badge> : null}
            <span className="dim" style={{ fontSize: 11 }}>
              {detail.data.width && detail.data.height ? `${detail.data.width}×${detail.data.height} · ` : ''}
              {formatBytes(detail.data.file_size)} · 更新于 {formatRelative(detail.data.updated_at)}
            </span>
          </div>

          {detail.data.character_id && detail.data.kind === 'image' && !detail.data.is_canonical ? (
            <button className="btn sm" onClick={() => void setCanonical()}>
              <Star size={12} /> 设为该角色的标准参考（定妆照）
            </button>
          ) : null}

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

          {isVoice ? (
            <div className="asset-voice-bind">
              <Field label="绑定角色音色" hint="一个角色只保留一个主音色；后续 TTS 配音默认使用它">
                <select className="select" value="" onChange={(e) => void bindVoice(e.target.value)}>
                  <option value="">选择角色…</option>
                  {(allCharacters.data ?? []).map((character) => (
                    <option key={character.id} value={character.id}>{character.name}</option>
                  ))}
                </select>
              </Field>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <span className="dim" style={{ fontSize: 11 }}>当前绑定：</span>
                {boundCharacters.length ? (
                  boundCharacters.map((character) => <Badge key={character.id} tone="run">{character.name}</Badge>)
                ) : (
                  <span className="dim" style={{ fontSize: 11 }}>还没有角色使用这个音色</span>
                )}
                {boundCharacters.length ? (
                  <button className="btn sm ghost" onClick={() => void unbindVoice()}>解除绑定</button>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="form-grid">
              <Field label="资产分类">
                <select
                  className="select"
                  value={detail.data.category ?? ''}
                  onChange={(e) => void save({ category: (e.target.value || null) as AssetCategory | null })}
                >
                  <option value="">未分类</option>
                  {(Object.keys(CATEGORY_META) as AssetCategory[]).map((key) => (
                    <option key={key} value={key}>{CATEGORY_META[key].label}</option>
                  ))}
                </select>
              </Field>
              <Field label="绑定角色">
                <select
                  className="select"
                  value={detail.data.character_id ?? ''}
                  onChange={(e) => void save({ character_id: e.target.value || null })}
                >
                  <option value="">不绑定</option>
                  {(allCharacters.data ?? []).map((character) => (
                    <option key={character.id} value={character.id}>{character.name}</option>
                  ))}
                </select>
              </Field>
            </div>
          )}

          <AssetLineagePanel project={project} lineage={detail.data.lineage} onClose={onClose} />

          <div className="asset-usage">
            <div className="nd-section-title"><Wand2 size={12} /> 被引用（{detail.data.usage.length}）</div>
            {detail.data.usage.length ? (
              detail.data.usage.map((usage) => (
                <button
                  key={`${usage.shot_id}-${usage.role}`}
                  className="usage-row"
                  onClick={() => {
                    onClose();
                    navigate(projectPath(pid, 'storyboard', { chapter: usage.chapter_id, shot: usage.shot_id }));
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

/* ───────────────────────── 资产血缘 ───────────────────────── */

function AssetLineagePanel({ project, lineage, onClose }: { project: ProjectSummary; lineage: AssetLineage; onClose: () => void }) {
  const hasAny =
    Boolean(lineage.source) || lineage.parents.length > 0 || lineage.children.length > 0 || lineage.canvas_nodes.length > 0;
  if (!hasAny) return null;
  const openCanvas = (canvasId: string) => {
    onClose();
    navigate(projectPath(project.id, 'canvas', { canvas: canvasId }));
  };
  return (
    <div className="asset-lineage">
      <div className="nd-section-title"><GitBranch size={12} /> 血缘</div>
      {lineage.source ? (
        <button className="usage-row" onClick={() => openCanvas(lineage.source!.canvas_id)}>
          <span>产出于「{lineage.source.canvas_name}」· {lineage.source.node_title ?? lineage.source.node_type}</span>
          <span className="dim">去画布</span>
        </button>
      ) : null}
      <div className="lineage-group">
        <span className="dim">上游</span>
        {lineage.parents.length
          ? lineage.parents.map((parent) => (
              <span key={parent.id} className="chip" title={parent.name}>{parent.name}</span>
            ))
          : <span className="dim">原创素材</span>}
      </div>
      <div className="lineage-group">
        <span className="dim">衍生</span>
        {lineage.children.length
          ? lineage.children.map((child) => (
              <span key={child.id} className="chip" title={child.name}>{child.name}</span>
            ))
          : <span className="dim">无</span>}
      </div>
      {lineage.canvas_nodes.length ? (
        <div className="lineage-group">
          <span className="dim">画布引用</span>
          {lineage.canvas_nodes.map((node) => (
            <button key={node.node_id} className="chip" onClick={() => openCanvas(node.canvas_id)}>
              {node.canvas_name} · {node.node_title ?? node.node_type}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/* ───────────────────────── AI 生成资产 ───────────────────────── */

function AssetGenerateModal({
  open,
  project,
  characters,
  defaultCharacterId,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  project: ProjectSummary;
  characters: CharacterSummary[];
  defaultCharacterId: string | null;
  onClose: () => void;
  onSubmitted: (category: AssetCategory) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [presetKey, setPresetKey] = useState('look');
  const [name, setName] = useState('角色定妆照');
  const [prompt, setPrompt] = useState(GEN_PRESETS[0].prompt);
  const [negative, setNegative] = useState('低质量, 模糊, 变形, 多手多脚, 水印, 文字');
  const [ratio, setRatio] = useState<string>('3:4');
  const [count, setCount] = useState(1);
  const [characterId, setCharacterId] = useState<string | null>(defaultCharacterId);
  const [useReference, setUseReference] = useState(true);
  const [models, setModels] = useState<ModelSpec[]>([]);
  const [modelKey, setModelKey] = useState('demo-img');
  const [busy, setBusy] = useState(false);
  const preset = GEN_PRESETS.find((item) => item.key === presetKey) ?? GEN_PRESETS[0];

  useEffect(() => {
    if (!open) return;
    setCharacterId(defaultCharacterId);
    void api.models
      .list()
      .then((result) => {
        const imageModels = result.models.filter((model) => model.kind === 'image');
        setModels(imageModels);
        setModelKey((current) => imageModels.find((model) => model.key === current)?.key ?? imageModels.find((model) => model.status === 'ready')?.key ?? imageModels[0]?.key ?? 'demo-img');
      })
      .catch(() => undefined);
  }, [open, defaultCharacterId]);

  useEffect(() => {
    setName(preset.label);
    setPrompt(preset.prompt);
    setRatio(preset.ratio);
  }, [presetKey]);

  const selectedModel = models.find((model) => model.key === modelKey);

  const submit = async () => {
    if (!prompt.trim()) {
      toast('提示词不能为空', 'warn');
      return;
    }
    setBusy(true);
    try {
      const result = await api.assets.generate(project.id, {
        name: name.trim() || preset.label,
        prompt: prompt.trim(),
        negative_prompt: negative.trim(),
        category: preset.category,
        role: preset.role,
        ratio: ratio as never,
        count,
        model_key: modelKey,
        character_id: preset.category === 'character' ? characterId : null,
        use_reference: preset.category === 'character' ? useReference : false,
        client_request_id: randomRequestId(),
      });
      toast(`已提交 ${result.count} 个「${result.name}」生成任务，完成后自动入库`, 'ok');
      onSubmitted(preset.category);
      onClose();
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
      width={760}
      title="AI 生成资产"
      description="角色定妆照 / 三视图 / 表情、场景与道具设定；生成结果自动入库，可设为标准参考。"
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <div className="spacer" />
          <button className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? <span className="spinner" /> : <Sparkles size={14} />}
            生成 {count} 张
          </button>
        </>
      }
    >
      <div className="gen-presets">
        {GEN_PRESETS.map((item) => (
          <button key={item.key} className={classNames('gen-preset', presetKey === item.key && 'active')} onClick={() => setPresetKey(item.key)}>
            {CATEGORY_META[item.category]?.icon}
            <b>{item.label}</b>
            <span>{item.category === 'character' ? '角色' : item.category === 'scene' ? '场景' : '道具'} · {item.ratio}</span>
          </button>
        ))}
      </div>

      <div className="form-grid">
        <Field label="名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="图片模型" hint={selectedModel?.status === 'ready' ? '真实模型可用' : '未配置真实模型，将用演示引擎生成'}>
          <select className="select" value={modelKey} onChange={(e) => setModelKey(e.target.value)}>
            {models.map((model) => (
              <option key={model.key} value={model.key}>
                {model.name}{model.status === 'ready' ? ' · 真实可用' : ' · 演示/未配置'}
              </option>
            ))}
          </select>
        </Field>
        <Field label="比例">
          <select className="select" value={ratio} onChange={(e) => setRatio(e.target.value)}>
            {ASPECT_RATIOS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
          </select>
        </Field>
        <Field label="张数">
          <select className="select" value={count} onChange={(e) => setCount(Number(e.target.value))}>
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} 张</option>)}
          </select>
        </Field>
      </div>

      {preset.category === 'character' ? (
        <Field label="绑定角色" hint="绑定后生成图可设为该角色的定妆照 / 标准参考">
          <select className="select" value={characterId ?? ''} onChange={(e) => setCharacterId(e.target.value || null)}>
            <option value="">不绑定角色</option>
            {characters.map((character) => (
              <option key={character.id} value={character.id}>{character.name}</option>
            ))}
          </select>
          <label className="row" style={{ gap: 6, marginTop: 6, fontSize: 11.5, color: 'var(--dim)' }}>
            <input type="checkbox" checked={useReference} onChange={(e) => setUseReference(e.target.checked)} />
            使用角色标准参考图（图生图，保持角色一致）
          </label>
        </Field>
      ) : null}

      <Field label="提示词" hint="预设已带镜头/背景/一致性描述，可按角色补充外貌、服装、发型">
        <textarea className="textarea" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </Field>
      <Field label="负向提示词">
        <input className="input" value={negative} onChange={(e) => setNegative(e.target.value)} />
      </Field>

      {selectedModel && selectedModel.status !== 'ready' ? (
        <div className="gen-notice">
          <Sparkles size={14} />
          <span>当前模型未接入真实通道，本次由<strong>演示引擎</strong>生成占位资产；到「设置 → 模型管理」配置后即可生成真实定妆照。</span>
        </div>
      ) : null}
    </Modal>
  );
}

function VoiceModal({
  open,
  project,
  onClose,
  onCreated,
}: {
  open: boolean;
  project: ProjectSummary;
  onClose: () => void;
  onCreated: (asset: Asset) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState('ark');
  const [voiceId, setVoiceId] = useState('');
  const [language, setLanguage] = useState('zh-CN');
  const [gender, setGender] = useState('女');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName('');
    setProvider('ark');
    setVoiceId('');
    setLanguage('zh-CN');
    setGender('女');
    setDescription('');
  }, [open]);

  const submit = async () => {
    if (!name.trim() || !voiceId.trim()) return;
    setBusy(true);
    try {
      const asset = await api.voices.create(project.id, {
        name: name.trim(),
        provider,
        voice_id: voiceId.trim(),
        language,
        gender,
        description: description.trim(),
      });
      toast(`已创建音色「${asset.name}」`, 'ok');
      onCreated(asset);
      onClose();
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
      width={560}
      title="新建 TTS 音色"
      description="音色是项目级资产：保存供应商与 voice_id，可绑定到角色，后续 TTS 配音直接复用。"
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <div className="spacer" />
          <button className="btn primary" disabled={!name.trim() || !voiceId.trim() || busy} onClick={() => void submit()}>
            {busy ? <span className="spinner" /> : <Mic size={14} />} 创建音色
          </button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="音色名称">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：林见夏 · 清冷女声" />
        </Field>
        <Field label="供应商">
          <select className="select" value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="ark">火山方舟 TTS</option>
            <option value="openai">OpenAI 兼容 TTS</option>
            <option value="custom">自定义服务</option>
            <option value="demo">演示 / 占位</option>
          </select>
        </Field>
      </div>
      <Field label="音色 ID" hint="供应商侧的音色标识，例如 Ark voice_type 或 OpenAI voice">
        <input className="input mono" value={voiceId} onChange={(e) => setVoiceId(e.target.value)} placeholder="例如 zh_female_qingleng_01" />
      </Field>
      <div className="form-grid">
        <Field label="语言">
          <input className="input" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="zh-CN" />
        </Field>
        <Field label="性别 / 音区">
          <select className="select" value={gender} onChange={(e) => setGender(e.target.value)}>
            <option value="女">女声</option>
            <option value="男">男声</option>
            <option value="童声">童声</option>
            <option value="未指定">未指定</option>
          </select>
        </Field>
      </div>
      <Field label="音色描述 / 使用建议" hint="例如：清冷、克制、偏低音，适合雨夜独白">
        <textarea className="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
    </Modal>
  );
}

function CharacterModal({
  open,
  project,
  onClose,
  onCreated,
}: {
  open: boolean;
  project: ProjectSummary;
  onClose: () => void;
  onCreated: (character: CharacterSummary) => void;
}) {
  const toast = useApp((s) => s.toast);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [stylePrompt, setStylePrompt] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setDescription('');
      setStylePrompt('');
    }
  }, [open]);

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const character = await api.characters.create(project.id, {
        name: name.trim(),
        description: description.trim(),
        style_prompt: stylePrompt.trim() || undefined,
      });
      toast(`已创建角色「${character.name}」`, 'ok');
      onCreated(character);
      onClose();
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
      width={520}
      title="新建角色"
      description="角色是定妆照、分镜参考与后续配音的锚点。"
      footer={
        <>
          <button className="btn ghost" onClick={onClose}>取消</button>
          <div className="spacer" />
          <button className="btn primary" disabled={!name.trim() || busy} onClick={() => void submit()}>创建角色</button>
        </>
      }
    >
      <Field label="角色名">
        <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：林见夏" />
      </Field>
      <Field label="角色描述" hint="外貌、年龄、服装、气质；会用于定妆照提示词参考">
        <textarea className="textarea" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="统一风格提示词" hint="可选，例如：赛博冷调、35mm 胶片、冷白皮、黑长直">
        <input className="input" value={stylePrompt} onChange={(e) => setStylePrompt(e.target.value)} />
      </Field>
    </Modal>
  );
}
