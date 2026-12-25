import React from 'react';
import type { PublicPlayer, PublicState } from '../../engine/types';
import { OBJECTIVE_BY_KEY, ROUND_SEQUENCE } from '../../engine/types';
import { useApp } from '../store';
import { api } from '../net';
import { audio } from '../audio';
import { cx, fmtMoney, fmtShortMoney } from '../util';
import { Character, type CharMood } from '../art/Characters';
import { Emblem, Icon } from '../art/Brand';
import { CpuTag, MoneyTicker, Modal, Spinner, useRemaining } from '../components/ui';
import Stage, { ROUND_BLURB } from '../components/Stage';
import Reveal from '../components/Reveal';
import Chat from '../components/Chat';

const SEAT_POINTS = Array.from({ length: 10 }, (_, i) => {
  const a = ((-90 + i * 36) * Math.PI) / 180;
  return { left: 50 + 42 * Math.cos(a), top: 50 + 38 * Math.sin(a) };
});

function seatMood(p: PublicPlayer, state: PublicState, myId: string | null): CharMood {
  if (p.eliminated) return 'defeat';
  const r = state.reveal;
  if (state.step === 'reveal' && r) {
    if (r.kind === 'democracy' || r.kind === 'finalJudgment') {
      if (r.eliminated.includes(p.id)) return 'defeat';
      if (r.kind === 'finalJudgment' && r.finalists.includes(p.id)) return 'happy';
    }
    if (r.kind === 'betrayal') {
      for (const pr of r.pairs) {
        if (pr.a === p.id) return pr.aGain > 0 && pr.bGain === 0 ? 'suspicious' : pr.aGain === 0 && pr.bGain > 0 ? 'shocked' : 'happy';
        if (pr.b === p.id) return pr.bGain > 0 && pr.aGain === 0 ? 'suspicious' : pr.bGain === 0 && pr.aGain > 0 ? 'shocked' : 'happy';
      }
    }
    if (r.kind === 'traitor') {
      if (r.traitorId === p.id) return r.success ? 'happy' : 'suspicious';
      if (r.accusedId === p.id) return 'shocked';
    }
    if (r.kind === 'sacrifice' && r.chosen === p.id) return 'defeat';
    return 'idle';
  }
  if (state.step === 'intro' && state.round.kind === 'finalBetrayal' && p.finalist) return 'idle';
  return 'idle';
}

function Seat({
  p, state, myId, talking, speaking, mood, index,
}: { p: PublicPlayer; state: PublicState; myId: string | null; talking: boolean; speaking: boolean; mood: CharMood; index: number }) {
  const pt = SEAT_POINTS[index];
  const isMe = p.id === myId;
  const active = !p.eliminated;
  const finalPhase = state.round.kind === 'finalBetrayal' && (state.step === 'discussion' || state.step === 'decision' || state.step === 'reveal');
  return (
    <div
      className={cx('seat', isMe && 'seat-me', p.eliminated && 'seat-out', p.finalist && active && 'seat-finalist', p.immunity && 'seat-immune', !p.connected && !p.isBot && 'seat-offline', talking && 'seat-talking', finalPhase && p.finalist && active && 'seat-final-two')}
      style={{ left: `${pt.left}%`, top: `${pt.top}%`, zIndex: isMe ? 4 : 2 }}
      data-testid={`seat-${p.name}`}
      data-player-id={p.id}
    >
      <div className="seat-platform" />
      <div className={cx('seat-avatar', speaking && 'seat-speaking')}>
        <Character id={p.character} mood={p.eliminated ? 'defeat' : mood} talking={talking} />
        {p.locked && active && state.step !== 'reveal' && state.step !== 'discussion' ? (
          <span className="seat-lock" title="Decision locked"><Icon name="check" size={11} /></span>
        ) : null}
        {p.immunity ? <span className="seat-crown" title="Immunity token"><Icon name="crown" size={13} /></span> : null}
        {p.doubleVote ? <span className="seat-power" title="Double Vote token: next elimination vote counts twice">×2</span> : null}
      </div>
      <div className="seat-plate">
        <div className="seat-name">
          <span className="seat-name-text">{p.name}</span>
          {p.isBot ? <CpuTag /> : null}
          {isMe ? <span className="you-tag">YOU</span> : null}
        </div>
        <div className={cx('seat-money', 'num', p.eliminated && 'seat-money-out')}>
          {p.eliminated ? `OUT · R${p.eliminatedRound}` : fmtShortMoney(p.secured)}
        </div>
      </div>
      {!p.connected && !p.isBot && active ? <div className="seat-offline-tag">CPU caretaker</div> : null}
    </div>
  );
}

function IntroBanner({ state }: { state: PublicState }) {
  const kind = state.round.kind;
  const finalists = state.players.filter((p) => p.finalist && !p.eliminated);
  if (kind === 'finalBetrayal' && finalists.length === 2) {
    return (
      <div className="intro-banner intro-final">
        <div className="ib-kicker">ROUND 10 OF 10 · THE FINAL TWO</div>
        <div className="ib-final-vs">
          <div className="ib-finalist">
            <Character id={finalists[0].character} />
            <span>{finalists[0].name}{finalists[0].isBot ? <CpuTag /> : null}</span>
          </div>
          <div className="ib-vs">VS</div>
          <div className="ib-finalist">
            <Character id={finalists[1].character} />
            <span>{finalists[1].name}{finalists[1].isBot ? <CpuTag /> : null}</span>
          </div>
        </div>
        <h2 className="ib-title">THE ULTIMATE BETRAYAL</h2>
        <p className="ib-line"><b className="num">{fmtMoney(state.pool)}</b> is on the table. One final decision.</p>
      </div>
    );
  }
  return (
    <div className="intro-banner">
      <div className="ib-kicker">ROUND {state.round.roundNumber} OF {state.round.totalRounds}</div>
      <h2 className="ib-title">{state.round.title}</h2>
      <p className="ib-line">{ROUND_BLURB[kind]}</p>
      <div className="ib-alive">{state.round.activeCount} players remain · {fmtMoney(state.pool)} in the pool</div>
    </div>
  );
}

function RoundDots({ state }: { state: PublicState }) {
  return (
    <div className="round-dots" aria-label={`Round ${state.round.roundNumber} of ${state.round.totalRounds}`}>
      {ROUND_SEQUENCE.map((r, i) => {
        const n = i + 1;
        const done = n < state.round.roundNumber || state.step === 'results';
        const cur = n === state.round.roundNumber && state.step !== 'results';
        return <i key={i} className={cx('rdot', done && 'rdot-done', cur && 'rdot-cur', r.kind === 'democracy' && 'rdot-elim')} title={`${n}. ${r.short}`} />;
      })}
    </div>
  );
}

function IntelBar({ state }: { state: PublicState }) {
  const you = state.you;
  const [open, setOpen] = React.useState(false);
  if (!you || !you.objective) return null;
  const obj = you.objective;
  const me = state.players.find((p) => p.id === you.id);
  const ward = obj.wardId ? state.players.find((p) => p.id === obj.wardId) : null;
  const spyInfo = you.spy;
  const spyPlayer = spyInfo ? state.players.find((p) => p.id === spyInfo.playerId) : null;
  const spyObj = spyInfo ? OBJECTIVE_BY_KEY[spyInfo.objective] : null;
  return (
    <div className="intel" aria-label="Secret information">
      <div className="intel-row">
        <button
          type="button" className={cx('intel-chip intel-obj', open && 'intel-open')}
          onClick={() => setOpen((v) => !v)} aria-expanded={open} data-testid="objective-chip"
        >
          <Icon name="spark" size={14} />
          <span className="intel-k">SECRET OBJECTIVE</span>
          <span className="intel-v">{obj.title}</span>
          <span className="intel-reward num">+{fmtShortMoney(obj.reward)}</span>
        </button>
        {you.role === 'traitor' ? (
          <div className="intel-chip intel-traitor">
            <Icon name="skull" size={14} />
            <span className="intel-k">YOU ARE THE TRAITOR</span>
            <span className="intel-v">Pull 3 votes onto one innocent player · +$150,000</span>
          </div>
        ) : null}
        {spyInfo && spyObj ? (
          <div className="intel-chip intel-spy">
            <Icon name="eye" size={14} />
            <span className="intel-k">SPY REPORT</span>
            <span className="intel-v">{spyPlayer?.name || '?'}: {spyObj.title}</span>
          </div>
        ) : null}
        {me?.doubleVote ? (
          <div className="intel-chip intel-double">
            <Icon name="check" size={14} />
            <span className="intel-v">DOUBLE VOTE · your next elimination vote counts twice</span>
          </div>
        ) : null}
      </div>
      {open ? (
        <div className="intel-detail">
          <strong>{obj.title}:</strong> {obj.description}
          {obj.key === 'protector' && ward ? <> Your assigned player is <b>{ward.name}</b>{ward.eliminated ? ' (eliminated)' : ''}.</> : null}
          <span className="intel-detail-reward"> Reward: <b className="num">+{fmtMoney(obj.reward)}</b> if you complete it. Objective money comes from the house, not from the prize pool.</span>
          {spyInfo && spyObj ? (
            <span className="intel-detail-spy"> Spy report: <b>{spyPlayer?.name || '?'}</b> holds <b>{spyObj.title}</b> — {spyObj.description}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default function GameRoom() {
  const state = useApp((s) => s.state);
  const chats = useApp((s) => s.chats);
  const typings = useApp((s) => s.typings);
  const settings = useApp((s) => s.settings);
  const openModal = useApp((s) => s.openModal);
  const updateSettings = useApp((s) => s.updateSettings);
  const chatOpen = useApp((s) => s.chatOpen);
  const chatUnread = useApp((s) => s.chatUnread);
  const setChatOpen = useApp((s) => s.setChatOpen);
  const [leaveOpen, setLeaveOpen] = React.useState(false);
  const [leaveBusy, setLeaveBusy] = React.useState(false);
  const [nowTick, setNowTick] = React.useState(0);
  const phaseRef = React.useRef('');
  const warnRef = React.useRef(999);

  const remaining = useRemaining(state?.deadline ?? null);
  const activeInput = !!state?.you?.active && !!state?.you?.inputKind && !state.you.submitted && state.step !== 'reveal';

  React.useEffect(() => {
    const t = window.setInterval(() => setNowTick((x) => x + 1), 1000);
    return () => window.clearInterval(t);
  }, []);

  // authoritative phase change → sound cues
  const phaseKey = state ? `${state.matchId}:${state.round.roundNumber}:${state.step}` : '';
  React.useEffect(() => {
    if (!state) return;
    if (phaseRef.current === phaseKey) return;
    const prev = phaseRef.current;
    phaseRef.current = phaseKey;
    if (!prev) return;
    if (state.step === 'intro' && state.round.kind === 'finalBetrayal') audio.play('finalDrums');
    if (state.step === 'reveal' && state.reveal) {
      const r = state.reveal;
      switch (r.kind) {
        case 'greed': audio.play(r.success ? 'money' : 'warn'); break;
        case 'betrayal': audio.play(r.pairs.some((p) => p.aChoice === 'steal' || p.bChoice === 'steal') ? 'betray' : 'money'); break;
        case 'democracy': audio.play('eliminate'); break;
        case 'traitor': audio.play(r.success ? 'betray' : 'warn'); break;
        case 'sacrifice': audio.play(r.success ? 'money' : 'warn'); break;
        case 'auction': audio.play('immune'); break;
        case 'finalJudgment': audio.play('eliminate'); break;
        case 'finalBetrayal': {
          audio.play('finalReveal');
          const bothSteal = r.aChoice === 'steal' && r.bChoice === 'steal';
          if (bothSteal) window.setTimeout(() => audio.play('burn'), 800);
          else if (r.winner) window.setTimeout(() => audio.play('betray'), 700);
          else window.setTimeout(() => audio.play('money'), 700);
          break;
        }
      }
    }
  }, [phaseKey, state]);

  // countdown warning ticks for the player who still has to decide
  React.useEffect(() => {
    if (!activeInput || remaining <= 0 || remaining > 5200) { if (!activeInput) warnRef.current = 999; return; }
    const secs = Math.ceil(remaining / 1000);
    if (secs !== warnRef.current) { warnRef.current = secs; audio.play('warn'); }
  }, [remaining, activeInput]);

  if (!state) return null;
  const myId = state.you?.id ?? null;
  const kind = state.round.kind;
  const finalArena = kind === 'finalBetrayal';
  const myPlayer = state.players.find((p) => p.id === myId) || null;
  const alive = state.players.filter((p) => !p.eliminated).length;
  const recentCut = Date.now() - 2800;
  const talkingIds = new Set<string>();
  for (const m of chats) if (m.playerId && m.ts > recentCut && m.channel !== 'spectator') talkingIds.add(m.playerId);
  for (const t of typings) if (t.until > Date.now()) talkingIds.add(t.playerId);
  const speakingIds = new Set<string>();
  for (const m of chats) if (m.playerId && m.ts > Date.now() - 2200 && m.channel !== 'spectator') speakingIds.add(m.playerId);
  void nowTick;

  const leave = async () => {
    setLeaveBusy(true);
    await api.leaveRoom();
    setLeaveBusy(false);
    setLeaveOpen(false);
  };

  return (
    <div className={cx('game screen', finalArena && 'final-arena', settings.reducedMotion && 'reduced-motion')}>
      <header className="hud">
        <div className="hud-left">
          <div className="hud-brand"><Emblem size={30} /></div>
          <div className="hud-round">
            <div className="hud-round-line">
              <span className="hud-rn">ROUND {state.round.roundNumber}/{state.round.totalRounds}</span>
              <span className="hud-title">{state.round.title}</span>
            </div>
            <RoundDots state={state} />
          </div>
        </div>
        <div className="hud-center">
          <div className="hud-pool">
            <div className="hud-pool-label">PRIZE POOL</div>
            <div className="hud-pool-amount"><MoneyTicker value={state.pool} /></div>
          </div>
          {state.burned > 0 ? <div className="hud-burned">Burned <b className="num">{fmtShortMoney(state.burned)}</b></div> : null}
        </div>
        <div className="hud-right">
          <div className="hud-stat" title="Players remaining">
            <Icon name="users" size={15} /><span className="num">{alive}</span><small>left</small>
          </div>
          {state.practice ? <span className="hud-badge hud-badge-practice">PRACTICE</span>
            : state.ranked ? <span className="hud-badge hud-badge-ranked">RANKED</span>
              : state.mode === 'quick' ? <span className="hud-badge">QUICK PLAY</span> : <span className="hud-badge">PRIVATE</span>}
          {state.isSpectator ? <span className="hud-badge hud-badge-spec"><Icon name="eye" size={12} /> SPECTATING</span> : null}
          <button className="icon-btn hud-btn hud-chat-btn" onClick={() => { audio.unlock(); audio.play('click'); setChatOpen(true); }} aria-label={`Open chat${chatUnread > 0 ? `, ${chatUnread} unread` : ''}`} data-testid="hud-chat">
            <Icon name="users" size={17} />
            {chatUnread > 0 ? <b className="hud-chat-badge">{chatUnread > 9 ? '9+' : chatUnread}</b> : null}
          </button>
          <button className="icon-btn hud-btn" onClick={() => { audio.unlock(); updateSettings({ muted: !settings.muted }); }} aria-label={settings.muted ? 'Unmute sound' : 'Mute sound'}>
            <Icon name={settings.muted ? 'mute' : 'sound'} size={19} />
          </button>
          <button className="icon-btn hud-btn" onClick={() => openModal('settings')} aria-label="Settings"><Icon name="gear" size={19} /></button>
          <button className="icon-btn hud-btn hud-leave" onClick={() => { audio.play('click'); setLeaveOpen(true); }} aria-label="Leave match"><Icon name="logout" size={19} /></button>
        </div>
      </header>

      <div className="game-body">
        <main className="arena">
          <div className="table-scene">
            <div className="scene-spot scene-spot-1" aria-hidden="true" />
            <div className="scene-spot scene-spot-2" aria-hidden="true" />
            <div className="scene-particles" aria-hidden="true">
              {Array.from({ length: 10 }).map((_, i) => <i key={i} style={{ left: `${(i * 29 + 7) % 100}%`, animationDelay: `${-i * 1.7}s`, animationDuration: `${8 + (i % 5) * 2}s` }} />)}
            </div>
            <div className="table-ellipse" aria-hidden="true">
              <div className="table-glow" />
              <div className="table-rim" />
              <div className="table-felt" />
              <div className="table-shine" />
            </div>
            <div className="table-pool" aria-label={`Prize pool ${fmtMoney(state.pool)}`}>
              <div className="tp-stacks" aria-hidden="true">
                <span className="tp-stack tp-stack-1" /><span className="tp-stack tp-stack-2" /><span className="tp-stack tp-stack-3" />
                <span className="tp-coin tp-coin-1" /><span className="tp-coin tp-coin-2" /><span className="tp-coin tp-coin-3" />
              </div>
              <div className="tp-label">{finalArena ? 'FINAL PRIZE' : 'PRIZE POOL'}</div>
              <div className="tp-amount num">{fmtMoney(state.pool)}</div>
              <div className="tp-sub">{finalArena ? 'Winner takes all — or nobody does' : `${state.round.activeCount} players · ${fmtMoney(state.startingPool)} start`}</div>
            </div>

            <div className="seats">
              {state.players.map((p, i) => (
                <Seat
                  key={p.id} p={p} state={state} myId={myId} index={i}
                  talking={talkingIds.has(p.id)} speaking={speakingIds.has(p.id)}
                  mood={seatMood(p, state, myId)}
                />
              ))}
            </div>

            {state.step === 'intro' ? <IntroBanner state={state} /> : null}
            {state.step === 'reveal' ? <Reveal state={state} /> : null}
          </div>

          <div className="stage-wrap">
            <IntelBar state={state} />
            <Stage state={state} />
          </div>
        </main>

        <aside className="game-chat-desktop" aria-label="Table chat">
          <Chat mode="game" />
        </aside>
      </div>

      {!chatOpen ? (
        <button className="chat-fab" onClick={() => { audio.play('click'); setChatOpen(true); }} aria-label={`Open chat${chatUnread > 0 ? `, ${chatUnread} unread` : ''}`}>
          <Icon name="users" size={20} /><span>CHAT</span>
          {chatUnread > 0 ? <b className="chat-fab-badge">{chatUnread > 9 ? '9+' : chatUnread}</b> : null}
        </button>
      ) : (
        <div className="chat-drawer-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setChatOpen(false); }}>
          <div className="chat-drawer" role="dialog" aria-label="Chat">
            <Chat mode="game" onClose={() => setChatOpen(false)} />
          </div>
        </div>
      )}

      {leaveOpen ? (
        <Modal title={myPlayer?.eliminated || state.isSpectator ? 'Stop watching?' : 'Leave the match?'} onClose={() => setLeaveOpen(false)}>
          <div className="leave-modal">
            {myPlayer?.eliminated || state.isSpectator ? (
              <p>You are watching as a spectator. If you leave now, you can rejoin this room with the invite code while the match is still running.</p>
            ) : (
              <p>A <strong>CPU caretaker</strong> takes over your seat after a short grace period. Your secured money and stats stay yours, and you can reclaim the seat by reconnecting from this device.</p>
            )}
            <div className="modal-actions">
              <button className="btn btn-dark" onClick={() => setLeaveOpen(false)} disabled={leaveBusy}>STAY</button>
              <button className="btn btn-danger" onClick={() => void leave()} disabled={leaveBusy} data-testid="confirm-leave">
                {leaveBusy ? <Spinner size={18} /> : <Icon name="logout" size={18} />} {myPlayer?.eliminated || state.isSpectator ? 'STOP WATCHING' : 'LEAVE MATCH'}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}

      {!state.you && !state.isSpectator ? (
        <div className="game-loading"><Spinner size={26} /><span>Entering the vault…</span></div>
      ) : null}
    </div>
  );
}

