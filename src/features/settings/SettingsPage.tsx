import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Check,
  Clipboard,
  Cpu,
  Download,
  ExternalLink,
  FolderOpen,
  HardDrive,
  Keyboard,
  Layers,
  Loader2,
  RefreshCw,
  Route,
  Settings as SettingsIcon,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import type { AppBootstrap, ModelsResponse, PublicModelConfig } from '../../../shared/types.ts';
import { MODELS, SHORTCUTS } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/hooks.ts';
import { classNames } from '../../lib/format.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Field, Loading, Switch } from '../../components/ui.tsx';
import './settings.css';

type Tab = 'general' | 'models' | 'shortcuts' | 'diagnostics' | 'roadmap' | 'about';

const TABS: { key: Tab; label: string; icon: React.ReactNode }[] = [
  { key: 'general', label: '通用', icon: <SettingsIcon size={15} /> },
  { key: 'models', label: '模型管理', icon: <Cpu size={15} /> },
  { key: 'shortcuts', label: '快捷键', icon: <Keyboard size={15} /> },
  { key: 'diagnostics', label: '日志与诊断', icon: <Activity size={15} /> },
  { key: 'roadmap', label: '路线图', icon: <Route size={15} /> },
  { key: 'about', label: '关于', icon: <BookOpen size={15} /> },
];

const ROADMAP: { title: string; desc: string; batch: string }[] = [
  { title: '真实模型接入', desc: 'ComfyUI / 即梦 Seedream / Seedance / 可灵 API，本地云双通道自动回落', batch: '下一批' },
  { title: 'ffmpeg 合成与导出', desc: '真实 mp4 成片、首尾帧抽帧、字幕烧录、Ken Burns animatic', batch: '下一批' },
  { title: '版本并排对比播放', desc: '同步时间轴的双播放器、快捷键切版本、帧批注', batch: '下一批' },
  { title: '画布自动布局 / 分组', desc: '按连线分层排布、对齐参考线、分组折叠、小地图交互', batch: '下一批' },
  { title: '撤销栈', desc: '画布与分镜 50 步撤销，粒度是「一次用户动作」', batch: '下一批' },
  { title: '智能切镜', desc: 'PySceneDetect 按镜头切分视频，自动生成分镜草稿', batch: '后续' },
  { title: 'TTS 配音 / 人声分离', desc: '台词生成配音、Demucs 分离人声与背景，改台词不用重拍', batch: '后续' },
  { title: '跨集移动 / 合并 / 拆分', desc: '多选跨集拖拽、按句拆分镜头、合并相邻镜头', batch: '后续' },
  { title: 'PDF 分镜表 / 审片批注', desc: '可交付 PDF、帧批注挂在镜头上而不是聊天里', batch: '后续' },
  { title: '桌面壳打包', desc: 'Tauri / Electron 包装、系统托盘、文件关联、开机自启', batch: '后续' },
];

export function SettingsPage() {
  const boot = useAsync<AppBootstrap>(() => api.bootstrap(), []);
  const [tab, setTab] = useState<Tab>(() => {
    const q = window.location.hash.split('?')[1];
    const requested = new URLSearchParams(q ?? '').get('tab');
    return (TABS.some((t) => t.key === requested) ? requested : 'general') as Tab;
  });
  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">设置</h1>
          <div className="page-sub">全局偏好、模型状态、日志与路线图。项目级参数在项目设置里。</div>
        </div>
      </header>
      <div className="settings-layout">
        <nav className="settings-nav">
          {TABS.map((item) => (
            <button key={item.key} className={classNames('settings-nav-item', tab === item.key && 'active')} onClick={() => setTab(item.key)}>
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
        <div className="settings-content">
          {tab === 'general' ? <GeneralTab boot={boot.data} /> : null}
          {tab === 'models' ? <ModelsTab /> : null}
          {tab === 'shortcuts' ? <ShortcutsTab /> : null}
          {tab === 'diagnostics' ? <DiagnosticsTab /> : null}
          {tab === 'roadmap' ? <RoadmapTab /> : null}
          {tab === 'about' ? <AboutTab boot={boot.data} /> : null}
        </div>
      </div>
    </div>
  );
}

function GeneralTab({ boot }: { boot: AppBootstrap | null }) {
  const settings = useApp((s) => s.settings);
  const setSettings = useApp((s) => s.setSettings);
  const toast = useApp((s) => s.toast);

  return (
    <div className="settings-stack">
      <section className="panel pad">
        <h3 className="settings-h">本地环境</h3>
        <dl className="kv settings-kv">
          <dt>数据目录</dt>
          <dd className="mono">{boot?.app.data_dir ?? '—'}</dd>
          <dt>Node</dt>
          <dd className="mono">{boot?.app.node_version ?? '—'}</dd>
          <dt>版本</dt>
          <dd className="mono">{boot?.app.name} v{boot?.app.version ?? '0.1.0'}</dd>
          <dt>启动时间</dt>
          <dd>{boot ? new Date(boot.app.started_at).toLocaleString('zh-CN') : '—'}</dd>
        </dl>
        <div className="row" style={{ gap: 8, marginTop: 12 }}>
          <button
            className="btn sm ghost"
            onClick={() => navigator.clipboard?.writeText(boot?.app.data_dir ?? '').then(() => toast('数据目录已复制', 'ok'))}
          >
            <Clipboard size={13} /> 复制数据目录
          </button>
          <span className="dim" style={{ fontSize: 11 }}>
            项目文件夹可整体拷贝到另一台机器，双击打开即恢复（需重配模型路径）
          </span>
        </div>
      </section>

      <section className="panel pad">
        <h3 className="settings-h">任务队列</h3>
        <div className="settings-row">
          <div>
            <b>视频并发</b>
            <span className="dim">单卡通常保持 1，多卡或云 API 可提高</span>
          </div>
          <div className="slider-field">
            <input
              type="range"
              min={1}
              max={4}
              value={settings.concurrency_video}
              onChange={(e) => void setSettings({ concurrency_video: Number(e.target.value) })}
            />
            <span className="mono">{settings.concurrency_video}</span>
          </div>
        </div>
        <div className="settings-row">
          <div>
            <b>图片并发</b>
            <span className="dim">轻量模型可以同时跑 2~3 个</span>
          </div>
          <div className="slider-field">
            <input
              type="range"
              min={1}
              max={6}
              value={settings.concurrency_image}
              onChange={(e) => void setSettings({ concurrency_image: Number(e.target.value) })}
            />
            <span className="mono">{settings.concurrency_image}</span>
          </div>
        </div>
        <div className="settings-row">
          <div>
            <b>自动保存</b>
            <span className="dim">剧本、分镜提示词、画布位置在停止输入后自动落库</span>
          </div>
          <Switch checked={settings.auto_save} onChange={(v) => void setSettings({ auto_save: v })} />
        </div>
        <div className="settings-row">
          <div>
            <b>降低动效</b>
            <span className="dim">关闭播放器 Ken Burns 与节点动画（弱机器更顺滑）</span>
          </div>
          <Switch checked={settings.reduce_motion} onChange={(v) => void setSettings({ reduce_motion: v })} />
        </div>
      </section>

      <section className="panel pad">
        <h3 className="settings-h">新项目默认值</h3>
        <Field label="默认画幅比例">
          <select className="select" style={{ maxWidth: 220 }} value={settings.default_aspect} onChange={(e) => void setSettings({ default_aspect: e.target.value as never })}>
            <option value="16:9">16:9 横屏（短剧平台主推）</option>
            <option value="9:16">9:16 竖屏</option>
            <option value="1:1">1:1 方屏</option>
            <option value="4:3">4:3 经典</option>
            <option value="3:4">3:4 竖构图</option>
          </select>
        </Field>
        <p className="settings-note">
          <Zap size={12} /> 演示引擎默认开启：未接入真实模型时，所有生成由内置程序化渲染器产出占位素材，参数快照与版本记录照常工作。
        </p>
      </section>
    </div>
  );
}

function ModelsTab() {
  const toast = useApp((s) => s.toast);
  const [kind, setKind] = useState<'image' | 'video'>('image');
  const [data, setData] = useState<ModelsResponse | null>(null);
  const [keyInput, setKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState<'comfy' | 'cloud' | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latency_ms: number } | null>(null);

  useEffect(() => {
    void api.models
      .list()
      .then(setData)
      .catch((err) => toast((err as Error).message, 'err'));
  }, [toast]);

  const config = data?.config ?? null;
  const models = (data?.models ?? MODELS).filter((m) => m.kind === kind);
  const patchConfig = (patch: Partial<PublicModelConfig>) =>
    setData((prev) => (prev ? { ...prev, config: { ...prev.config, ...patch } } : prev));

  const save = async () => {
    if (!config) return;
    setSaving(true);
    try {
      const next = await api.models.saveConfig({ ...config, cloud_api_key: keyInput || undefined });
      setData(next);
      setKeyInput('');
      toast('模型配置已保存', 'ok');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setSaving(false);
    }
  };

  const runTest = async (channel: 'comfy' | 'cloud') => {
    setTesting(channel);
    setTestResult(null);
    try {
      const result = await api.models.test(channel);
      setTestResult(result);
      toast(result.ok ? result.message : result.message, result.ok ? 'ok' : 'err');
    } catch (err) {
      toast((err as Error).message, 'err');
    } finally {
      setTesting(null);
    }
  };

  return (
    <div className="settings-stack">
      <div className="models-banner">
        <Sparkles size={16} />
        <div>
          <b>真实模型接入（本地 ComfyUI / 云端 API）</b>
          <span>配置后生成会调用真实模型并写入产物；未配置或关闭开关时自动回落到演示引擎，链路不受影响。</span>
        </div>
      </div>

      {config ? (
        <section className="panel pad">
          <div className="row" style={{ gap: 10 }}>
            <Cpu size={15} />
            <b>本地通道 · ComfyUI</b>
            <div className="spacer" />
            <Switch checked={config.comfy_enabled} onChange={(v) => patchConfig({ comfy_enabled: v })} label="启用 ComfyUI" />
          </div>
          {config.comfy_enabled ? (
            <div className="model-connect">
              <Field label="ComfyUI 地址" hint="默认 http://127.0.0.1:8188，需要 ComfyUI 以 --listen 启动">
                <input className="input" value={config.comfy_url} onChange={(e) => patchConfig({ comfy_url: e.target.value })} placeholder="http://127.0.0.1:8188" />
              </Field>
              <Field
                label="工作流模板（ComfyUI API 格式 JSON）"
                hint="流程：/prompt 提交 → /history 轮询 → /view 下载。占位符：{{prompt}} {{negative}} {{seed}} {{width}} {{height}} {{duration}} {{ratio}}"
              >
                <textarea
                  className="input mono"
                  rows={7}
                  value={config.comfy_workflow}
                  onChange={(e) => patchConfig({ comfy_workflow: e.target.value })}
                  placeholder='{"3":{"class_type":"KSampler","inputs":{"seed":{{seed}},"steps":20}},"6":{"class_type":"CLIPTextEncode","inputs":{"text":"{{prompt}}"}}}'
                />
              </Field>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn sm" disabled={testing === 'comfy'} onClick={() => void runTest('comfy')}>
                  {testing === 'comfy' ? <Loader2 size={12} className="spin" /> : <Activity size={12} />} 测试连接
                </button>
                <span className="dim">当前：{config.comfy_enabled ? '已启用（模板为空时不参与）' : '已关闭'}</span>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <Loading />
      )}

      {config ? (
        <section className="panel pad">
          <div className="row" style={{ gap: 10 }}>
            <Route size={15} />
            <b>云端通道 · {config.cloud_provider === 'ark' ? '火山方舟' : 'OpenAI 兼容'}</b>
            <div className="spacer" />
            <Switch checked={config.cloud_enabled} onChange={(v) => patchConfig({ cloud_enabled: v })} label="启用云端 API" />
          </div>
          {config.cloud_enabled ? (
            <div className="model-connect">
              <div className="model-connect__grid">
                <Field label="Provider">
                  <select className="select" value={config.cloud_provider} onChange={(e) => patchConfig({ cloud_provider: e.target.value as 'ark' | 'openai' })}>
                    <option value="ark">火山方舟（Seedream / Seedance）</option>
                    <option value="openai">OpenAI 兼容（images / videos）</option>
                  </select>
                </Field>
                <Field label="API Base URL">
                  <input className="input" value={config.cloud_base_url} onChange={(e) => patchConfig({ cloud_base_url: e.target.value })} />
                </Field>
                <Field label={`API Key${config.cloud_api_key_set ? '（已保存，留空不修改）' : ''}`}>
                  <input className="input" type="password" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} placeholder={config.cloud_api_key_set ? '••••••••' : '粘贴 API Key'} />
                </Field>
                <Field label="图片模型 ID">
                  <input className="input" value={config.cloud_image_model} onChange={(e) => patchConfig({ cloud_image_model: e.target.value })} placeholder="例如 doubao-seedream-4-0-250828" />
                </Field>
                <Field label="视频模型 ID">
                  <input className="input" value={config.cloud_video_model} onChange={(e) => patchConfig({ cloud_video_model: e.target.value })} placeholder="例如 doubao-seedance-1-0-pro-250528" />
                </Field>
                <Field label="对话模型 ID（画布助手）">
                  <input className="input" value={config.cloud_chat_model} onChange={(e) => patchConfig({ cloud_chat_model: e.target.value })} placeholder="留空默认 deepseek-chat" />
                </Field>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <button className="btn sm" disabled={testing === 'cloud'} onClick={() => void runTest('cloud')}>
                  {testing === 'cloud' ? <Loader2 size={12} className="spin" /> : <Activity size={12} />} 测试连接
                </button>
                <span className="dim">Key 只保存在本机 data/models.json，不会上传到其他服务。</span>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      {config ? (
        <section className="panel pad">
          <div className="row" style={{ gap: 10 }}>
            <Terminal size={15} />
            <b>Tai CLI 通道 · 本机命令行出图</b>
            <div className="spacer" />
            <Switch checked={config.tai_enabled} onChange={(v) => patchConfig({ tai_enabled: v })} label="启用 Tai 通道" />
          </div>
          {config.tai_enabled ? (
            <div className="model-connect">
              <div className="model-connect__grid">
                <Field label="tai 命令" hint="留空则用 PATH 里的 tai；Windows 一般无需填写">
                  <input
                    className="input"
                    value={config.tai_command}
                    onChange={(e) => patchConfig({ tai_command: e.target.value })}
                    placeholder="tai"
                  />
                </Field>
              </div>
              <span className="dim">
                走本机已登录的 Tai 出图（消耗 Tai 套餐额度，不占云端 API Key）。启用后「GPT Image 2.5（Tai）」「万相 2.7（Tai）」会变成可用，资产页、画布、MCP 都能直接选。
              </span>
            </div>
          ) : null}
        </section>
      ) : null}

      {testResult ? (
        <div className={classNames('models-test', testResult.ok ? 'ok' : 'err')}>
          {testResult.ok ? <Check size={13} /> : <Zap size={13} />} {testResult.message} · {testResult.latency_ms}ms
        </div>
      ) : null}

      <div className="row" style={{ gap: 8 }}>
        <button className="btn primary" disabled={!config || saving} onClick={() => void save()}>
          {saving ? <Loader2 size={13} className="spin" /> : <Check size={13} />} 保存模型配置
        </button>
        <span className="dim">保存后新任务生效；已排队任务按提交时的配置执行。</span>
      </div>

      <div className="seg">
        <button className={classNames(kind === 'image' && 'active')} onClick={() => setKind('image')}>图片模型</button>
        <button className={classNames(kind === 'video' && 'active')} onClick={() => setKind('video')}>视频模型</button>
      </div>
      <div className="model-grid">
        {models.map((model) => (
          <div className="model-card" key={model.key}>
            <div className="model-card__head">
              <div className="model-logo" style={{ background: model.channel === 'local' ? 'rgba(34,211,238,.12)' : 'rgba(124,92,255,.14)', color: model.channel === 'local' ? 'var(--accent-2)' : '#a48bff' }}>
                <Cpu size={16} />
              </div>
              <div style={{ minWidth: 0 }}>
                <b className="ellipsis">{model.name}</b>
                <span className="dim">{model.vendor}</span>
              </div>
              <div className="spacer" />
              <Badge tone={model.status === 'ready' ? 'ok' : model.status === 'demo' ? 'run' : model.status === 'needs_key' ? 'warn' : 'idle'}>
                {model.status === 'ready' ? '真实可用' : model.status === 'demo' ? '演示引擎' : model.status === 'needs_key' ? '待接入 API' : '未配置'}
              </Badge>
            </div>
            <p className="model-note">{model.note}</p>
            <div className="model-specs">
              {model.size_gb ? <span><HardDrive size={11} /> {model.size_gb} GB</span> : null}
              {model.vram_gb ? <span><Cpu size={11} /> {model.vram_gb} GB 显存</span> : null}
              {model.duration ? <span><Zap size={11} /> {model.duration[0]}–{model.duration[1]}s</span> : null}
              <span>预计 {model.eta_sec}s</span>
              <span>{model.price_per_sec ? `¥${model.price_per_sec}/s` : '本地算力'}</span>
            </div>
            <div className="model-foot">
              <span className="dim">能力：{model.supports.join(' · ')}</span>
              <Badge tone={model.status === 'ready' ? 'ok' : 'idle'}>{model.status === 'ready' ? '真实生成' : '自动回落演示'}</Badge>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ShortcutsTab() {
  return (
    <div className="settings-stack">
      {SHORTCUTS.map((group) => (
        <section className="panel pad" key={group.group}>
          <h3 className="settings-h">{group.group}</h3>
          <div className="shortcut-table">
            {group.items.map((item) => (
              <div className="shortcut-row" key={item.keys}>
                <span className="shortcut-desc">{item.desc}</span>
                <span className="shortcut-keys">
                  {item.keys.split(' ').map((key) => (
                    <span className="kbd" key={key}>{key}</span>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function DiagnosticsTab() {
  const toast = useApp((s) => s.toast);
  const [refresh, setRefresh] = useState(0);
  const logs = useAsync(() => api.diagnostics.logs(240), [refresh]);
  const [busy, setBusy] = useState(false);

  return (
    <div className="settings-stack">
      <section className="panel pad">
        <div className="row" style={{ gap: 8 }}>
          <h3 className="settings-h" style={{ margin: 0, flex: 1 }}>运行日志</h3>
          <button className="btn sm ghost" onClick={() => setRefresh((v) => v + 1)}><RefreshCw size={13} /> 刷新</button>
          <button
            className="btn sm primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const bundle = await api.diagnostics.bundle();
                toast('诊断包已生成', 'ok');
                window.open(bundle.url, '_blank');
              } catch (err) {
                toast((err as Error).message, 'err');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? <span className="spinner" /> : <Download size={13} />} 导出诊断包
          </button>
        </div>
        <p className="settings-note">诊断包包含 app 设置、项目 project.json、各项目数据库快照与最近日志，不包含大体积素材文件。</p>
        {logs.loading ? <Loading /> : (
          <pre className="log-view">{logs.data?.lines.slice(-240).join('\n') || '暂无日志'}</pre>
        )}
        <div className="log-files dim">
          日志目录：<span className="mono">{logs.data?.log_dir}</span>
        </div>
      </section>
    </div>
  );
}

function RoadmapTab() {
  return (
    <div className="settings-stack">
      <div className="models-banner">
        <Route size={16} />
        <div>
          <b>这一版是「能跑通全链路」的 v0.1</b>
          <span>下一批优先做「真实模型 + ffmpeg 合成 + 版本对比」，把演示占位替换成真素材。</span>
        </div>
      </div>
      <section className="panel pad">
        <h3 className="settings-h">待实现</h3>
        <div className="roadmap-list">
          {ROADMAP.map((item) => (
            <div className="roadmap-row" key={item.title}>
              <span className={classNames('roadmap-batch', item.batch === '下一批' ? 'next' : 'later')}>{item.batch}</span>
              <div>
                <b>{item.title}</b>
                <span className="dim">{item.desc}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function AboutTab({ boot }: { boot: AppBootstrap | null }) {
  return (
    <div className="settings-stack">
      <section className="panel pad about-card">
        <div className="about-mark"><Sparkles size={22} /></div>
        <div>
          <h2>AIGC管理工具</h2>
          <p className="muted">本地优先的 AIGC 短剧制片台 · v{boot?.app.version ?? '0.1.0'}</p>
        </div>
      </section>
      <section className="panel pad">
        <h3 className="settings-h">设计取舍</h3>
        <ul className="about-list">
          <li><Check size={12} /> 项目 = 文件夹：project.json + drama.db + assets / renders / exports</li>
          <li><Check size={12} /> 库只存指针，二进制落盘：可整包拷贝、可重建索引</li>
          <li><Check size={12} /> 引用是活的，快照是冻的：改资产不影响已生成版本</li>
          <li><Check size={12} /> 任务队列持久化：强杀重开自动对账，可重试不重复计费</li>
          <li><Check size={12} /> 一套分镜内核，表格 / 卡片两种视图</li>
          <li><Check size={12} /> 画布 stale 传播：上游更新只提示，不自动烧钱</li>
        </ul>
      </section>
      <section className="panel pad">
        <h3 className="settings-h">技术栈</h3>
        <div className="about-tech">
          <span>Node {boot?.app.node_version ?? ''}</span>
          <span>React 19</span>
          <span>TypeScript</span>
          <span>Vite</span>
          <span>node:sqlite</span>
          <span>零原生依赖</span>
        </div>
        <div className="row" style={{ gap: 10, marginTop: 12 }}>
          <a className="btn sm ghost" href="https://github.com/YabaoziOffcial/AIGC-MGRTool" target="_blank" rel="noreferrer">
            <ExternalLink size={13} /> GitHub 仓库
          </a>
          <span className="dim" style={{ fontSize: 11 }}>本地运行 · 无需登录 · 数据不出机器</span>
        </div>
      </section>
    </div>
  );
}
