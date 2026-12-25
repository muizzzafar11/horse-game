import React from 'react';
import type { InputKind, PublicState, PublicPlayer, ActionValue, AuctionPower } from '../../engine/types';
import {
  GREED_OPTIONS, GREED_LIMIT, AUCTION_POWERS, AUCTION_POWER_LABEL, AUCTION_POWER_DESC,
} from '../../engine/types';
import { useApp } from '../store';
import { api } from '../net';
import { audio } from '../audio';
import { cx, fmtMoney, fmtShortMoney } from '../util';
import { Character } from '../art/Characters';
import { Icon } from '../art/Brand';
import { Countdown, Spinner, CpuTag, useRemaining } from './ui';

export const ROUND_BLURB: Record<string, string> = {
  greed: 'Withdraw secretly. If the table takes $300,000 or less in total, everyone keeps what they chose. Go over the limit and nobody gets anything.',
  betrayal: 'You and your partner share a $50,000 contract. SHARE pays $25,000 each. STEAL takes the full $50,000 and leaves your partner with nothing. Two stealers get nothing.',
  democracy: 'Debate, then vote for TWO other players. The two most-voted players are eliminated — they keep their secured money and become spectators.',
  traitor: 'One player is secretly the Traitor. Everyone votes for ONE other player. If three or more non-traitor votes land on the same innocent player, the Traitor takes $150,000 from the prize pool. Nobody is eliminated this round.',
  sacrifice: 'One player may leave the game on purpose. If someone volunteers, $250,000 is added to the prize pool. If nobody volunteers, $100,000 burns from the pool. Leaving keeps your secured money and makes you a spectator.',
  auction: 'Bid your SECURED money on one of three powers. Immunity goes straight to the final two. Spy shows you one player\'s secret objective. Double Vote makes your next elimination vote count twice. Each power goes to its highest positive bid; winners pay their bid into the prize pool.',
  finalJudgment: 'Vote for who deserves the final. If someone holds immunity they already qualify; otherwise the two players with the most votes become finalists.',
  finalBetrayal: 'The last two players negotiate privately, then secretly choose SPLIT or STEAL. One decision decides everything.',
};

function PlayerMini({ p, className }: { p: PublicPlayer; className?: string }) {
  return (
    <span className={cx('pmini', className)}>
      <span className="pmini-av"><Character id={p.character} /></span>
      <span className="pmini-name">{p.name}{p.isBot ? <CpuTag /> : ''}</span>
    </span>
  );
}

function Locked({ state, label }: { state: PublicState; label?: string }) {
  const active = state.players.filter((p) => !p.eliminated);
  const total = state.inputKind === 'rebid' ? state.round.tied.length : active.length;
  const locked = state.inputKind === 'rebid'
    ? active.filter((p) => state.round.tied.includes(p.id) && p.locked).length
    : active.filter((p) => p.locked).length;
  return (
    <div className="locked-box" role="status">
      <div className="locked-top">
        <span className="locked-check"><Icon name="check" size={18} /></span>
        <div>
          <strong>{label || 'Decision locked'}</strong>
          <span>{locked} of {total} decisions in. Waiting for the rest of the table…</span>
        </div>
        <Spinner size={18} />
      </div>
      <div className="locked-dots" aria-hidden="true">
        {Array.from({ length: total }).map((_, i) => <i key={i} className={i < locked ? 'on' : ''} />)}
      </div>
    </div>
  );
}

function OptionButton({
  title, sub, icon, tone, selected, onClick, disabled, big,
}: { title: string; sub?: string; icon?: string; tone?: 'gold' | 'red' | 'green' | 'blue' | 'dark'; selected?: boolean; onClick?: () => void; disabled?: boolean; big?: boolean }) {
  return (
    <button
      type="button" className={cx('option-btn', `opt-${tone || 'dark'}`, selected && 'opt-on', big && 'opt-big')}
      onClick={onClick} disabled={disabled} aria-pressed={selected}
    >
      {icon ? <span className="opt-icon"><Icon name={icon} size={big ? 28 : 22} /></span> : null}
      <span className="opt-text"><strong>{title}</strong>{sub ? <small>{sub}</small> : null}</span>
    </button>
  );
}

function Waiting({ state, text }: { state: PublicState; text: string }) {
  return (
    <div className="waiting-box" role="status">
      <Spinner size={18} />
      <span>{text}</span>
      <Countdown deadline={state.deadline} total={Math.max(1, state.deadline - state.phaseStartedAt)} compact />
    </div>
  );
}

function parseBidChoice(choice: ActionValue | null | undefined): { power: AuctionPower; amount: number } | null {
  if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return null;
  const c = choice as { power?: AuctionPower; amount?: number };
  if (!c.power || typeof c.amount !== 'number') return null;
  return { power: c.power, amount: c.amount };
}

export default function Stage({ state }: { state: PublicState }) {
  const you = state.you;
  const myPlayer = state.players.find((p) => p.id === you?.id) || null;
  const spectators = state.isSpectator || !you?.active;
  const kind = state.round.kind;
  const step = state.step;
  const ik = you?.inputKind || null;
  const phaseKey = `${state.matchId}:${state.round.roundNumber}:${step}:${ik || ''}:${state.round.tied.join(',')}`;
  const remaining = useRemaining(state.deadline);

  const [pending, setPending] = React.useState<string | number | null>(null);
  const [votes, setVotes] = React.useState<string[]>([]);
  const [bid, setBid] = React.useState('');
  const [power, setPower] = React.useState<AuctionPower>('immunity');
  const [busy, setBusy] = React.useState(false);
  const [confirmFinal, setConfirmFinal] = React.useState<'split' | 'steal' | null>(null);

  React.useEffect(() => {
    setPending(null); setVotes([]); setBid(''); setPower('immunity'); setConfirmFinal(null); setBusy(false);
  }, [phaseKey]);

  const submit = async (value: ActionValue) => {
    if (busy) return;
    setBusy(true);
    audio.unlock();
    audio.play(kind === 'finalBetrayal' ? 'lock' : 'confirm');
    await api.action(value);
    setBusy(false);
  };

  const partner = state.players.find((p) => p.id === you?.partnerId) || null;
  const activePlayers = state.players.filter((p) => !p.eliminated);
  const lockedActive = activePlayers.filter((p) => p.locked).length;

  // ---------- header ----------
  const head = (
    <div className="stage-head">
      <div className="stage-round">
        <span className="stage-rn">ROUND {state.round.roundNumber} / {state.round.totalRounds}</span>
        <h2 className="stage-title">{state.round.title}</h2>
      </div>
      {step !== 'reveal' && step !== 'intro' ? (
        <Countdown deadline={state.deadline} total={Math.max(1, state.deadline - state.phaseStartedAt)} />
      ) : null}
    </div>
  );

  // ---------- spectators / eliminated ----------
  if (spectators) {
    const eliminated = !!myPlayer?.eliminated;
    return (
      <div className="stage-card stage-spectator">
        {head}
        <div className="stage-body">
          <p className="stage-blurb">{ROUND_BLURB[kind]}</p>
          {eliminated && myPlayer ? (
            <div className="spectator-note">
              <Icon name="eye" size={16} />
              <span>You were eliminated in Round {myPlayer.eliminatedRound}. You keep your {fmtMoney(myPlayer.secured)}. You are now watching as a spectator — public decisions only.</span>
            </div>
          ) : (
            <div className="spectator-note">
              <Icon name="eye" size={16} />
              <span>Spectator mode. You see public decisions and reveals only. Use spectator chat — active players cannot read it.</span>
            </div>
          )}
          {step === 'reveal' ? <Waiting state={state} text="Revealing decisions…" /> : null}
        </div>
      </div>
    );
  }

  const hasSubmitted = !!you?.submitted;
  const lockedNames = votes.map((id) => state.players.find((p) => p.id === id)?.name).filter(Boolean).join(' & ');

  // ---------- intro / discussion / reveal ----------
  if (step === 'intro') {
    return (
      <div className="stage-card">
        {head}
        <div className="stage-body">
          <p className="stage-blurb">{ROUND_BLURB[kind]}</p>
          <Waiting state={state} text="The round is about to begin…" />
        </div>
      </div>
    );
  }

  if (step === 'reveal') {
    return (
      <div className="stage-card stage-revealing">
        {head}
        <div className="stage-body">
          <Waiting state={state} text="Revealing the results…" />
        </div>
      </div>
    );
  }

  if (step === 'discussion' && kind === 'finalBetrayal') {
    return (
      <div className="stage-card stage-final-stage">
        {head}
        <div className="stage-body">
          {partner ? (
            <div className="final-vs-inline">
              <PlayerMini p={myPlayer!} />
              <span className="vs-badge">VS</span>
              <PlayerMini p={partner} />
            </div>
          ) : null}
          <p className="stage-blurb">{ROUND_BLURB.finalBetrayal}</p>
          <div className="negotiate-note">
            <Icon name="lock" size={14} /> Private finalist chat is open. Say what you need to say — then the decision unlocks.
          </div>
          <Waiting state={state} text="Negotiation time — the decision unlocks when the timer ends" />
        </div>
      </div>
    );
  }

  if (step === 'discussion') {
    return (
      <div className="stage-card">
        {head}
        <div className="stage-body">
          <p className="stage-blurb">{ROUND_BLURB[kind]}</p>
          {kind === 'traitor' && you?.role === 'traitor' ? (
            <div className="traitor-note"><Icon name="skull" size={15} /> YOU ARE THE TRAITOR. Get three other players to vote for the same innocent player. Bonus: $150,000.</div>
          ) : null}
          <div className="discuss-note">
            <Icon name="users" size={15} /> Talk it out in table chat. {kind === 'sacrifice' ? 'The volunteer choice opens' : 'Voting opens'} in {Math.ceil(remaining / 1000)}s.
          </div>
          <Waiting state={state} text={kind === 'sacrifice' ? 'Public discussion — the choice opens when the timer ends' : 'Public discussion — voting opens when the timer ends'} />
        </div>
      </div>
    );
  }

  // ---------- decision phases ----------
  let body: React.ReactNode = null;

  if (ik === 'greed') {
    const selected = typeof pending === 'number' ? pending : null;
    body = hasSubmitted ? (
      <>
        <div className="locked-choice">You locked <strong className="num">{fmtMoney(Number(you!.choice) || 0)}</strong> for yourself.</div>
        <Locked state={state} />
      </>
    ) : (
      <>
        <p className="stage-blurb">{ROUND_BLURB.greed}</p>
        <div className="greed-grid" role="group" aria-label="Choose your withdrawal">
          {GREED_OPTIONS.map((amt) => (
            <button
              key={amt} type="button"
              className={cx('greed-opt', selected === amt && 'greed-opt-on')}
              onClick={() => { audio.unlock(); audio.play('click'); setPending(amt); }}
              aria-pressed={selected === amt} data-testid={`greed-${amt}`}
            >
              <span className="greed-amt num">{fmtShortMoney(amt)}</span>
              <span className="greed-sub">{amt === 0 ? 'Take nothing' : amt >= 100000 ? 'Maximum greed' : amt >= 50000 ? 'High risk' : amt >= 25000 ? 'Balanced' : 'Cautious'}</span>
            </button>
          ))}
        </div>
        <div className="confirm-row">
          <span className="confirm-info">Table limit <b className="num">{fmtMoney(GREED_LIMIT)}</b> · {lockedActive} / {activePlayers.length} locked</span>
          <button className="btn btn-gold" disabled={selected === null || busy} onClick={() => { if (selected !== null) void submit(selected); }} data-testid="greed-confirm">
            {selected === null ? 'CHOOSE AN AMOUNT' : `LOCK IN ${fmtMoney(selected)}`}
          </button>
        </div>
      </>
    );
  }

  if (ik === 'betrayal') {
    const selected = pending === 'share' || pending === 'steal' ? (pending as string) : null;
    body = hasSubmitted ? (
      <>
        <div className="locked-choice">You chose <strong className={cx('choice-tag', `ct-${String(you!.choice)}`)}>{String(you!.choice).toUpperCase()}</strong>{partner ? <> against <b>{partner.name}</b></> : null}.</div>
        <Locked state={state} />
      </>
    ) : (
      <>
        {partner ? (
          <div className="partner-row">
            <div className="partner-card">
              <PlayerMini p={partner} />
              <span className="partner-note">
                Your partner for this $50,000 contract.{' '}
                {partner.isBot ? 'CPU partner — private chat is open, but a bot decides for itself.' : 'Use private partner chat to make a deal.'}
              </span>
            </div>
          </div>
        ) : null}
        <div className="duo-grid">
          <OptionButton
            title="SHARE" sub="Both choose this: +$25,000 each" icon="users" tone="green"
            selected={selected === 'share'} onClick={() => { audio.play('click'); setPending('share'); }}
          />
          <OptionButton
            title="STEAL" sub="Partner chooses SHARE: +$50,000 for you, $0 for them" icon="skull" tone="red"
            selected={selected === 'steal'} onClick={() => { audio.play('click'); setPending('steal'); }}
          />
        </div>
        <div className="confirm-row">
          <span className="confirm-info">Contract value <b className="num">{fmtMoney(50000)}</b> · {lockedActive} / {activePlayers.length} locked</span>
          <button className="btn btn-gold" disabled={!selected || busy} onClick={() => { if (selected) void submit(selected); }}>
            {!selected ? 'CHOOSE WISELY' : `LOCK IN ${selected.toUpperCase()}`}
          </button>
        </div>
      </>
    );
  }

  if (ik === 'sacrifice') {
    const selected = pending === 'stay' || pending === 'volunteer' ? (pending as string) : null;
    body = hasSubmitted ? (
      <>
        <div className="locked-choice">You chose <strong className={cx('choice-tag', `ct-${String(you!.choice)}`)}>{you!.choice === 'volunteer' ? 'VOLUNTEER' : 'STAY'}</strong>.</div>
        <Locked state={state} />
      </>
    ) : (
      <>
        <p className="stage-blurb">{ROUND_BLURB.sacrifice}</p>
        <div className="duo-grid">
          <OptionButton
            title="STAY" sub="Keep playing. If nobody volunteers, $100,000 burns from the pool." icon="users" tone="blue" big
            selected={selected === 'stay'} onClick={() => { audio.play('click'); setPending('stay'); }}
          />
          <OptionButton
            title="VOLUNTEER" sub="Leave the game. +$250,000 to the prize pool. You keep your secured money." icon="flag" tone="red" big
            selected={selected === 'volunteer'} onClick={() => { audio.play('click'); setPending('volunteer'); }}
          />
        </div>
        <div className="confirm-row">
          <span className="confirm-info">{lockedActive} / {activePlayers.length} locked · timeout = STAY · {fmtMoney(state.pool)} in the pool</span>
          <button className="btn btn-gold" disabled={!selected || busy} onClick={() => { if (selected) void submit(selected); }}>
            {!selected ? 'CHOOSE STAY OR VOLUNTEER' : selected === 'volunteer' ? 'LOCK IN VOLUNTEER' : 'LOCK IN STAY'}
          </button>
        </div>
      </>
    );
  }

  if (ik === 'auction' || ik === 'rebid') {
    const isRebid = ik === 'rebid';
    const iAmEligible = !isRebid || state.round.tied.includes(you!.id);
    const secured = myPlayer?.secured ?? 0;
    const chosenPower: AuctionPower | null = isRebid ? (you!.rebidPower ?? null) : power;
    const myTie = isRebid ? state.round.rebidTies.find((t) => t.tied.includes(you!.id)) : undefined;
    const tiedNames = (myTie?.tied ?? []).map((id) => state.players.find((p) => p.id === id)?.name).filter(Boolean).join(' vs ');
    const submittedBid = parseBidChoice(you?.choice);
    if (!iAmEligible) {
      body = (
        <>
          <div className="negotiate-note">
            <Icon name="info" size={14} /> Sealed rebid in progress: {state.round.rebidTies.map((t) => `${AUCTION_POWER_LABEL[t.power]} — ${t.tied.map((id) => state.players.find((p) => p.id === id)?.name || '?').join(' vs ')}`).join(' · ')}
          </div>
          <Locked state={state} label="Rebid in progress" />
        </>
      );
    } else if (hasSubmitted) {
      body = (
        <>
          <div className="locked-choice">
            Your sealed bid: <strong className="num">{fmtMoney(submittedBid?.amount ?? 0)}</strong>
            {submittedBid ? <> on <strong>{AUCTION_POWER_LABEL[submittedBid.power]}</strong></> : null}.
          </div>
          <Locked state={state} label={isRebid ? 'Rebid locked' : 'Bid locked'} />
        </>
      );
    } else {
      const numeric = Math.max(0, Math.min(secured, Math.floor(Number(bid) || 0)));
      const presets = [0, Math.floor(secured * 0.25), Math.floor(secured * 0.5), secured].filter((v, i, arr) => arr.indexOf(v) === i);
      body = (
        <>
          {isRebid ? (
            <div className="negotiate-note">
              <Icon name="info" size={14} /> The top bid was tied. Sealed rebid for <strong>{chosenPower ? AUCTION_POWER_LABEL[chosenPower] : 'your power'}</strong> between <strong>{tiedNames}</strong>. Bid up to your secured balance.
            </div>
          ) : (
            <>
              <p className="stage-blurb">{ROUND_BLURB.auction}</p>
              <div className="power-grid" role="group" aria-label="Choose a power to bid on">
                {AUCTION_POWERS.map((p) => (
                  <button
                    key={p} type="button"
                    className={cx('power-opt', power === p && 'power-opt-on')}
                    onClick={() => { audio.play('click'); setPower(p); }}
                    aria-pressed={power === p} data-testid={`power-${p}`}
                  >
                    <strong>{AUCTION_POWER_LABEL[p]}</strong>
                    <small>{AUCTION_POWER_DESC[p]}</small>
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="bid-box">
            <div className="bid-my">
              <span>Your secured balance</span>
              <strong className="num">{fmtMoney(secured)}</strong>
            </div>
            {secured > 0 ? (
              <>
                <label className="bid-input-row">
                  <span className="bid-currency">$</span>
                  <input
                    className="bid-input num" type="number" inputMode="numeric" min={0} max={secured} step={1000}
                    value={bid === '' ? '' : String(numeric)} placeholder="0"
                    onChange={(e) => setBid(e.target.value.replace(/[^0-9]/g, ''))}
                    aria-label="Your bid in dollars" data-testid="bid-input"
                  />
                </label>
                <input
                  className="bid-range" type="range" min={0} max={secured} step={1000} value={numeric}
                  onChange={(e) => setBid(e.target.value)} aria-label="Bid slider"
                />
                <div className="bid-presets">
                  {presets.map((p) => (
                    <button key={p} type="button" className={cx('chip', numeric === p && 'chip-on')} onClick={() => setBid(String(p))}>
                      {p === 0 ? '$0' : p === secured ? `ALL IN ${fmtShortMoney(p)}` : fmtShortMoney(p)}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <p className="bid-empty">You have no secured money to bid. You can still bid <b>$0</b>.</p>
            )}
            <div className="confirm-row">
              <span className="confirm-info">
                {isRebid ? 'Winner pays the bid back to the prize pool' : chosenPower ? `Bidding on ${AUCTION_POWER_LABEL[chosenPower]} · winner pays into the pool` : 'Pick a power'} · {lockedActive} / {activePlayers.length} in
              </span>
              <button
                className="btn btn-gold" disabled={busy || !chosenPower}
                onClick={() => { if (chosenPower) void submit({ power: chosenPower, amount: numeric }); }}
                data-testid="bid-confirm"
              >
                {numeric > 0 ? `BID ${fmtMoney(numeric)}` : 'BID $0'}
              </button>
            </div>
          </div>
        </>
      );
    }
  }

  if (ik === 'vote2' || ik === 'vote1' || ik === 'runoff') {
    const need = ik === 'vote2' ? 2 : 1;
    const immuneId = state.round.immunityId;
    const isFinal = kind === 'finalJudgment';
    const isTraitorVote = kind === 'traitor' && ik === 'vote1';
    let candidates: PublicPlayer[];
    if (ik === 'runoff') {
      candidates = state.players.filter((p) => state.round.tied.includes(p.id) && p.id !== you!.id);
    } else if (ik === 'vote1') {
      candidates = state.players.filter((p) => !p.eliminated && p.id !== you!.id && p.id !== immuneId && (isFinal ? state.round.eligible.includes(p.id) : true));
      if (isFinal && immuneId === you!.id) {
        candidates = state.players.filter((p) => state.round.eligible.includes(p.id));
      }
    } else {
      candidates = state.players.filter((p) => !p.eliminated && p.id !== you!.id);
    }
    const toggleVote = (id: string) => {
      audio.unlock(); audio.play('click');
      setVotes((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (need === 1) return [id];
        if (prev.length < 2) return [...prev, id];
        return [prev[1], id];
      });
    };
    body = hasSubmitted ? (
      <>
        <div className="locked-choice">
          {ik === 'vote2' ? 'You voted to eliminate ' : ik === 'runoff' ? 'Runoff vote for ' : isTraitorVote ? 'You voted for ' : 'You voted for '}
          <strong>{ik === 'vote2' ? (Array.isArray(you!.choice) ? (you!.choice as string[]).map((id) => state.players.find((p) => p.id === id)?.name).join(' & ') : '') : state.players.find((p) => p.id === you!.choice)?.name}</strong>.
        </div>
        <Locked state={state} label="Vote locked" />
      </>
    ) : (
      <>
        <p className="stage-blurb">
          {ik === 'runoff' ? 'A tie! Vote in the runoff between the tied candidates. Highest votes wins the tiebreak — if it stays tied, the server draws at random.'
            : ik === 'vote2' ? ROUND_BLURB.democracy
            : isTraitorVote ? ROUND_BLURB.traitor
            : immuneId ? 'Someone holds the immunity token. Vote for ONE of the remaining candidates to join them in the final. The most votes advances.'
            : 'Vote for ONE player to become a finalist. The two players with the most votes reach the final. Ties go to a runoff.'}
        </p>
        {isTraitorVote && you?.role === 'traitor' ? (
          <div className="traitor-note"><Icon name="skull" size={15} /> YOU ARE THE TRAITOR. Vote for an innocent player and try to pull three votes onto the same target. Never vote for yourself.</div>
        ) : null}
        {isTraitorVote && you?.role !== 'traitor' ? (
          <div className="negotiate-note"><Icon name="info" size={14} /> One of the players on this table is the Traitor. The Traitor wins $150,000 if three or more of you vote for the same innocent player.</div>
        ) : null}
        {ik === 'vote1' && isFinal && immuneId && myPlayer?.id === immuneId ? (
          <div className="negotiate-note"><Icon name="crown" size={14} /> You are IMMUNE and already in the final. Your vote decides who joins you.</div>
        ) : null}
        {ik === 'vote1' && isFinal && myPlayer?.doubleVote ? (
          <div className="negotiate-note"><Icon name="check" size={14} /> Your DOUBLE VOTE token is active: your vote counts twice.</div>
        ) : null}
        <div className="vote-grid" role="group" aria-label="Choose who to vote for">
          {candidates.map((p) => {
            const on = votes.includes(p.id);
            const order = votes.indexOf(p.id) + 1;
            return (
              <button
                key={p.id} type="button" className={cx('vote-chip', on && 'vote-chip-on')} onClick={() => toggleVote(p.id)}
                aria-pressed={on} data-testid={`vote-${p.id}`}
              >
                <span className="vote-av"><Character id={p.character} /></span>
                <span className="vote-name">{p.name}{p.isBot ? <CpuTag /> : null}</span>
                <span className="vote-money num">{fmtShortMoney(p.secured)}</span>
                {on ? <span className="vote-check">{order}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="confirm-row">
          <span className="confirm-info">
            {need === 2 ? `Pick two different players · ${votes.length}/2 selected${lockedNames ? ': ' + lockedNames : ''}` : `Pick one player${lockedNames ? ': ' + lockedNames : ''}`}
            <span className="vote-locked-count"> · {lockedActive} / {activePlayers.length} voted</span>
          </span>
          <button
            className="btn btn-gold" disabled={votes.length !== need || busy}
            onClick={() => { if (votes.length === need) void submit(need === 2 ? votes : votes[0]); }}
            data-testid="vote-confirm"
          >
            {votes.length !== need ? (need === 2 ? 'SELECT 2 PLAYERS' : 'SELECT 1 PLAYER') : 'LOCK IN VOTE'}
          </button>
        </div>
      </>
    );
  }

  if (ik === 'final') {
    const chosen = pending === 'split' || pending === 'steal' ? pending : null;
    body = hasSubmitted ? (
      <div className="final-locked">
        <div className="locked-choice">Your final decision is sealed.</div>
        <Locked state={state} label="Decision sealed" />
      </div>
    ) : (
      <>
        <div className="final-vs-inline">
          {myPlayer ? <PlayerMini p={myPlayer} /> : null}
          <span className="vs-badge">VS</span>
          {partner ? <PlayerMini p={partner} /> : null}
        </div>
        <p className="stage-blurb final-blurb">The remaining prize is <strong className="num">{fmtMoney(state.pool)}</strong>. SPLIT gives you half each. STEAL takes it all — unless your rival steals too, and then the money burns.</p>
        <div className="final-choices">
          <button
            type="button" className={cx('final-card final-split', chosen === 'split' && 'final-card-on')}
            onClick={() => { audio.unlock(); audio.play('click'); setPending('split'); setConfirmFinal(null); }}
            aria-pressed={chosen === 'split'}
          >
            <span className="final-card-cd" />
            <span className="final-card-title">SPLIT</span>
            <span className="final-card-sub">Trust your rival. Take half each.</span>
          </button>
          <button
            type="button" className={cx('final-card final-steal', chosen === 'steal' && 'final-card-on')}
            onClick={() => { audio.unlock(); audio.play('click'); setPending('steal'); setConfirmFinal(null); }}
            aria-pressed={chosen === 'steal'}
          >
            <span className="final-card-cd" />
            <span className="final-card-title">STEAL</span>
            <span className="final-card-sub">Take everything. Risk losing it all.</span>
          </button>
        </div>
        <div className="confirm-row final-confirm-row">
          <span className="confirm-info">
            {chosen === 'split' ? 'Split: you get half of the remaining pool if your rival also splits.' : chosen === 'steal' ? 'Steal: you get everything — unless your rival also steals. Then the pool is burned.' : 'Select SPLIT or STEAL, then confirm. This cannot be changed.'}
          </span>
          <button
            className={cx('btn', chosen === 'steal' ? 'btn-danger' : 'btn-gold')}
            disabled={!chosen || busy}
            onClick={() => { if (chosen) { if (confirmFinal === chosen) { void submit(chosen); } else { setConfirmFinal(chosen); } } }}
            data-testid="final-confirm"
          >
            {!chosen ? 'CHOOSE YOUR FATE' : confirmFinal === chosen ? `CONFIRM ${chosen.toUpperCase()} — FINAL` : `CONFIRM ${chosen.toUpperCase()}?`}
          </button>
        </div>
        {chosen && confirmFinal !== chosen ? <div className="final-confirm-hint">Tap confirm once more to lock your final decision.</div> : null}
      </>
    );
  }

  return (
    <div className={cx('stage-card', kind === 'finalBetrayal' && 'stage-final-card')}>
      {head}
      <div className="stage-body">{body || <Waiting state={state} text="Waiting for the phase to change…" />}</div>
    </div>
  );
}
