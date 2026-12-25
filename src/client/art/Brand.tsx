import React from 'react';
import { cx } from '../util';

export function Emblem({ size = 44, className }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={cx('emblem', className)} aria-hidden="true">
      <defs>
        <linearGradient id="emb-gold" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#FFE49A" />
          <stop offset="0.5" stopColor="#F5C451" />
          <stop offset="1" stopColor="#A97522" />
        </linearGradient>
        <radialGradient id="emb-dark" cx="0.5" cy="0.35" r="0.8">
          <stop offset="0" stopColor="#232B3A" />
          <stop offset="1" stopColor="#0A0D13" />
        </radialGradient>
      </defs>
      <path d="M32 3 L56 11 V31 C56 46 46 56 32 61 C18 56 8 46 8 31 V11 Z" fill="url(#emb-dark)" stroke="url(#emb-gold)" strokeWidth="2.4" />
      <circle cx="32" cy="31" r="15.5" fill="none" stroke="url(#emb-gold)" strokeWidth="2.2" />
      <circle cx="32" cy="31" r="11" fill="#0B0E14" stroke="#F5C451" strokeWidth="1" opacity=".9" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
        <line key={a} x1="32" y1="9.5" x2="32" y2="14" stroke="#F5C451" strokeWidth="1.8" strokeLinecap="round" transform={`rotate(${a} 32 31)`} />
      ))}
      <circle cx="32" cy="27" r="4.6" fill="url(#emb-gold)" />
      <path d="M32 28.5 L28.6 41 H35.4 Z" fill="url(#emb-gold)" />
      <path d="M22 11.5 L32 7.6 L42 11.5" fill="none" stroke="#FFE49A" strokeWidth="1.4" opacity=".7" />
    </svg>
  );
}

export function Wordmark({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={cx('wordmark', `wm-${size}`)} aria-label="Trust Nobody">
      <span className="wm-trust">TRUST</span>
      <span className="wm-nobody">NOBODY</span>
    </span>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cx('logo', compact && 'logo-compact')}>
      <Emblem size={compact ? 34 : 46} />
      <div className="logo-text">
        <div className="logo-line"><Wordmark size={compact ? 'sm' : 'md'} /></div>
        {!compact && <div className="logo-sub">THE $1,000,000 TRUST GAME</div>}
      </div>
    </div>
  );
}

export function VaultBackdrop() {
  const dust = React.useMemo(() => (
    Array.from({ length: 22 }, (_, i) => ({
      left: (i * 37 + 11) % 100,
      size: 2 + ((i * 7) % 4),
      dur: 14 + ((i * 5) % 12),
      delay: -((i * 3.3) % 16),
      op: 0.18 + ((i * 13) % 30) / 100,
    }))
  ), []);
  return (
    <div className="backdrop" aria-hidden="true">
      <div className="bd-base" />
      <div className="bd-rays" />
      <div className="bd-vault">
        <svg viewBox="0 0 600 600" className="bd-vault-svg">
          <defs>
            <radialGradient id="bd-glow" cx="0.5" cy="0.5" r="0.5">
              <stop offset="0" stopColor="#F5C451" stopOpacity="0.22" />
              <stop offset="0.55" stopColor="#F5C451" stopOpacity="0.05" />
              <stop offset="1" stopColor="#F5C451" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="300" cy="300" r="290" fill="url(#bd-glow)" />
          <g className="bd-dial" fill="none" stroke="#F5C451" strokeOpacity="0.2">
            <circle cx="300" cy="300" r="250" strokeWidth="2" />
            <circle cx="300" cy="300" r="212" strokeWidth="10" strokeDasharray="5 15" />
            <circle cx="300" cy="300" r="176" strokeWidth="2.5" />
            <g strokeWidth="9" strokeLinecap="round">
              {[0, 60, 120, 180, 240, 300].map((a) => (
                <line key={a} x1="300" y1="252" x2="300" y2="206" transform={`rotate(${a} 300 300)`} />
              ))}
            </g>
            <circle cx="300" cy="300" r="96" strokeWidth="3" strokeOpacity="0.35" />
            <circle cx="300" cy="268" r="26" strokeWidth="4" strokeOpacity="0.35" />
            <path d="M300 282 L276 352 H324 Z" strokeWidth="4" strokeOpacity="0.35" />
          </g>
          {[0, 90, 180, 270].map((a) => (
            <circle key={a} cx="300" cy="44" r="7" fill="#F5C451" fillOpacity="0.22" transform={`rotate(${a} 300 300)`} />
          ))}
        </svg>
      </div>
      <div className="bd-dust">
        {dust.map((d, i) => (
          <span
            key={i}
            style={{
              left: `${d.left}%`, width: d.size, height: d.size, opacity: d.op,
              animationDuration: `${d.dur}s`, animationDelay: `${d.delay}s`,
            }}
          />
        ))}
      </div>
      <div className="bd-vignette" />
    </div>
  );
}

const ICONS: Record<string, React.ReactNode> = {
  play: <path d="M7 4.5 L19 12 L7 19.5 Z" fill="currentColor" stroke="none" />,
  users: <><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20 C3 15.5 5.5 13.5 9 13.5 C12.5 13.5 15 15.5 15.5 20" /><circle cx="17" cy="9" r="2.4" /><path d="M16.5 13.7 C19.5 14.2 21.2 16.2 21.5 19.5" /></>,
  lock: <><rect x="4.5" y="10.5" width="15" height="10.5" rx="2.2" /><path d="M8 10.5 V7.5 C8 5 9.8 3.2 12 3.2 C14.2 3.2 16 5 16 7.5 V10.5" /><circle cx="12" cy="15.5" r="1.6" fill="currentColor" stroke="none" /></>,
  trophy: <><path d="M7 4 H17 V9 C17 12.5 15 14.5 12 14.5 C9 14.5 7 12.5 7 9 Z" /><path d="M7 5.5 H3.5 V8 C3.5 10.5 5 12 7.4 12.2 M17 5.5 H20.5 V8 C20.5 10.5 19 12 16.6 12.2" /><path d="M12 14.5 V19 M8 20.5 H16" /></>,
  gear: <><circle cx="12" cy="12" r="3.2" /><path d="M12 2.8 V5.2 M12 18.8 V21.2 M2.8 12 H5.2 M18.8 12 H21.2 M5.5 5.5 L7.2 7.2 M16.8 16.8 L18.5 18.5 M18.5 5.5 L16.8 7.2 M7.2 16.8 L5.5 18.5" /></>,
  sound: <><path d="M4 9.5 H7.5 L12 5.5 V18.5 L7.5 14.5 H4 Z" /><path d="M15.5 8.5 C17 10 17 14 15.5 15.5 M18.2 6 C21 9 21 15 18.2 18" /></>,
  mute: <><path d="M4 9.5 H7.5 L12 5.5 V18.5 L7.5 14.5 H4 Z" /><path d="M15.5 9.5 L20.5 14.5 M20.5 9.5 L15.5 14.5" /></>,
  book: <><path d="M4 5 C6.5 4 9 4.2 12 5.6 C15 4.2 17.5 4 20 5 V19 C17.5 18 15 18.2 12 19.6 C9 18.2 6.5 18 4 19 Z" /><path d="M12 5.6 V19.6" /></>,
  user: <><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20.5 C5 16 8 13.8 12 13.8 C16 13.8 19 16 19.5 20.5" /></>,
  close: <path d="M5.5 5.5 L18.5 18.5 M18.5 5.5 L5.5 18.5" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8 V6 C16 4.9 15.1 4 14 4 H6 C4.9 4 4 4.9 4 6 V14 C4 15.1 4.9 16 6 16 H8" /></>,
  check: <path d="M4.5 12.5 L9.5 17.5 L19.5 6.5" />,
  download: <><path d="M12 3.5 V15 M7 10.5 L12 15.5 L17 10.5 M4 20 H20" /></>,
  share: <><circle cx="6" cy="12" r="2.6" /><circle cx="17.5" cy="5.5" r="2.6" /><circle cx="17.5" cy="18.5" r="2.6" /><path d="M8.3 10.8 L15.2 6.7 M8.3 13.2 L15.2 17.3" /></>,
  crown: <path d="M3.5 8 L7.5 12 L12 4.5 L16.5 12 L20.5 8 L19 18.5 H5 Z" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7 V12 L15.5 14" /></>,
  skull: <><path d="M5.5 11 C5.5 6.8 8.3 4 12 4 C15.7 4 18.5 6.8 18.5 11 C18.5 13.5 17.3 15 15.8 16 L15.8 19.5 H8.2 V16 C6.7 15 5.5 13.5 5.5 11 Z" /><circle cx="9.3" cy="11" r="1.6" fill="currentColor" stroke="none" /><circle cx="14.7" cy="11" r="1.6" fill="currentColor" stroke="none" /><path d="M12 13.5 V15.5 M10.5 19.5 V17.5 M13.5 19.5 V17.5" /></>,
  flag: <><path d="M5 21 V4 M5 4.5 C8 3 11 6 14 4.8 C16 4 18 4.2 19.5 5 V13.5 C18 12.7 16 12.6 14 13.4 C11 14.6 8 11.6 5 13" /></>,
  arrowRight: <path d="M4 12 H19 M13.5 6 L19.5 12 L13.5 18" />,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11 V16.5" /><circle cx="12" cy="7.8" r="1.1" fill="currentColor" stroke="none" /></>,
  eye: <><path d="M2.5 12 C5 7.5 8.3 5.5 12 5.5 C15.7 5.5 19 7.5 21.5 12 C19 16.5 15.7 18.5 12 18.5 C8.3 18.5 5 16.5 2.5 12 Z" /><circle cx="12" cy="12" r="3" /></>,
  plus: <path d="M12 5 V19 M5 12 H19" />,
  spark: <path d="M12 2.5 L14.2 9.3 L21 12 L14.2 14.7 L12 21.5 L9.8 14.7 L3 12 L9.8 9.3 Z" />,
  send: <path d="M3.5 11.5 L20.5 4 L15 20.5 L11 13 Z M11 13 L20.5 4" />,
  logout: <><path d="M10 4.5 H5.5 C4.4 4.5 3.5 5.4 3.5 6.5 V17.5 C3.5 18.6 4.4 19.5 5.5 19.5 H10" /><path d="M9.5 12 H20.5 M16.5 8 L20.5 12 L16.5 16" /></>,
};

export function Icon({ name, size = 20, className }: { name: string; size?: number; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24" width={size} height={size}
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      className={cx('icon', className)} aria-hidden="true"
    >
      {ICONS[name] || ICONS.info}
    </svg>
  );
}
