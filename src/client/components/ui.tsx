import React from 'react';
import { useApp } from '../store';
import { cx, fmtMoney } from '../util';
import { Icon } from '../art/Brand';

export function Modal({
  title, onClose, children, wide, className,
}: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; className?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('button, input, [tabindex]');
    first?.focus();
    return () => { window.removeEventListener('keydown', onKey); prev?.focus?.(); };
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={cx('modal', wide && 'modal-wide', className)} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head">
          <h2 className="modal-title">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function ToastStack() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast', `toast-${t.kind}`)} onClick={() => dismiss(t.id)} role="status">
          {t.kind === 'gold' ? <Icon name="trophy" size={16} /> : <Icon name="info" size={16} />}
          <span>{t.text}</span>
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean }) {
  return (
    <button
      type="button" role="switch" aria-checked={checked} aria-label={label}
      className={cx('toggle', checked && 'toggle-on')} disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-knob" />
    </button>
  );
}

export function MoneyTicker({ value, className }: { value: number; className?: string }) {
  const reduced = useApp((s) => s.settings.reducedMotion);
  const [shown, setShown] = React.useState(value);
  const fromRef = React.useRef(value);
  const rafRef = React.useRef<number | null>(null);
  React.useEffect(() => {
    const from = fromRef.current;
    if (from === value) return;
    if (reduced) { fromRef.current = value; setShown(value); return; }
    const start = performance.now();
    const dur = 650;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      setShown(Math.round(from + (value - from) * e));
      if (p < 1) rafRef.current = requestAnimationFrame(step);
      else fromRef.current = value;
    };
    rafRef.current = requestAnimationFrame(step);
    return () => { if (rafRef.current) cancelAnimationFrame(rafRef.current); fromRef.current = value; };
  }, [value, reduced]);
  return <span className={cx('num', className)}>{fmtMoney(shown)}</span>;
}

export function useRemaining(deadline: number | null | undefined): number {
  const offset = useApp((s) => s.clockOffset);
  const [now, setNow] = React.useState(() => Date.now() + offset);
  React.useEffect(() => {
    setNow(Date.now() + offset);
    if (deadline == null) return;
    const t = window.setInterval(() => setNow(Date.now() + offset), 100);
    return () => window.clearInterval(t);
  }, [deadline, offset]);
  if (deadline == null) return 0;
  return Math.max(0, deadline - now);
}

export function Countdown({ deadline, total, compact, label }: { deadline: number | null | undefined; total?: number; compact?: boolean; label?: string }) {
  const remaining = useRemaining(deadline);
  const secs = Math.ceil(remaining / 1000);
  const urgent = remaining > 0 && remaining <= 5200;
  const pct = total && total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
  return (
    <div className={cx('countdown', urgent && 'countdown-urgent', compact && 'countdown-compact')} role="timer" aria-label={label || 'Time remaining'}>
      {total ? (
        <div className="cd-bar"><div className="cd-fill" style={{ width: `${pct * 100}%` }} /></div>
      ) : null}
      <div className="cd-num">
        <Icon name="clock" size={compact ? 14 : 16} />
        <span className="num">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</span>
      </div>
    </div>
  );
}

export function AvatarButton({
  character, selected, onClick, label, size = 'md', disabled,
}: { character: number; selected?: boolean; onClick?: () => void; label: string; size?: 'sm' | 'md' | 'lg'; disabled?: boolean }) {
  // Avatar buttons are rendered by the Home screen with the full Character SVG.
  return (
    <button
      type="button" className={cx('avatar-btn', `av-${size}`, selected && 'avatar-btn-on')}
      onClick={onClick} aria-pressed={selected} aria-label={label} disabled={disabled}
    >{label}</button>
  );
}

export function Stat({ label, value, accent }: { label: string; value: React.ReactNode; accent?: 'gold' | 'red' | 'green' | 'blue' }) {
  return (
    <div className={cx('stat', accent && `stat-${accent}`)}>
      <div className="stat-value num">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

export function CpuTag() {
  return <span className="cpu-tag">CPU</span>;
}

export function Spinner({ size = 22 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} aria-hidden="true" />;
}
