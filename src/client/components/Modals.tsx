import React from 'react';
import { CHARACTERS } from '../../engine/characters';
import { ACHIEVEMENTS, OBJECTIVES, QUICK_MESSAGES } from '../../engine/types';
import { COSMETIC_UNLOCKS } from '../../engine/profile';
import type { LeaderboardResponse } from '../../shared/protocol';
import { useApp } from '../store';
import { api, apiUrl } from '../net';
import { audio } from '../audio';
import { cx, fmtMoney } from '../util';
import { Character } from '../art/Characters';
import { Icon } from '../art/Brand';
import { Modal, Spinner, Toggle, Stat } from './ui';

const ROUNDS_HELP: { n: string; title: string; body: string; tag: string }[] = [
  { n: 'ROUND 1', title: 'GREED', tag: 'Secret choice', body: 'Each player secretly withdraws $0, $10,000, $25,000, $50,000 or $100,000 from the pool. If the table total is $300,000 or less, everyone keeps their pick. Go over, and nobody gets anything. Timeout = $0.' },
  { n: 'ROUND 2', title: 'BETRAYAL', tag: 'Random pairs', body: 'Random pairs get a $50,000 contract. SHARE + SHARE pays $25,000 each. STEAL + SHARE pays the stealer the full $50,000 and the sharer $0. STEAL + STEAL pays nothing; the money stays in the pool. Timeout = SHARE.' },
  { n: 'ROUND 3', title: 'DEMOCRACY', tag: '2 eliminated · 10 → 8', body: 'Debate for 35 seconds, then vote for TWO different players (never yourself). The two most-voted players are eliminated and keep their secured money as spectators. Ties trigger a short runoff, then a random draw. Timeout = abstain.' },
  { n: 'ROUND 4', title: 'THE TRAITOR', tag: '8 players · secret role', body: 'One random active player becomes the Traitor in secret. Everyone votes for ONE other player. If three or more votes from players other than the Traitor land on the same innocent player, the Traitor takes $150,000 from the prize pool. The Traitor is revealed after the vote, but nobody is eliminated in this round. Timeout = abstain.' },
  { n: 'ROUND 5', title: 'DEMOCRACY', tag: '2 eliminated · 8 → 6', body: 'Same vote, fewer players. Vote for two others. The two most-voted players leave the table and keep their secured money. Ties: runoff, then random draw.' },
  { n: 'ROUND 6', title: 'THE SACRIFICE', tag: '6 players · volunteer', body: 'Negotiate in public chat, then choose STAY or VOLUNTEER. If someone volunteers, the server picks one volunteer at random to leave the game and $250,000 is added to the prize pool. If nobody volunteers, $100,000 burns from the prize pool. A volunteer keeps their secured money and becomes a spectator. Timeout = STAY.' },
  { n: 'ROUND 7', title: 'DEMOCRACY', tag: 'Cut to 4 players', body: 'The last Democracy vote leaves four players: it removes one player from five, or two players from six. Vote for two others. Ties: runoff, then random draw.' },
  { n: 'ROUND 8', title: 'THE AUCTION', tag: '4 players · three powers', body: 'Bid from your SECURED balance on ONE of three powers. Immunity goes straight to the final two. Spy privately shows you one other player\'s secret objective. Double Vote makes your next elimination vote count twice. Each power goes to its highest positive bid; that winner pays the bid into the prize pool. Ties: sealed rebid, then random draw. Losing bidders pay nothing. Timeout = $0.' },
  { n: 'ROUND 9', title: 'FINAL JUDGMENT', tag: '4 → 2 finalists', body: 'With an immunity token, that player qualifies automatically and everyone votes for ONE of the other three. Without immunity, everyone votes for one finalist and the top two advance. A Double Vote token counts twice. Ties: runoff, then random draw.' },
  { n: 'ROUND 10', title: 'THE ULTIMATE BETRAYAL', tag: 'The final two', body: '45 seconds of private negotiation, then choose SPLIT or STEAL. SPLIT + SPLIT: half the remaining prize each (an odd $1 goes to the lower secured balance; a tie draws randomly). STEAL takes the entire remaining prize. STEAL + STEAL burns the remaining prize forever. Secured money is never at risk. Timeout = SPLIT.' },
];

export function HowToPlayModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="How to play" onClose={onClose} wide className="modal-how">
      <div className="how">
        <div className="how-intro">
          <p><strong>10 players. $1,000,000. One final decision.</strong> Every round is a small negotiation about trust. You can talk, bluff and promise anything — but your choices are secret until the reveal.</p>
          <p className="how-small">All money is fictional. You never pay anything, and you can never withdraw anything. Characters are cosmetic only.</p>
        </div>
        <div className="how-modes">
          <div className="how-mode"><Icon name="play" size={18} /><div><strong>Quick Play</strong><span>Jump into matchmaking. Bots fill empty seats after a short wait. With 5+ humans the match counts as ranked.</span></div></div>
          <div className="how-mode"><Icon name="lock" size={18} /><div><strong>Private room</strong><span>Share a 6-character code or invite link. The host toggles bots and round pace, can remove players, and can rematch with the same table.</span></div></div>
          <div className="how-mode"><Icon name="spark" size={18} /><div><strong>Practice</strong><span>You and 9 CPU players. Same rules, instant start. Practice never touches leaderboards.</span></div></div>
          <div className="how-mode"><Icon name="eye" size={18} /><div><strong>Spectating</strong><span>Eliminated players and invited friends can watch. Spectators only see public information and have a separate chat.</span></div></div>
        </div>
        <h3 className="how-h">THE TEN ROUNDS</h3>
        <ol className="how-rounds">
          {ROUNDS_HELP.map((r) => (
            <li key={r.n} className="how-round">
              <div className="hr-head"><span className="hr-num">{r.n}</span><strong>{r.title}</strong><span className="hr-tag">{r.tag}</span></div>
              <p>{r.body}</p>
            </li>
          ))}
        </ol>
        <h3 className="how-h">SECRET OBJECTIVES</h3>
        <p className="how-small">Every player receives one hidden objective at the start. It never changes the rules. Complete it and you win a bonus from the house, not from the prize pool. Objectives are hidden until the results screen.</p>
        <ul className="how-list">
          {OBJECTIVES.map((o) => (
            <li key={o.key}><strong>{o.title}</strong> — {o.description} Bonus: <b className="num">{fmtMoney(o.reward)}</b>.</li>
          ))}
        </ul>
        <h3 className="how-h">MONEY & FAIRNESS</h3>
        <ul className="how-list">
          <li>Every match starts with exactly $1,000,000 in the prize pool. Only two things add money: the Sacrifice grant (+$250,000) and completed secret objectives (paid by the house). Every movement is recorded in the ledger.</li>
          <li>Your secured balance is yours forever — elimination never takes it away. Secret objective bonuses are not part of the prize pool.</li>
          <li>All decisions, timers, pairings and payouts run on the server. Your browser only sends your intent.</li>
          <li>Disconnected players get a CPU caretaker after 15 seconds; reconnect with the same device to take your seat back.</li>
        </ul>
        <h3 className="how-h">CHAT & SAFETY</h3>
        <ul className="how-list">
          <li>Table chat is public to active players. Partner chat is private to your pair. Spectator chat is never visible to active players.</li>
          <li>Quick messages like {QUICK_MESSAGES.slice(0, 3).map((q) => `“${q}”`).join(', ')} are one tap away.</li>
          <li>Click a player's name in chat to mute or report them. Chat and nicknames are filtered, rate-limited and sanitized.</li>
        </ul>
        <h3 className="how-h">KEYBOARD & ACCESSIBILITY</h3>
        <ul className="how-list">
          <li>Every control is reachable with Tab and Enter. Decisions never depend on colour alone: text labels always show the result.</li>
          <li>Settings has a reduced-motion mode, mute and volume sliders. All sound is synthesized in your browser.</li>
        </ul>
      </div>
    </Modal>
  );
}

const PERIODS = [{ id: 'daily', label: 'Daily' }, { id: 'weekly', label: 'Weekly' }, { id: 'all', label: 'All-time' }];
const CATEGORIES = [
  { id: 'earnings', label: 'Top earnings' },
  { id: 'single', label: 'Highest single match' },
  { id: 'betrayals', label: 'Most betrayals' },
  { id: 'cooperative', label: 'Most cooperative' },
  { id: 'finalist_rate', label: 'Finalist rate' },
];

function formatBoardValue(cat: string, value: number): string {
  if (cat === 'finalist_rate') return `${Math.round(value * 10) / 10}%`;
  if (cat === 'betrayals' || cat === 'cooperative') return String(Math.round(value));
  return fmtMoney(value);
}

export function LeaderboardModal({ onClose }: { onClose: () => void }) {
  const [period, setPeriod] = React.useState('all');
  const [category, setCategory] = React.useState('earnings');
  const [data, setData] = React.useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');

  React.useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    fetch(apiUrl(`/api/leaderboard?period=${period}&category=${category}`))
      .then((r) => r.json())
      .then((j) => { if (alive) { setData(j); setLoading(false); } })
      .catch(() => { if (alive) { setError('Could not load the leaderboard. Try again.'); setLoading(false); } });
    return () => { alive = false; };
  }, [period, category]);

  return (
    <Modal title="Leaderboards" onClose={onClose} wide>
      <div className="board">
        <div className="board-tabs">
          {PERIODS.map((p) => (
            <button key={p.id} className={cx('board-tab', period === p.id && 'board-tab-on')} onClick={() => { audio.play('click'); setPeriod(p.id); }}>{p.label}</button>
          ))}
        </div>
        <div className="board-cats">
          {CATEGORIES.map((c) => (
            <button key={c.id} className={cx('chip', category === c.id && 'chip-on')} onClick={() => { audio.play('click'); setCategory(c.id); }}>{c.label}</button>
          ))}
        </div>
        {loading ? (
          <div className="board-state"><Spinner /> Loading rankings…</div>
        ) : error ? (
          <div className="board-state board-error">{error}</div>
        ) : !data || data.rows.length === 0 ? (
          <div className="board-empty">
            <Icon name="trophy" size={34} />
            <strong>No ranked results yet</strong>
            <p>{data?.note || 'Only competitive Quick Play matches with 5 or more human players count here. Practice, private rooms and bot-heavy matches are excluded.'}</p>
          </div>
        ) : (
          <div className="board-table" role="table" aria-label="Leaderboard">
            <div className="board-row board-head" role="row">
              <span>#</span><span>Player</span><span>Score</span><span>Matches</span><span>Detail</span>
            </div>
            {data.rows.map((r) => (
              <div key={`${r.rank}-${r.name}`} className={cx('board-row', r.rank <= 3 && 'board-top')} role="row">
                <span className="board-rank num">{r.rank <= 3 ? <Icon name="crown" size={14} /> : null}{r.rank}</span>
                <span className="board-name">{r.name}</span>
                <span className="board-value num">{formatBoardValue(category, r.value)}</span>
                <span className="board-matches num">{r.matches}</span>
                <span className="board-extra">{r.extra}</span>
              </div>
            ))}
          </div>
        )}
        <p className="board-note">{data?.note || 'Ranked = Quick Play with 5+ humans. Minimum 3 ranked matches for percentage rankings. Private and practice matches never count.'}</p>
      </div>
    </Modal>
  );
}

const DEFAULTS = { master: 0.8, sfx: 0.85, music: 0.35, muted: false };

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  const slider = (label: string, key: 'master' | 'sfx' | 'music', hint: string) => (
    <div className="set-row">
      <div className="set-info"><span className="set-label">{label}</span><span className="set-hint">{hint}</span></div>
      <div className="set-slider">
        <input
          type="range" min={0} max={1} step={0.05} value={settings[key]}
          onChange={(e) => update({ [key]: Number(e.target.value) } as any)}
          aria-label={label}
        />
        <span className="num set-val">{Math.round(settings[key] * 100)}%</span>
      </div>
    </div>
  );
  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="settings">
        <div className="set-row">
          <div className="set-info"><span className="set-label">Mute all sound</span><span className="set-hint">Silence sound effects and ambient music</span></div>
          <Toggle checked={settings.muted} onChange={(v) => { update({ muted: v }); if (!v) { audio.unlock(); audio.play('confirm'); } }} label="Mute all sound" />
        </div>
        {!settings.muted ? (
          <>
            {slider('Master volume', 'master', 'Overall loudness')}
            {slider('Sound effects', 'sfx', 'Clicks, reveals, timers')}
            {slider('Ambient music', 'music', 'Low cinematic drone')}
          </>
        ) : null}
        <div className="set-row">
          <div className="set-info"><span className="set-label">Reduced motion</span><span className="set-hint">Fewer animations, no particles or confetti</span></div>
          <Toggle checked={settings.reducedMotion} onChange={(v) => update({ reducedMotion: v })} label="Reduced motion" />
        </div>
        <div className="set-actions">
          <button className="btn btn-dark btn-sm" onClick={() => { audio.unlock(); audio.play('money'); }}>
            <Icon name="sound" size={16} /> TEST SOUND
          </button>
          <button className="btn btn-ghost btn-sm" onClick={() => update({ ...DEFAULTS, reducedMotion: settings.reducedMotion })}>
            RESET AUDIO
          </button>
        </div>
        <p className="set-note">Audio is generated locally in your browser with the Web Audio API — no audio files, no tracking, no external requests. Preferences are saved on this device.</p>
      </div>
    </Modal>
  );
}

export function AccountModal({ onClose }: { onClose: () => void }) {
  const profile = useApp((s) => s.profile);
  const character = useApp((s) => s.character);
  const applyIdentity = useApp((s) => s.applyIdentity);
  const addToast = useApp((s) => s.addToast);
  const [tab, setTab] = React.useState<'register' | 'login'>(profile?.username ? 'login' : 'register');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState('');
  const [msg, setMsg] = React.useState('');

  if (!profile) {
    return <Modal title="Profile" onClose={onClose}><div className="board-state"><Spinner /> Loading profile…</div></Modal>;
  }
  const level = profile.level;
  const xp = profile.xp;
  const curBase = 120 * Math.pow(level - 1, 2);
  const nextBase = 120 * Math.pow(level, 2);
  const pct = Math.max(0, Math.min(1, (xp - curBase) / Math.max(1, nextBase - curBase)));
  const ch = CHARACTERS[character % 16];
  const earned = new Set(profile.achievements);
  const e = profile.stats;

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setError(''); setMsg('');
    setBusy(true);
    if (tab === 'register') {
      const r = await api.register(username, password);
      if (r.ok) { addToast('Account created. Your guest progress is now linked.', 'gold'); applyIdentity(profile.name, character, r.profile); setMsg('Account created! Your progress is now saved to your account.'); setPassword(''); }
      else setError(r.error || 'Could not create the account.');
    } else {
      const r = await api.login(username, password);
      if (r.ok) { addToast('Logged in. Progress loaded.', 'gold'); setMsg('Logged in. Your profile is now this account.'); setPassword(''); }
      else setError(r.error || 'Could not log in.');
    }
    setBusy(false);
  };

  return (
    <Modal title="Profile & account" onClose={onClose} wide>
      <div className="account">
        <div className="acc-head">
          <div className="acc-ava"><Character id={character} mood="happy" /></div>
          <div className="acc-id">
            <div className="acc-name">{profile.name || ch.name} {profile.username ? <span className="acc-user">@{profile.username}</span> : <span className="acc-guest">GUEST</span>}</div>
            <div className="acc-level-row">
              <span className="acc-level">LEVEL {level}</span>
              <div className="acc-xp"><div className="acc-xp-fill" style={{ width: `${pct * 100}%` }} /></div>
              <span className="num acc-xp-text">{xp} XP · next level at {nextBase}</span>
            </div>
            <div className="acc-sub">{ch.theme} — {ch.name}. {profile.username ? 'Your progress follows this account on any device.' : 'Your progress is saved on this device. Create a free account to link it.'}</div>
          </div>
        </div>

        <div className="acc-stats">
          <Stat label="Matches" value={e.matches} />
          <Stat label="Ranked" value={e.rankedMatches} />
          <Stat label="Wins" value={e.wins} accent="gold" />
          <Stat label="Finals" value={e.finals} accent="blue" />
          <Stat label="Total secured" value={fmtMoney(e.totalSecured)} accent="gold" />
          <Stat label="Best match" value={fmtMoney(e.bestSecured)} accent="green" />
          <Stat label="Betrayals" value={`${e.betrayalsSucceeded}/${e.betrayals}`} accent="red" />
          <Stat label="Cooperative" value={e.cooperative} accent="green" />
        </div>

        <div className="acc-two">
          <div className="acc-panel">
            <h3 className="acc-h">ACHIEVEMENTS <span>{earned.size}/{ACHIEVEMENTS.length}</span></h3>
            <div className="acc-ach">
              {ACHIEVEMENTS.map((a) => {
                const on = earned.has(a.key);
                return (
                  <div key={a.key} className={cx('acc-ach-item', on && 'acc-ach-on')}>
                    <span className="acc-ach-icon"><Icon name={on ? 'trophy' : 'lock'} size={16} /></span>
                    <div><strong>{a.name}</strong><span>{a.description}</span></div>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="acc-panel">
            <h3 className="acc-h">COSMETIC UNLOCKS</h3>
            <ul className="acc-cosmetics">
              {COSMETIC_UNLOCKS.map((u) => (
                <li key={u.level} className={cx(level >= u.level && 'unlocked')}>
                  <span className="acc-cos-lv">LV {u.level}</span>
                  <div><strong>{u.name}</strong><span>{u.description}</span></div>
                  {level >= u.level ? <Icon name="check" size={16} /> : <Icon name="lock" size={14} />}
                </li>
              ))}
            </ul>
            <p className="acc-note">Cosmetics only. TRUST NOBODY has no purchases and no pay-to-win advantages.</p>
          </div>
        </div>

        <div className="acc-account">
          <h3 className="acc-h">OPTIONAL ACCOUNT <span>free · no email needed</span></h3>
          {profile.username ? (
            <p className="acc-signed">You are signed in as <strong>@{profile.username}</strong>. You can log in with this username and password on any device to load this profile. If you log in to a different account, this browser switches to that profile.</p>
          ) : null}
          <form className="acc-form" onSubmit={submit}>
            <div className="acc-tabs">
              <button type="button" className={cx('board-tab', tab === 'register' && 'board-tab-on')} onClick={() => { setTab('register'); setError(''); setMsg(''); }}>CREATE ACCOUNT</button>
              <button type="button" className={cx('board-tab', tab === 'login' && 'board-tab-on')} onClick={() => { setTab('login'); setError(''); setMsg(''); }}>LOG IN</button>
            </div>
            <div className="acc-fields">
              <label className="field">
                <span className="field-label">Username</span>
                <input className="input" value={username} onChange={(ev) => setUsername(ev.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 16))} placeholder="3-16 chars: a-z, 0-9, _" autoComplete="username" aria-label="Username" />
              </label>
              <label className="field">
                <span className="field-label">Password</span>
                <input className="input" type="password" value={password} onChange={(ev) => setPassword(ev.target.value)} placeholder="At least 6 characters" autoComplete={tab === 'register' ? 'new-password' : 'current-password'} aria-label="Password" />
              </label>
              <button className="btn btn-gold acc-submit" type="submit" disabled={busy}>
                {busy ? <Spinner size={18} /> : <Icon name="user" size={17} />} {tab === 'register' ? 'CREATE ACCOUNT' : 'LOG IN'}
              </button>
            </div>
            {error ? <div className="form-error" role="alert">{error}</div> : null}
            {msg ? <div className="form-ok" role="status">{msg}</div> : null}
            <p className="form-hint">{tab === 'register' ? 'Registering links the guest profile on this device to a new account. No email, no spam, no password reset needed.' : 'Logging in loads the account’s profile and stats on this device.'}</p>
          </form>
        </div>
      </div>
    </Modal>
  );
}

export default function Modals() {
  const modal = useApp((s) => s.modal);
  const close = useApp((s) => s.closeModal);
  if (!modal || modal === 'join') return null;
  if (modal === 'how') return <HowToPlayModal onClose={close} />;
  if (modal === 'leaderboard') return <LeaderboardModal onClose={close} />;
  if (modal === 'settings') return <SettingsModal onClose={close} />;
  if (modal === 'account') return <AccountModal onClose={close} />;
  return null;
}
