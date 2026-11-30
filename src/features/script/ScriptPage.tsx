import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  Clapperboard,
  FileText,
  Gauge,
  Loader2,
  MessageSquareQuote,
  Plus,
  RefreshCw,
  Save,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { ChapterListItem, ProjectSummary, StructureInsight } from '../../../shared/types.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { classNames, formatDuration, formatRelative, percent } from '../../lib/format.ts';
import { navigate, projectPath } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Empty, Progress, Segmented, Switch, useConfirm } from '../../components/ui.tsx';
import './script.css';

type SplitMode = 'paragraph' | 'sentence' | 'line' | 'duration';

const MODE_OPTIONS: { value: SplitMode; label: string; title: string }[] = [
  { value: 'paragraph', label: '按段落', title: '以空行分段，适合已有场次的剧本' },
  { value: 'sentence', label: '按句子', title: '每个句号切一条，适合快速铺镜头' },
  { value: 'line', label: '按行', title: '每行一条，适合逐行写的分场剧本' },
  { value: 'duration', label: '按目标时长', title: '按约 N 秒一条自动切分' },
];

export function ScriptPage({
  project,
  chapters,
  refreshChapters,
  activeChapterId,
  onActiveChapter,
}: {
  project: ProjectSummary;
  chapters: ChapterListItem[];
  refreshChapters: () => void;
  refreshProject: () => void;
  activeChapterId: string | null;
  onActiveChapter: (id: string) => void;
}) {
  const toast = useApp((s) => s.toast);
  const { confirm, node: confirmNode } = useConfirm();
  const chapter = chapters.find((c) => c.id === activeChapterId) ?? chapters[0] ?? null;
  const [draft, setDraft] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [mode, setMode] = useState<SplitMode>('paragraph');
  const [targetSeconds, setTargetSeconds] = useState(5);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [splitting, setSplitting] = useState(false);
  const [creating, setCreating] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chapterRef = useRef<ChapterListItem | null>(null);

  useEffect(() => {
    if (!chapter) return;
    chapterRef.current = chapter;
    setDraft(chapter.content_text ?? '');
    setTitleDraft(chapter.title ?? '');
    setDirty(false);
    setSavedAt(chapter.updated_at);
  }, [chapter?.id]);

  const insight = useAsync<StructureInsight>(() => api.projects.insights(project.id, chapter?.id), [project.id, chapter?.id, savedAt]);

  const save = useCallback(
    async (text: string, title?: string) => {
      const target = chapterRef.current;
      if (!target) return;
      setSaving(true);
      try {
        await api.chapters.update(target.id, { content_text: text, ...(title !== undefined ? { title } : {}) });
        setSavedAt(Date.now());
        setDirty(false);
        refreshChapters();
      } catch (err) {
        toast((err as Error).message, 'err');
      } finally {
        setSaving(false);
      }
    },
    [refreshChapters, toast],
  );

  const scheduleSave = (text: string) => {
    setDraft(text);
    setDirty(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void save(text), 900);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save(draft, titleDraft);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [draft, titleDraft, save]);

  const createChapter = async () => {
    setCreating(true);
    try {
      const created = await api.chapters.create(project.id);
      await refreshChapters();
      onActiveChapter(created.id);
      toast(`已创建第 ${created.no} 集`, 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setCreating(false);
    }
  };

  const deleteChapter = async (target: ChapterListItem) => {
    const ok = await confirm({
      title: `删除「${target.title ?? `第 ${target.no} 集`}」？`,
      message: `这一集的 ${target.shot_count} 条分镜与生成记录会一起删除（素材库中的资产不受影响）。`,
      confirmText: '删除剧集',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.chapters.remove(target.id);
      await refreshChapters();
      toast('剧集已删除', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  const split = async () => {
    if (!chapter) return;
    if (!draft.trim()) {
      toast('剧本还是空的，先写点内容', 'warn');
      return;
    }
    if (replaceExisting && chapter.shot_count > 0) {
      const ok = await confirm({
        title: '替换现有分镜？',
        message: `当前这一集已有 ${chapter.shot_count} 条分镜，拆分后会先清空再重建，已生成的版本文件会被移除。`,
        confirmText: '替换并拆分',
        danger: true,
      });
      if (!ok) return;
    } else if (chapter.shot_count > 0) {
      const ok = await confirm({
        title: '追加拆分结果？',
        message: `当前已有 ${chapter.shot_count} 条分镜，新拆出的镜头会追加在末尾。想覆盖请打开「替换现有分镜」。`,
        confirmText: '追加',
      });
      if (!ok) return;
    }
    setSplitting(true);
    try {
      await save(draft, titleDraft);
      const result = await api.chapters.split(chapter.id, { mode, target_seconds: targetSeconds, replace_existing: replaceExisting });
      await refreshChapters();
      toast(`已拆出 ${result.created} 条分镜`, 'ok');
      navigate(projectPath(project.id, 'storyboard', { chapter: chapter.id }));
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setSplitting(false);
    }
  };

  const totalChars = useMemo(() => draft.replace(/\s/g, '').length, [draft]);
  const insightData = insight.data;
  const generated = chapter?.generated_count ?? 0;

  return (
    <div className="page script-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">剧本</h1>
          <div className="page-sub">
            小说 / 大纲丢进来，先做结构体检，再一键拆成分镜。
            <span className="dim">自动保存 · ⌘S 立即保存</span>
          </div>
        </div>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => refreshChapters()}>
          <RefreshCw size={14} /> 刷新
        </button>
        <button className="btn primary" onClick={split} disabled={splitting || !chapter}>
          {splitting ? <span className="spinner" /> : <Scissors size={14} />}
          拆分为分镜
        </button>
      </header>

      <div className="script-layout">
        <aside className="chapter-rail panel">
          <div className="rail-head">
            <span>
              <FileText size={13} /> 剧集
            </span>
            <button className="icon-btn" title="新建剧集" onClick={createChapter} disabled={creating}>
              {creating ? <Loader2 size={14} className="spin" /> : <Plus size={15} />}
            </button>
          </div>
          <div className="chapter-list">
            {chapters.map((item) => (
              <div
                key={item.id}
                className={classNames('chapter-item', chapter?.id === item.id && 'active')}
                onClick={() => onActiveChapter(item.id)}
                role="button"
                tabIndex={0}
              >
                <div className="chapter-no">EP{String(item.no).padStart(2, '0')}</div>
                <div className="chapter-meta">
                  <b className="ellipsis">{item.title || `第 ${item.no} 集`}</b>
                  <span>
                    {item.shot_count} 条分镜 · {item.generated_count} 已生成
                  </span>
                </div>
                <button
                  className="icon-btn danger chapter-del"
                  title="删除剧集"
                  onClick={(e) => {
                    e.stopPropagation();
                    void deleteChapter(item);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
            {!chapters.length ? <div className="dim" style={{ padding: 14, fontSize: 12 }}>还没有剧集</div> : null}
          </div>
          <button className="btn ghost block" style={{ margin: 10 }} onClick={createChapter} disabled={creating}>
            <Plus size={14} /> 新建一集
          </button>
        </aside>

        <section className="script-editor panel">
          {chapter ? (
            <>
              <div className="editor-head">
                <input
                  className="editor-title"
                  value={titleDraft}
                  placeholder={`第 ${chapter.no} 集`}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void save(draft, titleDraft)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                />
                <Badge tone={chapter.status === 'done' ? 'ok' : chapter.status === 'writing' ? 'run' : 'idle'}>
                  {chapter.status === 'done' ? '已完成' : chapter.status === 'writing' ? '创作中' : '草稿'}
                </Badge>
                <div className="spacer" />
                <span className="save-state">
                  {saving ? (
                    <>
                      <Loader2 size={12} className="spin" /> 保存中…
                    </>
                  ) : dirty ? (
                    '有未保存修改'
                  ) : (
                    <>
                      <Check size={12} /> 已保存 {savedAt ? formatRelative(savedAt) : ''}
                    </>
                  )}
                </span>
                <button className="btn sm ghost" onClick={() => void save(draft, titleDraft)} disabled={saving}>
                  <Save size={13} /> 保存
                </button>
              </div>
              <textarea
                className="script-textarea"
                value={draft}
                placeholder={'在这里写剧本，或粘贴小说原文。\n\n【场景】老城巷口 · 夜 · 外\n雨下得很大，霓虹在积水里碎成一片……'}
                onChange={(e) => scheduleSave(e.target.value)}
                spellCheck={false}
              />
              <div className="editor-foot">
                <span className="dim">{totalChars.toLocaleString()} 字</span>
                <span className="dim">{draft.split('\n').filter((l) => l.trim()).length} 行</span>
                <span className="dim">预计 {insightData?.est_shots ?? '—'} 条分镜</span>
                <span className="dim">约 {formatDuration(insightData?.est_duration_sec ?? 0)}</span>
                <div className="spacer" />
                <button
                  className="btn sm"
                  onClick={() => navigate(projectPath(project.id, 'storyboard', { chapter: chapter.id }))}
                  disabled={!chapter.shot_count}
                >
                  <Clapperboard size={13} /> 打开分镜（{chapter.shot_count}）
                </button>
              </div>
            </>
          ) : (
            <Empty
              icon={FileText}
              title="先创建一集"
              description="每一集对应一份剧本，拆出的分镜都挂在剧集下。"
              action={
                <button className="btn primary" onClick={createChapter}>
                  <Plus size={14} /> 新建第 1 集
                </button>
              }
            />
          )}
        </section>

        <aside className="script-side">
          <section className="panel">
            <div className="panel-head">
              <Gauge size={14} style={{ color: 'var(--accent)' }} /> 结构体检
              <div className="spacer" />
              <button className="icon-btn" title="重新体检" onClick={() => insight.reload()}>
                <RefreshCw size={13} />
              </button>
            </div>
            <div className="insight-body">
              {insight.loading ? (
                <div className="skeleton" style={{ height: 120 }} />
              ) : insightData ? (
                <>
                  <ScoreBar label="开场钩子" value={insightData.hook_score} />
                  <ScoreBar label="反转密度" value={insightData.reversal_score} />
                  <ScoreBar label="节奏均衡" value={insightData.pacing_score} />
                  <div className="insight-meta">
                    <span><b>{insightData.scenes}</b> 场</span>
                    <span><b>{insightData.dialogues}</b> 句台词</span>
                    <span><b>{insightData.paragraphs}</b> 段</span>
                  </div>
                  <div className="insight-notes">
                    {insightData.notes.map((note, i) => (
                      <div className={classNames('insight-note', note.level)} key={i}>
                        {note.level === 'ok' ? <Check size={12} /> : note.level === 'bad' ? <Sparkles size={12} /> : <MessageSquareQuote size={12} />}
                        {note.text}
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <div className="dim" style={{ fontSize: 12 }}>写下内容后自动体检</div>
              )}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <Scissors size={14} style={{ color: 'var(--accent-2)' }} /> 拆分为分镜
            </div>
            <div className="split-body">
              <div className="field">
                <label>切分方式</label>
                <Segmented value={mode} onChange={setMode} options={MODE_OPTIONS.map((m) => ({ value: m.value, label: m.label, title: m.title }))} size="sm" />
              </div>
              {mode === 'duration' ? (
                <div className="field">
                  <label>每条目标时长 · {targetSeconds}s</label>
                  <input type="range" min={3} max={12} value={targetSeconds} onChange={(e) => setTargetSeconds(Number(e.target.value))} />
                </div>
              ) : null}
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="field-label">替换现有分镜</span>
                <Switch checked={replaceExisting} onChange={setReplaceExisting} label="替换现有分镜" />
              </div>
              <div className="split-estimate">
                预计拆出 <b>{insightData?.est_shots ?? '—'}</b> 条 · 约 <b>{formatDuration(insightData?.est_duration_sec ?? 0)}</b>
              </div>
              <button className="btn primary block" onClick={split} disabled={splitting || !chapter}>
                {splitting ? <span className="spinner" /> : <Scissors size={14} />} 开始拆分
              </button>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <ArrowRight size={14} style={{ color: 'var(--ok)' }} /> 下一步
            </div>
            <div className="next-steps">
              <div className={classNames('next-step', chapter?.content_text?.trim() && 'done')}>
                <span>{chapter?.content_text?.trim() ? <Check size={12} /> : '1'}</span>
                写好这一集的剧本
              </div>
              <div className={classNames('next-step', chapter?.shot_count ? 'done' : '')}>
                <span>{chapter?.shot_count ? <Check size={12} /> : '2'}</span>
                拆分成 {chapter?.shot_count || 'N'} 条分镜
              </div>
              <div className={classNames('next-step', generated > 0 && 'done')}>
                <span>{generated > 0 ? <Check size={12} /> : '3'}</span>
                生成画面并挑版本（{generated}/{chapter?.shot_count ?? 0}）
              </div>
              <Progress value={percent(generated, Math.max(1, chapter?.shot_count ?? 0))} />
              <button
                className="btn block"
                disabled={!chapter?.shot_count}
                onClick={() => chapter && navigate(projectPath(project.id, 'storyboard', { chapter: chapter.id }))}
              >
                去分镜工作台 <ArrowRight size={13} />
              </button>
            </div>
          </section>
        </aside>
      </div>
      {confirmNode}
    </div>
  );
}

function ScoreBar({ label, value }: { label: string; value: number }) {
  const tone = value >= 70 ? 'ok' : value >= 45 ? 'warn' : 'err';
  return (
    <div className="score-row">
      <span className="score-label">{label}</span>
      <div className="score-track">
        <i className={tone} style={{ width: `${value}%` }} />
      </div>
      <span className={classNames('score-value', tone)}>{value}</span>
    </div>
  );
}
