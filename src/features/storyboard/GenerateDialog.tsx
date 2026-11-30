import { useEffect, useMemo, useState } from 'react';
import { Clapperboard, Info, Sparkles, Zap } from 'lucide-react';
import type { GenMode, ModelSpec, ShotWithVersions } from '../../../shared/types.ts';
import { ASPECT_RATIOS, GEN_MODES, MODELS } from '../../../shared/constants.ts';
import { api } from '../../lib/api.ts';
import { classNames, formatDuration, randomRequestId } from '../../lib/format.ts';
import { useApp } from '../../lib/store.ts';
import { Badge, Field, Modal, Switch } from '../../components/ui.tsx';
import { durationRange, modeAvailability, modelOf, quoteFor } from './utils.ts';

export function GenerateDialog({
  open,
  onClose,
  mode,
  shots,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  mode: 'single' | 'batch';
  shots: ShotWithVersions[];
  onDone: () => void;
}) {
  const toast = useApp((s) => s.toast);
  const [modelKey, setModelKey] = useState('demo-vid');
  const [modelList, setModelList] = useState<ModelSpec[]>(MODELS);
  const [genMode, setGenMode] = useState<GenMode>('first_frame');
  const [ratio, setRatio] = useState('16:9');
  const [duration, setDuration] = useState(5);
  const [seed, setSeed] = useState('');
  const [skipGenerated, setSkipGenerated] = useState(true);
  const [retryFailedOnly, setRetryFailedOnly] = useState(false);
  const [busy, setBusy] = useState(false);

  const shot = shots[0] ?? null;

  useEffect(() => {
    if (!open || !shot) return;
    setModelKey(shot.model_key ?? 'demo-vid');
    setGenMode(shot.gen_mode);
    setRatio(shot.aspect_ratio);
    setDuration(shot.duration_sec ?? 5);
    setSeed('');
    setSkipGenerated(true);
    setRetryFailedOnly(false);
  }, [open, shot?.id]);

  useEffect(() => {
    if (!open) return;
    void api.models
      .list()
      .then((result) => setModelList(result.models))
      .catch(() => undefined);
  }, [open]);

  const [minDur, maxDur] = durationRange(modelKey);
  const model = modelList.find((item) => item.key === modelKey) ?? modelOf(modelKey);
  const availability = shot ? modeAvailability(shot) : [];
  const unavailable = availability.find((a) => a.key === genMode && !a.available);

  const estimate = useMemo(() => {
    if (mode === 'single' && shot) {
      return quoteFor([{ duration_sec: duration, model_key: modelKey }]);
    }
    return quoteFor(shots.map((s) => ({ duration_sec: s.duration_sec, model_key: s.model_key })));
  }, [mode, shot, duration, modelKey, shots]);

  const submit = async () => {
    if (!shots.length) return;
    setBusy(true);
    try {
      if (mode === 'single' && shot) {
        await api.shots.generate(shot.id, {
          client_request_id: randomRequestId(),
          model_key: modelKey,
          gen_mode: genMode,
          duration_sec: Math.min(maxDur, Math.max(minDur, duration)),
          aspect_ratio: ratio as never,
          seed: seed.trim() ? Number(seed) : null,
        });
        toast(`已提交生成 · 预计 ${formatDuration(estimate.eta)}`, 'ok');
      } else {
        const result = await api.shots.generateBatch(shots[0].chapter_id, {
          client_request_id: randomRequestId(),
          shot_ids: shots.map((s) => s.id),
          skip_generated: skipGenerated,
          retry_failed_only: retryFailedOnly,
        });
        const skippedText = result.skipped.length ? `，跳过 ${result.skipped.length} 条` : '';
        toast(`已入队 ${result.tasks.length} 条${skippedText} · 预计 ${formatDuration(result.quote.eta_sec)}`, 'ok');
      }
      onDone();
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
      width={620}
      title={mode === 'single' ? `生成分镜 #${String(shot?.no ?? 0).padStart(2, '0')}` : `批量生成 ${shots.length} 条分镜`}
      description={mode === 'single' ? '参数会冻结进版本快照，之后可同参数重跑对比。' : '按分镜顺序入队，单卡串行执行，不阻塞界面。'}
      footer={
        <>
          <div className="dim" style={{ fontSize: 11.5 }}>
            {estimate.count} 条 · {estimate.seconds}s · 预计 {formatDuration(estimate.eta)}
            {model.price_per_sec ? ` · 约 ¥${estimate.cost.toFixed(2)}` : ` · 本地约 ${estimate.gpu}s GPU`}
          </div>
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy || Boolean(unavailable) || !shots.length} onClick={submit}>
            {busy ? <span className="spinner" /> : <Zap size={14} />}
            {mode === 'single' ? '提交生成' : '入队生成'}
          </button>
        </>
      }
    >
      {mode === 'single' && shot ? (
        <>
          <div className="gen-target">
            <div className="gen-thumb">
              <Clapperboard size={18} />
            </div>
            <div style={{ minWidth: 0 }}>
              <b>#{String(shot.no).padStart(2, '0')} · {shot.scene_name ?? '未命名场景'}</b>
              <div className="ellipsis dim" style={{ fontSize: 11.5 }}>{shot.prompt}</div>
            </div>
          </div>

          <div className="form-grid" style={{ marginTop: 14 }}>
            <Field label="视频模型" hint={model.note}>
              <select className="select" value={modelKey} onChange={(e) => { setModelKey(e.target.value); const [lo, hi] = durationRange(e.target.value); setDuration(Math.min(hi, Math.max(lo, duration))); }}>
                {['local', 'cloud'].map((channel) => (
                  <optgroup key={channel} label={channel === 'local' ? '本地通道' : '云端通道'}>
                    {modelList.filter((m) => m.kind === 'video' && m.channel === channel).map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.name}{m.status === 'demo' ? ' · 演示' : m.status === 'needs_key' ? ' · 待接入' : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label="画幅比例">
              <select className="select" value={ratio} onChange={(e) => setRatio(e.target.value)}>
                {ASPECT_RATIOS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
              </select>
            </Field>
            <Field label={`时长 · ${duration}s`} hint={`${model.name} 支持 ${minDur}–${maxDur}s`}>
              <input type="range" min={minDur} max={maxDur} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
            </Field>
            <Field label="种子（可选）" hint="留空由引擎随机，填定值可复现">
              <input className="input" placeholder="例如 88213" value={seed} onChange={(e) => setSeed(e.target.value.replace(/[^\d]/g, ''))} />
            </Field>
          </div>

          <div className="field" style={{ marginTop: 14 }}>
            <label>生成模式</label>
            <div className="mode-row">
              {availability.map((item) => {
                const meta = GEN_MODES.find((m) => m.key === item.key)!;
                return (
                  <button
                    key={item.key}
                    type="button"
                    className={classNames('mode-pill', genMode === item.key && 'active', !item.available && 'disabled')}
                    disabled={!item.available}
                    title={item.reason ?? meta.description}
                    onClick={() => setGenMode(item.key)}
                  >
                    <b>{meta.short}</b>
                    <span>{item.available ? meta.name : item.reason}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {model.status !== 'ready' ? (
            <div className="gen-notice">
              <Info size={14} />
              <span>
                {model.name} 尚未接入真实接口，本次由<strong>内置演示引擎</strong>产出占位素材；到「设置 → 模型管理」配置 ComfyUI 或云端 API 后即可生成真实视频。
              </span>
            </div>
          ) : null}
          {unavailable ? <div className="gen-notice warn"><Info size={14} />{unavailable.reason}</div> : null}
        </>
      ) : (
        <>
          <div className="batch-list">
            {shots.map((item) => (
              <div className="batch-row" key={item.id}>
                <span className="mono dim">#{String(item.no).padStart(2, '0')}</span>
                <span className="ellipsis" style={{ flex: 1 }}>{item.scene_name ?? '未命名'} · {item.prompt}</span>
                <Badge tone={item.status === 'failed' ? 'err' : item.versions.length ? 'ok' : 'idle'}>
                  {item.status === 'failed' ? '失败' : item.versions.length ? `${item.versions.length} 版` : '未生成'}
                </Badge>
                <span className="mono dim">{item.duration_sec}s</span>
              </div>
            ))}
          </div>
          <div className="batch-options">
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>跳过已有生成结果的分镜</span>
              <Switch checked={skipGenerated} onChange={setSkipGenerated} />
            </label>
            <label className="row" style={{ justifyContent: 'space-between' }}>
              <span>仅重跑失败的分镜</span>
              <Switch checked={retryFailedOnly} onChange={setRetryFailedOnly} />
            </label>
          </div>
          <div className="gen-notice">
            <Sparkles size={14} />
            <span>批量生成按顺序入队；命中相同目标与参数的任务会自动复用，不会重复计费。</span>
          </div>
        </>
      )}
    </Modal>
  );
}
