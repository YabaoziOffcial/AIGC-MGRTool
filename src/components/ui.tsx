import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  Search,
  X,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import { useApp, type Tone } from '../lib/store.ts';
import { classNames, formatBytes, formatDuration } from '../lib/format.ts';

/* ───────────────────────── 基础 ───────────────────────── */

export function Badge({ tone = 'idle', children, dot = false, className }: { tone?: Tone | 'run' | 'idle'; children: ReactNode; dot?: boolean; className?: string }) {
  return <span className={classNames('badge', tone, dot && 'dot', className)}>{children}</span>;
}

export function Progress({ value, tone = 'brand', height }: { value: number; tone?: 'brand' | 'ok' | 'err'; height?: number }) {
  return (
    <div className={classNames('progress', tone !== 'brand' && tone)} style={height ? { height } : undefined}>
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <span className="kbd">{children}</span>;
}

export function Field({ label, hint, children, className }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={classNames('field', className)}>
      <label>{label}</label>
      {children}
      {hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  className,
  autoFocus,
  onKeyDown,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <div style={{ position: 'relative' }} className={className}>
      <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--dim)' }} />
      <input
        className="input"
        style={{ paddingLeft: 30 }}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
}) {
  return (
    <div className="seg" style={size === 'sm' ? { padding: 2 } : undefined}>
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          title={opt.title}
          className={classNames(opt.value === value && 'active')}
          style={size === 'sm' ? { fontSize: 11.5, padding: '3px 9px' } : undefined}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={classNames('switch', checked && 'on')}
      onClick={() => onChange(!checked)}
    />
  );
}

/* ───────────────────────── 状态位 ───────────────────────── */

export function Empty({ icon: Icon, title, description, action }: { icon?: LucideIcon; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      {Icon ? (
        <div className="empty__icon">
          <Icon size={22} />
        </div>
      ) : null}
      <b>{title}</b>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}

export function Loading({ label = '加载中…' }: { label?: string }) {
  return (
    <div className="loading-block">
      <Loader2 size={16} className="spin" style={{ animation: 'spin 0.9s linear infinite' }} />
      {label}
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-block row" style={{ alignItems: 'center' }}>
      <AlertTriangle size={15} />
      <span className="spacer">{message}</span>
      {onRetry ? (
        <button className="btn sm ghost" onClick={onRetry}>
          重试
        </button>
      ) : null}
    </div>
  );
}

/* ───────────────────────── 弹层 ───────────────────────── */

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 560,
  closeOnBackdrop = true,
  extra,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  closeOnBackdrop?: boolean;
  extra?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" style={{ width: `min(${width}px, 100%)` }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ flex: 1 }}>
            <h3>{title}</h3>
            {description ? <p>{description}</p> : null}
          </div>
          {extra}
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open,
  onClose,
  title,
  children,
  footer,
  width = 400,
  headerExtra,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  headerExtra?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <div className="drawer-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="drawer" style={{ width: `min(${width}px, 94vw)` }} onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-head">
          <h3 style={{ flex: 1 }}>{title}</h3>
          {headerExtra}
          <button className="icon-btn" onClick={onClose} aria-label="关闭">
            <X size={16} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/* ───────────────────────── 二次确认 ───────────────────────── */

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export function useConfirm(): { confirm: (options: ConfirmOptions) => Promise<boolean>; node: ReactNode } {
  const [state, setState] = useState<{ options: ConfirmOptions; resolve: (v: boolean) => void } | null>(null);
  const confirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        setState({ options, resolve });
      }),
    [],
  );
  const close = useCallback(
    (value: boolean) => {
      state?.resolve(value);
      setState(null);
    },
    [state],
  );
  const node = state ? (
    <Modal
      open
      width={440}
      title={state.options.title}
      onClose={() => close(false)}
      footer={
        <>
          <button className="btn ghost" onClick={() => close(false)}>
            {state.options.cancelText ?? '取消'}
          </button>
          <button className={classNames('btn', state.options.danger ? 'danger' : 'primary')} onClick={() => close(true)}>
            {state.options.confirmText ?? '确认'}
          </button>
        </>
      }
    >
      <div style={{ color: 'var(--text-2)', fontSize: 13, lineHeight: 1.75 }}>{state.options.message}</div>
    </Modal>
  ) : null;
  return { confirm, node };
}

/* ───────────────────────── Toast ───────────────────────── */

const TONE_ICON = {
  ok: CheckCircle2,
  err: XCircle,
  warn: AlertTriangle,
  info: Info,
} as const;

export function ToastHost() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  if (!toasts.length) return null;
  return createPortal(
    <div className="toasts">
      {toasts.map((toast) => {
        const Icon = TONE_ICON[toast.tone];
        return (
          <div key={toast.id} className={classNames('toast', toast.tone)} onClick={() => dismiss(toast.id)}>
            <Icon size={16} className="t-icon" />
            <div style={{ flex: 1 }}>
              {toast.title ? <b style={{ display: 'block', fontSize: 12.5, marginBottom: 2 }}>{toast.title}</b> : null}
              <span>{toast.message}</span>
            </div>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

/* ───────────────────────── 小组合件 ───────────────────────── */

export function Stat({
  label,
  value,
  hint,
  icon: Icon,
  accent,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  accent?: string;
}) {
  return (
    <div className="stat">
      {Icon ? (
        <div className="stat-icon" style={accent ? { color: accent, background: `${accent}18` } : undefined}>
          <Icon size={16} />
        </div>
      ) : null}
      <div style={{ minWidth: 0 }}>
        <div className="stat-value">{value}</div>
        <div className="stat-label">
          {label}
          {hint ? <span className="dim"> · {hint}</span> : null}
        </div>
      </div>
    </div>
  );
}

export function MetaText({ icon: Icon, children, title }: { icon?: LucideIcon; children: ReactNode; title?: string }) {
  return (
    <span className="meta-text" title={title}>
      {Icon ? <Icon size={12} /> : null}
      {children}
    </span>
  );
}

export function PanelHeader({ title, icon: Icon, extra }: { title: ReactNode; icon?: LucideIcon; extra?: ReactNode }) {
  return (
    <div className="panel-head">
      {Icon ? <Icon size={14} style={{ color: 'var(--muted)' }} /> : null}
      <span>{title}</span>
      <div className="spacer" />
      {extra}
    </div>
  );
}

export function FileMeta({ size, duration }: { size: number | null; duration: number | null }) {
  return (
    <span className="dim" style={{ fontSize: 11 }}>
      {size ? formatBytes(size) : ''}
      {size && duration ? ' · ' : ''}
      {duration ? formatDuration(duration / 1000) : ''}
    </span>
  );
}
