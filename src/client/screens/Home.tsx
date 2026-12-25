import React from 'react';
import { CHARACTERS } from '../../engine/characters';
import type { OnlineStats } from '../../shared/protocol';
import { useApp } from '../store';
import { api, apiUrl, queueProfileSync } from '../net';
import { audio } from '../audio';
import { cx, safeStorageGet, safeStorageSet } from '../util';
import { Character } from '../art/Characters';
import { Emblem, Icon, Wordmark } from '../art/Brand';
import { MoneyTicker, Spinner } from '../components/ui';

const SCENE_SEATS = [
  { x: 16, y: 24, c: 2 }, { x: 38, y: 10, c: 5 }, { x: 62, y: 10, c: 7 }, { x: 84, y: 24, c: 3 },
  { x: 92, y: 52, c: 6 }, { x: 84, y: 80, c: 1 }, { x: 62, y: 94, c: 9 }, { x: 38, y: 94, c: 13 },
  { x: 16, y: 80, c: 12 }, { x: 8, y: 52, c: 0 },
];

export default function Home() {
  const name = useApp((s) => s.name);
  const character = useApp((s) => s.character);
  const profile = useApp((s) => s.profile);
  const connected = useApp((s) => s.connected);
  const authed = useApp((s) => s.authed);
  const openModal = useApp((s) => s.openModal);
  const setName = useApp((s) => s.setName);
  const setCharacter = useApp((s) => s.setCharacter);
  const addToast = useApp((s) => s.addToast);
  const [stats, setStats] = React.useState<OnlineStats | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [joinOpen, setJoinOpen] = React.useState(false);
  const [joinCode, setJoinCode] = React.useState('');
  const [joinBusy, setJoinBusy] = React.useState(false);
  const [joinError, setJoinError] = React.useState('');
  const sceneChars = React.useMemo(() => SCENE_SEATS.map((s) => ({ ...s, c: (character + 3 + s.c * 3) % 16 })), [character]);

  React.useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(apiUrl('/api/stats'));
        if (res.ok && alive) setStats(await res.json());
      } catch { /* offline: stats stay hidden */ }
    };
    void load();
    const t = window.setInterval(load, 12000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);

  React.useEffect(() => {
    let seen = false;
    try { seen = !!safeStorageGet('tn_seen'); safeStorageSet('tn_seen', String(Date.now())); } catch { /* ignore */ }
    api.analytics('page_view');
    if (seen) api.analytics('return_visit');
  }, []);

  const guard = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    audio.unlock();
    audio.play('click');
    if (!authed || !connected) { addToast('Connecting to the vault…', 'info'); return; }
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  };

  const playNow = () => guard('quick', async () => {
    api.analytics('play_click');
    await api.quickPlay();
  });

  const createRoom = () => guard('create', async () => {
    await api.createRoom({ bots: true, durations: 'normal' });
  });

  const practice = () => guard('practice', async () => {
    await api.practice();
  });

  const joinByCode = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const code = joinCode.trim().toUpperCase();
    if (code.length < 4) { setJoinError('Enter the 6-character room code.'); return; }
    audio.unlock();
    setJoinBusy(true);
    setJoinError('');
    const res = await api.joinRoom(code);
    setJoinBusy(false);
    if (res.ok) { setJoinOpen(false); setJoinCode(''); }
    else setJoinError(res.error === 'room_not_found' ? 'No room with that code. Check the invite link.' : (res.error || 'Could not join.'));
  };

  const onName = (v: string) => {
    setName(v.replace(/[<>]/g, '').slice(0, 16));
    queueProfileSync(false);
  };

  const pickChar = (i: number) => {
    audio.unlock();
    audio.play('click');
    setCharacter(i);
    queueProfileSync(true);
  };

  const onPickClick = (i: number) => pickChar(i);

  const onNameBlur = () => {
    if (name.trim()) { queueProfileSync(true); }
  };

  const closeJoin = () => { setJoinOpen(false); setJoinError(''); };

  return (
    <div className="screen home">
      <header className="home-nav">
        <div className="home-brand">
          <Emblem size={38} />
          <div>
            <Wordmark size="sm" />
            <div className="home-brand-sub">THE $1,000,000 TRUST GAME</div>
          </div>
        </div>
        <nav className="home-links" aria-label="Main menu">
          <button className="nav-btn" onClick={() => openModal('leaderboard')}><Icon name="trophy" size={18} /><span>Leaderboard</span></button>
          <button className="nav-btn" onClick={() => openModal('how')}><Icon name="book" size={18} /><span>How to play</span></button>
          <button className="nav-btn" onClick={() => openModal('settings')} aria-label="Settings"><Icon name="gear" size={18} /><span>Settings</span></button>
          <button className="nav-btn nav-account" onClick={() => openModal('account')}>
            <span className="nav-level">{profile?.level ?? 1}</span><span>{profile?.username ? '@' + profile.username : 'Profile'}</span>
          </button>
        </nav>
      </header>

      <main className="home-main">
        <section className="hero" aria-label="Trust Nobody">
          <div className="hero-kicker"><span className="k-line" />10 PLAYERS · $1,000,000 · ONE FINAL DECISION<span className="k-line" /></div>
          <h1 className="hero-title" aria-label="Trust Nobody">
            <span className="ht-trust">TRUST</span>
            <span className="ht-nobody"><span className="ht-nobody-in">NOBODY</span></span>
          </h1>
          <p className="hero-tag">How much would you trust a stranger for <strong>$1,000,000</strong>?</p>

          <div className="prize-display" aria-label="Prize pool: one million fictional dollars">
            <div className="prize-stacks" aria-hidden="true">
              <span /><span /><span />
            </div>
            <div className="prize-info">
              <div className="prize-label">PRIZE POOL</div>
              <div className="prize-amount"><MoneyTicker value={1000000} /></div>
            </div>
            <div className="prize-note">Fictional in-game money.<br />No real-money gambling.</div>
          </div>

          <div className="hero-cta">
            <button className="btn btn-gold btn-hero" onClick={playNow} disabled={!!busy} data-testid="play-now">
              {busy === 'quick' ? <Spinner /> : <Icon name="play" size={26} />}
              <span className="btn-hero-main">PLAY NOW</span>
              <span className="btn-hero-sub">6–9 min · bots fill empty seats</span>
            </button>
            <div className="hero-cta-row">
              <button className="btn btn-dark" onClick={createRoom} disabled={!!busy} data-testid="create-room">
                {busy === 'create' ? <Spinner size={18} /> : <Icon name="lock" size={18} />} CREATE PRIVATE ROOM
              </button>
              <button className="btn btn-dark" onClick={() => { audio.unlock(); audio.play('click'); setJoinOpen(true); setJoinError(''); }} data-testid="join-room">
                <Icon name="users" size={18} /> JOIN ROOM
              </button>
              <button className="btn btn-dark" onClick={practice} disabled={!!busy} data-testid="practice">
                {busy === 'practice' ? <Spinner size={18} /> : <Icon name="spark" size={18} />} PRACTICE VS 9 BOTS
              </button>
            </div>
          </div>

          <div className="hero-live" aria-live="polite">
            {stats ? (
              <>
                <span className={cx('live-chip', stats.onlineHumans > 0 && 'live-on')}><i className="live-dot" />{stats.onlineHumans} online now</span>
                <span className="live-chip"><Icon name="play" size={12} />{stats.liveMatches} live {stats.liveMatches === 1 ? 'match' : 'matches'}</span>
                <span className="live-chip"><Icon name="trophy" size={12} />{stats.matchesPlayedToday.toLocaleString('en-US')} matches today</span>
              </>
            ) : (
              <span className="live-chip live-ghost">Loading live stats…</span>
            )}
          </div>
        </section>

        <section className="hero-side" aria-label="Choose your identity">
          <div className="home-table" aria-hidden="true">
            <div className="ht-ellipse"><span className="ht-pool">$1M</span></div>
            {sceneChars.map((s, i) => (
              <div key={i} className="ht-seat" style={{ left: `${s.x}%`, top: `${s.y}%`, animationDelay: `${-i * 0.45}s` }}>
                <Character id={s.c} />
              </div>
            ))}
          </div>
          <div className="identity panel">
            <div className="identity-top">
              <div>
                <div className="identity-kicker">YOUR SEAT AT THE TABLE</div>
                <h2 className="identity-title">Pick your mask</h2>
              </div>
              <div className="rank-chip"><Icon name="trophy" size={14} /><span>LV {profile?.level ?? 1}</span></div>
            </div>
            <label className="field">
              <span className="field-label">Nickname</span>
              <input
                className="input" value={name} onChange={(e) => onName(e.target.value)} onBlur={onNameBlur}
                maxLength={16} placeholder="Enter a nickname" autoComplete="off" spellCheck={false}
                aria-label="Nickname" data-testid="nickname"
              />
            </label>
            <div className="char-head">
              <span className="field-label">Choose your character</span>
              <span className="char-count">{character + 1} / 16</span>
            </div>
            <div className="char-grid" role="listbox" aria-label="Character selection">
              {CHARACTERS.map((c) => (
                <button
                  key={c.id} type="button" role="option" aria-selected={character === c.id}
                  className={cx('char-cell', character === c.id && 'char-cell-on')}
                  onClick={() => onPickClick(c.id)} title={`${c.theme} — ${c.name}`}
                  data-testid={`char-${c.id}`}
                >
                  <Character id={c.id} />
                </button>
              ))}
            </div>
            <div className="char-selected">
              <div className="char-selected-name">
                <strong>{CHARACTERS[character].theme}</strong>
                <span>{CHARACTERS[character].name}</span>
              </div>
              <p className="char-bio">“{CHARACTERS[character].bio}”</p>
            </div>
          </div>
        </section>
      </main>

      <section className="home-about" aria-label="About Trust Nobody">
        <h2 className="home-about-title">A free online multiplayer party game of trust and betrayal</h2>
        <p className="home-about-text">
          TRUST NOBODY is a free browser game for up to 10 players. Talk, bluff, make secret deals and vote
          in 10 tense rounds. Play online with friends in a private room, or practice against 9 bots.
          No download, no sign-up, no pay-to-win.
        </p>
        <ul className="home-about-points">
          <li><strong>Free online game</strong><span>Runs in your browser on desktop and mobile.</span></li>
          <li><strong>Multiplayer party game</strong><span>Quick Play with matchmaking or a private room with friends.</span></li>
          <li><strong>10 rounds of betrayal</strong><span>Secret objectives, The Traitor, The Sacrifice and The Auction.</span></li>
        </ul>
      </section>

      <footer className="home-foot">
        <span>All money is fictional. No purchases, no cash withdrawals, no pay-to-win.</span>
        <span className="foot-sep">·</span>
        <span>© TRUST NOBODY</span>
      </footer>

      {joinOpen ? (
        <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) closeJoin(); }}>
          <div className="modal modal-sm" role="dialog" aria-modal="true" aria-label="Join a private room">
            <div className="modal-head">
              <h2 className="modal-title">Join a private room</h2>
              <button className="icon-btn" onClick={closeJoin} aria-label="Close"><Icon name="close" size={20} /></button>
            </div>
            <div className="modal-body">
              <form onSubmit={joinByCode} className="join-form">
                <label className="field">
                  <span className="field-label">Room code</span>
                  <input
                    className="input input-code" value={joinCode}
                    onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6))}
                    placeholder="ABC123" autoFocus autoComplete="off" spellCheck={false} maxLength={6}
                    aria-label="Room code" data-testid="join-code"
                  />
                </label>
                {joinError ? <div className="form-error" role="alert">{joinError}</div> : null}
                <button className="btn btn-gold btn-block" type="submit" disabled={joinBusy}>
                  {joinBusy ? <Spinner size={18} /> : <Icon name="arrowRight" size={18} />} ENTER THE ROOM
                </button>
                <p className="form-hint">Ask the host for the 6-character code, or open their invite link directly.</p>
              </form>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
