import { useEffect, useMemo, useState } from 'react';
import {
  Clapperboard,
  Download,
  ExternalLink,
  FileJson,
  FileSpreadsheet,
  FileText,
  Layers,
  Loader2,
  Package,
  Play,
  Subtitles,
  Trash2,
} from 'lucide-react';
import type { ChapterListItem, ExportRecord, ProjectSummary } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { classNames, fileUrl, formatBytes, formatDateTime, formatDuration, percent } from '../../lib/format.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Empty, Progress, useConfirm } from '../../components/ui.tsx';
import './delivery.css';

type ItemKey = 'animatic' | 'csv' | 'srt' | 'lines' | 'manifest';

const ITEMS: { key: ItemKey; label: string; desc: string; icon: React.ReactNode }[] = [
  { key: 'animatic', label: '成片 mp4 + 动态分镜', desc: 'ffmpeg 合成 mp4（字幕烧录），同时保留 HTML 播放器兜底', icon: <Play size={15} /> },
  { key: 'csv', label: '分镜表 CSV', desc: '集号 / 镜头号 / 场景 / 台词 / 提示词 / 时长 / 模型 / 文件路径', icon: <FileSpreadsheet size={15} /> },
  { key: 'srt', label: '字幕 SRT', desc: '按分镜与台词自动生成时间轴，可直接导入剪辑软件', icon: <Subtitles size={15} /> },
  { key: 'lines', label: '台词 TXT', desc: '纯台词清单，便于配音与校对', icon: <FileText size={15} /> },
  { key: 'manifest', label: '素材清单 JSON', desc: '素材来源、提示词、参数快照与分镜映射', icon: <FileJson size={15} /> },
];

export function DeliveryPage({ project, chapters }: { project: ProjectSummary; chapters: ChapterListItem[] }) {
  const toast = useApp((s) => s.toast);
  const { confirm, node: confirmNode } = useConfirm();
  const [selectedChapters, setSelectedChapters] = useState<Set<string>>(new Set(chapters.map((c) => c.id)));
  const [items, setItems] = useState<Set<ItemKey>>(new Set(ITEMS.map((i) => i.key)));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ExportRecord | null>(null);
  const [historyKey, setHistoryKey] = useState(0);
  const [previewOpen, setPreviewOpen] = useState(true);

  useEffect(() => {
    setSelectedChapters(new Set(chapters.map((c) => c.id)));
  }, [chapters.map((c) => c.id).join(',')]);

  const history = useAsync(() => api.exports.list(project.id), [project.id, historyKey]);
  const selectedShots = chapters.filter((c) => selectedChapters.has(c.id)).reduce((acc, c) => acc + c.shot_count, 0);
  const selectedDuration = chapters.filter((c) => selectedChapters.has(c.id)).reduce((acc, c) => acc + (c.shot_count * 5), 0);

  const toggleChapter = (id: string) =>
    setSelectedChapters((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const toggleItem = (key: ItemKey) =>
    setItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const runExport = async () => {
    if (!items.size) {
      toast('至少选择一项交付物', 'warn');
      return;
    }
    if (!selectedShots) {
      toast('所选剧集里还没有分镜，先排镜头', 'warn');
      return;
    }
    setBusy(true);
    try {
      const record = await api.exports.create(project.id, {
        items: [...items] as never,
        chapter_ids: selectedChapters.size === chapters.length ? undefined : [...selectedChapters],
      });
      setResult(record);
      setHistoryKey((k) => k + 1);
      setPreviewOpen(true);
      toast('交付包已生成', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeRecord = async (record: ExportRecord) => {
    const ok = await confirm({ title: '删除这条交付记录？', message: '只删除服务端记录与 zip 文件，已导出的文件夹不会被清空。', confirmText: '删除', danger: true });
    if (!ok) return;
    try {
      await api.exports.remove(record.id, project.id);
      setHistoryKey((k) => k + 1);
      toast('记录已删除', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const previewUrl = result?.folder_path ? fileUrl(project.id, `${result.folder_path}/成片.html`) : null;
  const videoUrl = result?.video_path ? fileUrl(project.id, result.video_path) : null;
  const downloadUrl = result ? fileUrl(project.id, result.path, true) : null;

  return (
    <div className="page delivery-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">交付</h1>
          <div className="page-sub">
            一次性打包：成片播放器 · 分镜表 · 字幕 · 台词 · 素材清单。
            <span className="dim">文件名自动带项目名与日期</span>
          </div>
        </div>
        <div className="spacer" />
        <Badge tone="run">{chapters.length} 集</Badge>
        <Badge tone="ok">{project.stats.generated_count} 条已生成</Badge>

      </header>

      <div className="delivery-grid">
        <section className="panel delivery-config">
          <div className="panel-head">
            <Package size={14} style={{ color: 'var(--accent)' }} /> 交付选项
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => setItems(new Set(ITEMS.map((i) => i.key)))}>全选</button>
            <button className="btn sm ghost" onClick={() => setItems(new Set())}>清空</button>
          </div>
          <div className="deliverable-list">
            {ITEMS.map((item) => (
              <label key={item.key} className={classNames('deliverable', items.has(item.key) && 'active')}>
                <input type="checkbox" checked={items.has(item.key)} onChange={() => toggleItem(item.key)} />
                <span className="deliverable-icon">{item.icon}</span>
                <span className="deliverable-text">
                  <b>{item.label}</b>
                  <span>{item.desc}</span>
                </span>
              </label>
            ))}
          </div>

          <div className="delivery-chapters">
            <div className="delivery-section-title">
              <Clapperboard size={13} /> 交付范围
              <span className="dim">{selectedShots} 条分镜 · 约 {formatDuration(selectedDuration)}</span>
            </div>
            <div className="chapter-checks">
              {chapters.map((chapter) => (
                <label key={chapter.id} className="chapter-check">
                  <input type="checkbox" checked={selectedChapters.has(chapter.id)} onChange={() => toggleChapter(chapter.id)} />
                  <span>第 {chapter.no} 集 · {chapter.title ?? '未命名'}</span>
                  <span className="dim">{chapter.shot_count} 条</span>
                </label>
              ))}
              {!chapters.length ? <div className="dim" style={{ fontSize: 11.5 }}>还没有剧集</div> : null}
            </div>
          </div>

          <div className="delivery-actions">
            <div className="delivery-estimate">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="dim">画面完成度</span>
                <span className="mono">{percent(project.stats.generated_count, Math.max(1, project.stats.shot_count))}%</span>
              </div>
              <Progress value={percent(project.stats.generated_count, Math.max(1, project.stats.shot_count))} />
            </div>
            <button className="btn primary block lg" onClick={runExport} disabled={busy || !items.size}>
              {busy ? <span className="spinner" /> : <Package size={15} />}
              {busy ? '正在打包并合成 mp4…' : '生成交付包'}
            </button>
            <span className="dim" style={{ fontSize: 10.5, textAlign: 'center' }}>
              含 mp4 合成时可能需要 30–60 秒；演示产物会以静帧 + 运镜补齐为视频并烧录字幕。
            </span>
          </div>
        </section>

        <section className="delivery-result">
          {result ? (
            <div className="panel package-card">
              <div className="panel-head">
                <Layers size={14} style={{ color: 'var(--ok)' }} /> 最新交付包
                <div className="spacer" />
                <Badge tone="ok">已生成</Badge>
              </div>
              <div className="package-body">
                <div className="package-main">
                  <div className="package-icon"><Package size={20} /></div>
                  <div style={{ minWidth: 0 }}>
                    <b className="ellipsis">{result.label}</b>
                    <span className="dim">{formatBytes(result.file_size)} · {formatDateTime(result.created_at)}</span>
                  </div>
                  <div className="spacer" />
                  <a className="btn primary sm" href={downloadUrl ?? '#'} download>
                    <Download size={13} /> 下载 zip
                  </a>
                </div>
                <div className="package-files">
                  {[...(result.video_path ? ['成片.mp4'] : []), '成片.html', '分镜表.csv', '字幕.srt', '台词.txt', '素材清单.json', 'shots/'].map((file) => (
                    <span key={file} className="package-file">
                      {file}
                    </span>
                  ))}
                </div>
                <div className="package-preview">
                  <div className="package-preview__head">
                    <span><Play size={12} /> 成片预览</span>
                    <div className="spacer" />
                    <button className="btn sm ghost" onClick={() => setPreviewOpen((v) => !v)}>{previewOpen ? '收起' : '展开'}</button>
                    <a className="btn sm ghost" href={previewUrl ?? '#'} target="_blank" rel="noreferrer">
                      <ExternalLink size={12} /> 新窗口打开
                    </a>
                  </div>
                  {previewOpen && videoUrl ? (
                    <video className="delivery-video" src={videoUrl} controls playsInline preload="metadata" />
                  ) : previewOpen && previewUrl ? (
                    <iframe title="成片预览" src={previewUrl} className="delivery-frame" />
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div className="panel package-card package-empty">
              <Empty
                icon={Layers}
                title="还没有生成交付包"
                description="勾选左侧交付物与剧集范围，30 秒内产出一份可直接给甲方看的交付物。"
              />
            </div>
          )}

          <div className="panel delivery-history">
            <div className="panel-head">
              <FileText size={14} style={{ color: 'var(--muted)' }} /> 导出历史
              <div className="spacer" />
              <span className="dim">{history.data?.length ?? 0} 条</span>
            </div>
            {history.loading ? <div className="dim" style={{ padding: 16, fontSize: 12 }}><Loader2 size={12} className="spin" /> 载入…</div> : null}
            <div className="history-list">
              {(history.data ?? []).map((record) => (
                <div className="history-row" key={record.id}>
                  <div className="history-icon"><FileText size={14} /></div>
                  <div className="history-meta">
                    <b className="ellipsis">{record.label}</b>
                    <span className="dim">{formatDateTime(record.created_at)} · {formatBytes(record.file_size)}</span>
                  </div>
                  <div className="spacer" />
                  {record.video_path || record.folder_path ? (
                    <a className="icon-btn" href={fileUrl(project.id, record.video_path ?? `${record.folder_path}/成片.html`)} target="_blank" rel="noreferrer" title="打开成片">
                      <ExternalLink size={14} />
                    </a>
                  ) : null}
                  <a className="icon-btn" href={fileUrl(project.id, record.path, true)} download title="下载">
                    <Download size={14} />
                  </a>
                  <button className="icon-btn danger" onClick={() => void removeRecord(record)} title="删除记录">
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
              {!history.loading && !(history.data ?? []).length ? (
                <div className="dim" style={{ padding: 18, fontSize: 11.5 }}>还没有导出记录</div>
              ) : null}
            </div>
          </div>
        </section>
      </div>
      {confirmNode}
    </div>
  );
}
