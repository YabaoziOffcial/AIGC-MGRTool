import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clipboard,
  FolderOpen,
  Palette,
  Save,
  Settings2,
  Trash2,
  Wand2,
} from 'lucide-react';
import type { AspectRatio, GenMode, ProjectSummary } from '../../../shared/types.ts';
import { ASPECT_RATIOS, GEN_MODES, MODELS, STYLES } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { classNames, formatBytes, formatDateTime } from '../../lib/format.ts';
import { navigate } from '../../lib/router.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Field, useConfirm } from '../../components/ui.tsx';
import './settings.css';

export function ProjectSettings({ project, onSaved }: { project: ProjectSummary; onSaved: () => void }) {
  const toast = useApp((s) => s.toast);
  const refreshProjects = useApp((s) => s.refreshProjects);
  const { confirm, node: confirmNode } = useConfirm();
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description);
  const [genre, setGenre] = useState(project.genre);
  const [style, setStyle] = useState(project.style_preset ?? 'rain-neon');
  const [ratio, setRatio] = useState<AspectRatio>(project.aspect_ratio);
  const [imageModel, setImageModel] = useState(project.default_image_model);
  const [videoModel, setVideoModel] = useState(project.default_video_model);
  const [mode, setMode] = useState<GenMode>(project.default_video_mode);
  const [duration, setDuration] = useState(project.default_duration_sec);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(project.name);
    setDescription(project.description);
    setGenre(project.genre);
    setStyle(project.style_preset ?? 'rain-neon');
    setRatio(project.aspect_ratio);
    setImageModel(project.default_image_model);
    setVideoModel(project.default_video_model);
    setMode(project.default_video_mode);
    setDuration(project.default_duration_sec);
  }, [project.id, project.updated_at]);

  const dirty = useMemo(
    () =>
      name !== project.name ||
      description !== project.description ||
      genre !== project.genre ||
      style !== (project.style_preset ?? 'rain-neon') ||
      ratio !== project.aspect_ratio ||
      imageModel !== project.default_image_model ||
      videoModel !== project.default_video_model ||
      mode !== project.default_video_mode ||
      duration !== project.default_duration_sec,
    [name, description, genre, style, ratio, imageModel, videoModel, mode, duration, project],
  );

  const save = async () => {
    if (!name.trim()) {
      toast('项目名不能为空', 'warn');
      return;
    }
    setBusy(true);
    try {
      await api.projects.update(project.id, {
        name: name.trim(),
        description,
        genre,
        style_preset: style,
        aspect_ratio: ratio,
        default_image_model: imageModel,
        default_video_model: videoModel,
        default_video_mode: mode,
        default_duration_sec: duration,
      });
      await refreshProjects();
      onSaved();
      toast('项目设置已保存', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };

  const removeProject = async () => {
    const ok = await confirm({
      title: `删除项目「${project.name}」？`,
      message: '项目文件夹会被移动到 data/trash/，其中的分镜、资产与渲染文件会一起离开工作台。',
      confirmText: '移入废纸篓',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.projects.remove(project.id);
      await refreshProjects();
      navigate('/');
      toast('项目已移入废纸篓', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    }
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">项目设置</h1>
          <div className="page-sub">
            项目级默认值：新建分镜会继承这里的模型、模式与时长。
            <span className="dim">资产与分镜的引用关系不受影响</span>
          </div>
        </div>
        <div className="spacer" />
        {dirty ? <Badge tone="warn">有未保存修改</Badge> : <Badge tone="ok" dot>已同步</Badge>}
        <button className="btn primary" onClick={save} disabled={!dirty || busy}>
          {busy ? <span className="spinner" /> : <Save size={14} />} 保存设置
        </button>
      </header>

      <div className="settings-stack">
        <section className="panel pad">
          <h3 className="settings-h"><FolderOpen size={14} /> 基本信息</h3>
          <div className="form-grid" style={{ marginTop: 10 }}>
            <Field label="项目名" className="span-2">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="题材">
              <input className="input" value={genre} onChange={(e) => setGenre(e.target.value)} />
            </Field>
            <Field label="画幅比例">
              <select className="select" value={ratio} onChange={(e) => setRatio(e.target.value as AspectRatio)}>
                {ASPECT_RATIOS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </select>
            </Field>
            <Field label="项目简介" className="span-2">
              <textarea className="textarea" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
            </Field>
          </div>
        </section>

        <section className="panel pad">
          <h3 className="settings-h"><Palette size={14} /> 默认画风</h3>
          <div className="style-picker" style={{ marginTop: 10 }}>
            {STYLES.map((s) => (
              <button key={s.id} type="button" className={classNames('style-tile', style === s.id && 'active')} onClick={() => setStyle(s.id)}>
                <span className="style-swatch" style={{ background: `linear-gradient(140deg, ${s.gradient[0]}, ${s.gradient[1]} 60%, ${s.gradient[2]})` }} />
                <span className="style-name">{s.name}</span>
                <span className="style-desc">{s.description}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="panel pad">
          <h3 className="settings-h"><Settings2 size={14} /> 默认生成参数</h3>
          <div className="form-grid" style={{ marginTop: 10 }}>
            <Field label="默认图片模型">
              <select className="select" value={imageModel} onChange={(e) => setImageModel(e.target.value)}>
                {MODELS.filter((m) => m.kind === 'image').map((m) => (
                  <option key={m.key} value={m.key}>{m.name}{m.status === 'demo' ? ' · 演示' : m.status === 'needs_key' ? ' · 待接入' : ''}</option>
                ))}
              </select>
            </Field>
            <Field label="默认视频模型">
              <select className="select" value={videoModel} onChange={(e) => setVideoModel(e.target.value)}>
                {['local', 'cloud'].map((channel) => (
                  <optgroup key={channel} label={channel === 'local' ? '本地通道' : '云端通道'}>
                    {MODELS.filter((m) => m.kind === 'video' && m.channel === channel).map((m) => (
                      <option key={m.key} value={m.key}>{m.name}{m.status === 'demo' ? ' · 演示' : m.status === 'needs_key' ? ' · 待接入' : ''}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="默认生成模式">
              <select className="select" value={mode} onChange={(e) => setMode(e.target.value as GenMode)}>
                {GEN_MODES.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
              </select>
            </Field>
            <Field label={`默认时长 · ${duration}s`}>
              <input type="range" min={3} max={30} value={duration} onChange={(e) => setDuration(Number(e.target.value))} style={{ marginTop: 10 }} />
            </Field>
          </div>
          <p className="settings-note">
            <Wand2 size={12} /> 分镜生成时，「项目默认 → 最近使用 → 单镜头覆盖」三级生效；单镜头覆盖只影响那一条。
          </p>
        </section>

        <section className="panel pad">
          <h3 className="settings-h"><FolderOpen size={14} /> 项目位置</h3>
          <div className="path-box">
            <span className="mono">{project.root_path}</span>
            <button className="icon-btn" title="复制路径" onClick={() => navigator.clipboard?.writeText(project.root_path).then(() => toast('路径已复制', 'ok'))}>
              <Clipboard size={14} />
            </button>
          </div>
          <dl className="kv settings-kv" style={{ marginTop: 12 }}>
            <dt>创建时间</dt>
            <dd>{formatDateTime(project.created_at)}</dd>
            <dt>最近打开</dt>
            <dd>{project.last_opened_at ? formatDateTime(project.last_opened_at) : '—'}</dd>
            <dt>占用空间</dt>
            <dd>{formatBytes(project.stats.storage_bytes)}</dd>
            <dt>分镜 / 资产</dt>
            <dd>{project.stats.shot_count} 条 / {project.stats.asset_count} 个</dd>
          </dl>
        </section>

        <section className="panel pad danger-zone">
          <h3 className="settings-h" style={{ color: 'var(--err)' }}><AlertTriangle size={14} /> 危险操作</h3>
          <div className="settings-row">
            <div>
              <b>移除项目</b>
              <span className="dim">移动到 data/trash/，可在文件管理器恢复，不会立即销毁</span>
            </div>
            <button className="btn sm danger" onClick={removeProject}><Trash2 size={13} /> 移入废纸篓</button>
          </div>
        </section>
      </div>
      {confirmNode}
    </div>
  );
}
