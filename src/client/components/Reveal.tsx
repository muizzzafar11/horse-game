import React from 'react';
import type {
  PublicState, PublicPlayer, GreedReveal, BetrayalReveal, DemocracyReveal,
  TraitorReveal, SacrificeReveal, AuctionReveal, FinalJudgmentReveal, FinalBetrayalReveal,
} from '../../engine/types';
import { AUCTION_POWERS, AUCTION_POWER_LABEL, AUCTION_POWER_DESC } from '../../engine/types';
import { cx, fmtMoney } from '../util';
import { Character } from '../art/Characters';
import { Icon } from '../art/Brand';
import { CpuTag } from './ui';

type ById = (id: string) => PublicPlayer | undefined;

function NameTag({ p, tag }: { p: PublicPlayer | undefined; tag?: string }) {
  if (!p) return <span className="rv-name">?</span>;
  return (
    <span className="rv-name">
      <span className="rv-name-text">{p.name}{p.isBot ? <CpuTag /> : null}</span>
      {tag ? <span className="rv-tag">{tag}</span> : null}
    </span>
  );
}

function GreedRevealView({ r, byId }: { r: GreedReveal; byId: ById }) {
  const picks = [...r.picks].sort((a, b) => b.amount - a.amount);
  const maxPick = Math.max(1, ...picks.map((p) => p.amount));
  const pct = Math.min(100, (r.total / r.limit) * 100);
  return (
    <div className={cx('rv-panel rv-greed', r.success ? 'rv-success' : 'rv-fail')}>
      <div className="rv-kicker">ROUND 1 · GREED</div>
      <h2 className="rv-title">{r.success ? 'THE TABLE HELD' : 'GREED DESTROYED THE DEAL'}</h2>
      <p className="rv-sub">
        {r.success
          ? `The table withdrew ${fmtMoney(r.total)} — under the ${fmtMoney(r.limit)} limit. Everyone gets paid.`
          : `The table tried to withdraw ${fmtMoney(r.total)} against a ${fmtMoney(r.limit)} limit. Nobody receives anything.`}
      </p>
      <div className="rv-meter" aria-label={`Collective withdrawal ${fmtMoney(r.total)} of ${fmtMoney(r.limit)}`}>
        <div className="rv-meter-track"><div className="rv-meter-fill" style={{ width: `${pct}%` }} /></div>
        <div className="rv-meter-meta">
          <span>Collective withdrawal <b className="num">{fmtMoney(r.total)}</b></span>
          <span className="num">Limit {fmtMoney(r.limit)}</span>
        </div>
      </div>
      <div className="rv-picks">
        {picks.map((p, i) => {
          const pl = byId(p.id);
          return (
            <div key={p.id} className={cx('rv-pick', p.amount >= 100000 && 'rv-pick-greedy')} style={{ animationDelay: `${i * 85}ms` }}>
              <span className="rv-av"><Character id={pl?.character ?? 0} /></span>
              <NameTag p={pl} tag={i === 0 && p.amount > 0 ? 'HIGHEST' : undefined} />
              <div className="rv-pick-bar"><i style={{ width: `${Math.max(3, (p.amount / maxPick) * 100)}%` }} /></div>
              <span className="rv-pick-amt num">{p.amount > 0 ? fmtMoney(p.amount) : '$0'}</span>
            </div>
          );
        })}
      </div>
      {!r.success ? <div className="rv-stamp rv-stamp-red">DEAL VOID</div> : null}
    </div>
  );
}

function PairCards({ r, byId }: { r: BetrayalReveal; byId: ById }) {
  return (
    <div className="rv-panel rv-pairs">
      <div className="rv-kicker">ROUND 2 · BETRAYAL</div>
      <h2 className="rv-title">WHO STABBED WHO?</h2>
      <div className="rv-pair-grid">
        {r.pairs.map((pair, i) => {
          const a = byId(pair.a);
          const b = byId(pair.b);
          const badA = pair.aChoice === 'steal';
          const badB = pair.bChoice === 'steal';
          return (
            <div key={i} className={cx('rv-pair', (badA || badB) && 'rv-pair-betray', i === r.pairs.length - 1 && r.pairs.length === 5 && 'rv-pair-wide')} style={{ animationDelay: `${i * 130}ms` }}>
              <div className="rv-side">
                <span className="rv-av rv-av-lg"><Character id={a?.character ?? 0} mood={badA ? 'suspicious' : 'happy'} /></span>
                <NameTag p={a} />
                <span className={cx('rv-choice', badA ? 'rv-choice-bad' : 'rv-choice-good')}>{pair.aChoice.toUpperCase()}</span>
                <span className={cx('rv-gain', pair.aGain > 0 ? 'num' : 'num rv-zero')}>{pair.aGain > 0 ? `+${fmtMoney(pair.aGain)}` : '$0'}</span>
              </div>
              <div className={cx('rv-vs', (badA || badB) && 'rv-vs-betray')}>VS</div>
              <div className="rv-side">
                <span className="rv-av rv-av-lg"><Character id={b?.character ?? 0} mood={badB ? 'suspicious' : 'happy'} /></span>
                <NameTag p={b} />
                <span className={cx('rv-choice', badB ? 'rv-choice-bad' : 'rv-choice-good')}>{pair.bChoice.toUpperCase()}</span>
                <span className={cx('rv-gain', pair.bGain > 0 ? 'num' : 'num rv-zero')}>{pair.bGain > 0 ? `+${fmtMoney(pair.bGain)}` : '$0'}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="rv-pairs-legend">Unpaid money stays in the central prize pool.</div>
    </div>
  );
}

function VoteRevealView({ r, state, byId, mode }: { r: DemocracyReveal | FinalJudgmentReveal; state: PublicState; byId: ById; mode: 'democracy' | 'finalJudgment' }) {
  const isFinal = mode === 'finalJudgment';
  const rv = r as FinalJudgmentReveal;
  const ballots: any[] = r.ballots;
  const finalists: string[] = isFinal ? rv.finalists : [];
  const eliminated: string[] = r.eliminated;
  const saves = !isFinal ? ((r as DemocracyReveal).saves ?? []) : [];
  const ids = new Set<string>();
  for (const b of ballots) {
    ids.add(b.voter);
    if (b.target) ids.add(b.target);
    if ('targets' in b && Array.isArray(b.targets)) b.targets.forEach((t: string) => ids.add(t));
  }
  for (const id of Object.keys(r.counts)) ids.add(id);
  for (const id of eliminated) ids.add(id);
  for (const id of finalists) ids.add(id);
  for (const s of saves) { ids.add(s.wardId); ids.add(s.replacementId ?? ''); }
  ids.delete('');
  const rows = [...ids].map((id) => ({ id, count: r.counts[id] || 0 })).sort((a, b) => b.count - a.count);
  const maxCount = Math.max(1, ...rows.map((x) => x.count));
  const votersFor = (targetId: string) => ballots
    .filter((b) => (typeof b.target === 'string' ? b.target === targetId : Array.isArray(b.targets) && b.targets.includes(targetId)))
    .map((b) => b.voter as string);

  const title = isFinal ? 'YOUR FINALISTS' : 'THE TABLE HAS SPOKEN';
  const sub = isFinal
    ? `${finalists.map((id) => byId(id)?.name || '?').join(' and ')} will fight for the prize.`
    : `${eliminated.map((id) => byId(id)?.name || '?').join(' and ')} ${eliminated.length === 1 ? 'is' : 'are'} eliminated. They keep their secured money.`;

  return (
    <div className={cx('rv-panel rv-votes', isFinal && 'rv-final-judgment')}>
      <div className="rv-kicker">{isFinal ? 'ROUND 9 · FINAL JUDGMENT' : `ROUND ${state.round.roundNumber} · DEMOCRACY`}</div>
      <h2 className="rv-title">{title}</h2>
      <p className="rv-sub">{sub}</p>
      {r.runoff ? (
        <div className="rv-runoff">
          <Icon name="info" size={14} />
          Tie at the boundary → {r.runoff.random ? 'random draw among tied candidates' : 'short runoff vote'}
          {r.runoff.selected.length ? <> → <strong>{r.runoff.selected.map((id) => byId(id)?.name).join(', ')}</strong></> : null}
        </div>
      ) : null}
      {isFinal && rv.random && !r.runoff ? <div className="rv-runoff"><Icon name="info" size={14} /> Tie for the last finalist spot was settled by a random draw.</div> : null}
      {saves.map((s, i) => (
        <div key={i} className="rv-runoff rv-save-note">
          <Icon name="lock" size={14} /> Secret Protector shield: <strong>{byId(s.wardId)?.name || '?'}</strong> was saved by <strong>{byId(s.protectorId)?.name || '?'}</strong>.
          {s.replacementId ? <> <strong>{byId(s.replacementId)?.name || '?'}</strong> took the eliminated seat.</> : null}
        </div>
      ))}
      <div className="rv-vote-list">
        {rows.map((row, i) => {
          const p = byId(row.id);
          const out = eliminated.includes(row.id);
          const fin = finalists.includes(row.id);
          const voters = votersFor(row.id);
          return (
            <div key={row.id} className={cx('rv-vote-row', out && 'rv-vote-out', fin && 'rv-vote-final', rv.immuneId === row.id && 'rv-vote-immune')} style={{ animationDelay: `${i * 90}ms` }}>
              <span className="rv-av"><Character id={p?.character ?? 0} mood={out ? 'defeat' : fin ? 'happy' : 'idle'} /></span>
              <div className="rv-vote-main">
                <div className="rv-vote-top">
                  <NameTag p={p} tag={out ? (isFinal ? 'OUT · misses final' : 'ELIMINATED') : fin ? (rv.immuneId === row.id ? 'FINALIST · IMMUNE' : 'FINALIST') : rv.immuneId === row.id ? 'IMMUNE' : undefined} />
                  <span className="rv-vote-count num">{row.count} <small>{row.count === 1 ? 'vote' : 'votes'}</small></span>
                </div>
                <div className="rv-vote-bar"><i style={{ width: `${(row.count / maxCount) * 100}%` }} /></div>
                <div className="rv-voters">
                  {voters.length > 0 ? voters.map((vid, k) => {
                    const vp = byId(vid);
                    return (
                      <span key={`${vid}-${k}`} className="rv-voter" title={`${vp?.name || '?'} voted for ${p?.name || '?'}`}>
                        <Character id={vp?.character ?? 0} />
                      </span>
                    );
                  }) : <span className="rv-no-votes">no votes</span>}
                  {out && p ? <span className="rv-keeps num">keeps {fmtMoney(p.secured)}</span> : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TraitorRevealView({ r, byId }: { r: TraitorReveal; byId: ById }) {
  const traitor = byId(r.traitorId);
  const accused = r.accusedId ? byId(r.accusedId) : null;
  const rows = Object.entries(r.counts).map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
  const maxCount = Math.max(1, ...rows.map((x) => x.count));
  const votersFor = (targetId: string) => r.ballots.filter((b) => b.target === targetId).map((b) => b.voter);
  return (
    <div className={cx('rv-panel rv-votes rv-traitor', r.success ? 'rv-traitor-win' : 'rv-traitor-fail')}>
      <div className="rv-kicker">ROUND 4 · THE TRAITOR</div>
      <h2 className="rv-title">{r.success ? 'THE TRAITOR WON' : 'THE TABLE SAW THROUGH IT'}</h2>
      <p className="rv-sub">
        {r.success
          ? <>{traitor?.name || '?'} was the Traitor. {r.accusedVotes} players voted for innocent {accused?.name || '?'} — the Traitor takes <b className="num">{fmtMoney(r.bonus)}</b> from the prize pool.</>
          : <>{traitor?.name || '?'} was the Traitor, but {r.accusedVotes} {r.accusedVotes === 1 ? 'vote' : 'votes'} on one innocent player {r.accusedVotes === 1 ? 'was' : 'were'} not enough. {r.threshold} were needed. No bonus.</>}
      </p>
      <div className="rv-auction-winner">
        <span className="rv-av rv-av-xl"><Character id={traitor?.character ?? 0} mood={r.success ? 'happy' : 'suspicious'} /></span>
        <div>
          <div className="rv-immunity-token rv-traitor-token"><Icon name="skull" size={16} /> THE TRAITOR</div>
          <div className="rv-auction-name">{traitor?.name || '?'}{traitor?.isBot ? <CpuTag /> : null}</div>
          <div className="rv-auction-bid">
            {r.success
              ? <>Took <b className="num">{fmtMoney(r.bonus)}</b> from the prize pool</>
              : <>No bonus paid · {r.threshold} votes on the same innocent player were needed</>}
          </div>
        </div>
      </div>
      <div className="rv-runoff"><Icon name="info" size={14} /> Only votes from players other than the Traitor count. Nobody is eliminated in this round.</div>
      <div className="rv-vote-list">
        {rows.map((row, i) => {
          const p = byId(row.id);
          const voters = votersFor(row.id);
          const isTraitor = row.id === r.traitorId;
          const isAccused = row.id === r.accusedId;
          return (
            <div key={row.id} className={cx('rv-vote-row', isTraitor && 'rv-vote-traitor', isAccused && r.success && 'rv-vote-final')} style={{ animationDelay: `${i * 90}ms` }}>
              <span className="rv-av"><Character id={p?.character ?? 0} mood={isTraitor ? (r.success ? 'happy' : 'suspicious') : 'idle'} /></span>
              <div className="rv-vote-main">
                <div className="rv-vote-top">
                  <NameTag p={p} tag={isTraitor ? 'THE TRAITOR' : isAccused ? (r.success ? `INNOCENT · ${r.accusedVotes} VOTES` : `TOP TARGET · ${r.accusedVotes}`) : undefined} />
                  <span className="rv-vote-count num">{row.count} <small>{row.count === 1 ? 'vote' : 'votes'}</small></span>
                </div>
                <div className="rv-vote-bar"><i style={{ width: `${(row.count / maxCount) * 100}%` }} /></div>
                <div className="rv-voters">
                  {voters.length > 0 ? voters.map((vid, k) => {
                    const vp = byId(vid);
                    return (
                      <span key={`${vid}-${k}`} className="rv-voter" title={`${vp?.name || '?'} voted for ${p?.name || '?'}`}>
                        <Character id={vp?.character ?? 0} />
                      </span>
                    );
                  }) : <span className="rv-no-votes">no votes</span>}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SacrificeRevealView({ r, byId }: { r: SacrificeReveal; byId: ById }) {
  const chosen = r.chosen ? byId(r.chosen) : null;
  return (
    <div className={cx('rv-panel rv-sacrifice', r.success ? 'rv-sac-success' : 'rv-sac-fail')}>
      <div className="rv-kicker">ROUND 6 · THE SACRIFICE</div>
      <h2 className="rv-title">{r.success ? `${(chosen?.name || 'A PLAYER').toUpperCase()} LEFT THE GAME` : 'NOBODY VOLUNTEERED'}</h2>
      <p className="rv-sub">
        {r.success
          ? <><b>{chosen?.name || '?'}</b> sacrificed themselves. <b className="num">{fmtMoney(r.grant)}</b> was added to the prize pool. They keep their secured money and now watch as a spectator.</>
          : <>No player left the game. <b className="num">{fmtMoney(r.burned)}</b> burned from the prize pool.</>}
      </p>
      {chosen ? (
        <div className="rv-auction-winner">
          <span className="rv-av rv-av-xl"><Character id={chosen.character} mood="defeat" /></span>
          <div>
            <div className="rv-immunity-token rv-sac-token"><Icon name="flag" size={16} /> VOLUNTEER</div>
            <div className="rv-auction-name">{chosen.name}{chosen.isBot ? <CpuTag /> : null}</div>
            <div className="rv-auction-bid">
              Left in Round 6 · {r.random ? `${r.volunteers.length} volunteers, random draw` : 'sole volunteer'}
            </div>
          </div>
        </div>
      ) : null}
      {r.volunteers.length > 0 ? (
        <div className="rv-winners-head">
          Volunteers: {r.volunteers.map((id) => byId(id)?.name || '?').join(', ')}{r.random ? <> · server drew <b>{chosen?.name || '?'}</b> at random</> : null}
        </div>
      ) : (
        <div className="rv-winners-head">Prize pool − <b className="num">{fmtMoney(r.burned)}</b> · no seat was lost</div>
      )}
    </div>
  );
}

function AuctionRevealView({ r, byId }: { r: AuctionReveal; byId: ById }) {
  const bids = [...r.bids].sort((a, b) => b.amount - a.amount);
  const maxBid = Math.max(1, ...bids.map((b) => b.amount));
  const byPower = new Map(r.powers.map((p) => [p.power, p]));
  const wonAny = r.powers.some((p) => p.winner);
  return (
    <div className="rv-panel rv-auction">
      <div className="rv-kicker">ROUND 8 · THE AUCTION</div>
      <h2 className="rv-title">{wonAny ? 'THE POWERS ARE SOLD' : 'NO SALE'}</h2>
      <div className="rv-powers">
        {AUCTION_POWERS.map((power) => {
          const res = byPower.get(power);
          const w = res?.winner ? byId(res.winner) : null;
          return (
            <div key={power} className={cx('rv-power', w && 'rv-power-won')}>
              <div className="rv-power-name">
                <Icon name={power === 'immunity' ? 'crown' : power === 'spy' ? 'eye' : 'check'} size={15} /> {AUCTION_POWER_LABEL[power].toUpperCase()}
              </div>
              <div className="rv-power-desc">{AUCTION_POWER_DESC[power]}</div>
              {w && res ? (
                <div className="rv-power-winner">
                  <span className="rv-av"><Character id={w.character} mood="happy" /></span>
                  <div>
                    <div className="rv-power-who">{w.name}{w.isBot ? <CpuTag /> : null}</div>
                    <div className="rv-power-bid">Paid <b className="num">{fmtMoney(res.winningBid)}</b> into the pool</div>
                  </div>
                </div>
              ) : <div className="rv-power-none">Unsold</div>}
            </div>
          );
        })}
      </div>
      {r.rebid && r.rebid.map((t, i) => (
        <div key={i} className="rv-runoff">
          <Icon name="info" size={14} /> {AUCTION_POWER_LABEL[t.power]} top bid was tied → sealed rebid: {t.bids.map((b) => `${byId(b.id)?.name || '?'} ${fmtMoney(b.amount)}`).join(' · ')}{t.random ? ' · still tied → random draw' : ''}
        </div>
      ))}
      <div className="rv-bids">
        {bids.map((b, i) => {
          const p = byId(b.id);
          const res = byPower.get(b.power);
          const won = res?.winner === b.id;
          return (
            <div key={b.id} className={cx('rv-bid-row', won && 'rv-bid-win')} style={{ animationDelay: `${i * 90}ms` }}>
              <span className="rv-av"><Character id={p?.character ?? 0} mood={won ? 'happy' : 'idle'} /></span>
              <NameTag p={p} tag={b.amount > 0 ? `${AUCTION_POWER_LABEL[b.power].toUpperCase()}${won ? ' · WINNER' : ''}` : undefined} />
              <div className="rv-pick-bar"><i style={{ width: `${Math.max(2, (b.amount / maxBid) * 100)}%` }} /></div>
              <span className="rv-pick-amt num">{fmtMoney(b.amount)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Finale({ state, r }: { state: PublicState; r: FinalBetrayalReveal }) {
  const a = state.players.find((p) => p.id === r.a);
  const b = state.players.find((p) => p.id === r.b);
  const bothSplit = r.aChoice === 'split' && r.bChoice === 'split';
  const bothSteal = r.aChoice === 'steal' && r.bChoice === 'steal';
  const winner = r.winner ? state.players.find((p) => p.id === r.winner) : null;
  const myId = state.you?.id ?? null;
  const iWon = !!myId && myId === r.winner;
  const title = bothSplit ? 'THEY TRUSTED EACH OTHER' : bothSteal ? 'NOBODY TRUSTED NOBODY' : `${(winner?.name || 'Someone').toUpperCase()} TOOK IT ALL`;
  const payA = r.payouts[r.a] ?? 0;
  const payB = r.payouts[r.b] ?? 0;
  const sparks = React.useMemo(() => Array.from({ length: bothSplit || r.winner ? 26 : 18 }, (_, i) => ({
    left: (i * 37 + 9) % 100, delay: ((i * 7) % 20) / 10, dur: 1.8 + ((i * 11) % 12) / 10, col: i % 3,
  })), [bothSplit, r.winner]);

  return (
    <div className={cx('finale', bothSplit ? 'finale-split' : bothSteal ? 'finale-burn' : 'finale-steal')} role="dialog" aria-label="Final decision reveal">
      <div className="finale-glow" />
      <div className="finale-sparks" aria-hidden="true">
        {sparks.map((s, i) => <i key={i} className={`spark spark-${bothSplit || r.winner ? s.col : 'ember'}`} style={{ left: `${s.left}%`, animationDelay: `${s.delay}s`, animationDuration: `${s.dur}s` }} />)}
      </div>
      <div className="finale-top">
        <div className="finale-kicker">ROUND 10 · THE ULTIMATE BETRAYAL</div>
        <div className="finale-pool">The prize on the table: <b className="num">{fmtMoney(r.poolBefore)}</b></div>
      </div>

      <div className="finale-stage">
        <div className={cx('finale-side finale-side-a', r.aChoice === 'steal' ? 'is-steal' : 'is-split', r.winner === r.a ? 'is-winner' : bothSteal ? 'is-burn' : 'is-loser')}>
          <div className="finale-char">
            <Character id={a?.character ?? 0} mood={bothSplit ? 'happy' : r.winner === r.a ? 'happy' : r.aChoice === 'steal' && bothSteal ? 'defeat' : r.winner === r.b ? 'shocked' : 'suspicious'} />
          </div>
          <div className="finale-name">{a?.name}{a?.isBot ? <CpuTag /> : null}</div>
          <div className={cx('finale-card', r.aChoice === 'steal' ? 'fc-steal' : 'fc-split')}>
            <span className="fc-back">?</span>
            <span className="fc-front">{r.aChoice === 'steal' ? 'STEAL' : 'SPLIT'}</span>
          </div>
          <div className="finale-pay num">{payA > 0 ? `+${fmtMoney(payA)}` : '$0'}</div>
        </div>

        <div className="finale-center">
          <div className="finale-vs">VS</div>
          <div className="finale-timer" aria-hidden="true"><span /></div>
        </div>

        <div className={cx('finale-side finale-side-b', r.bChoice === 'steal' ? 'is-steal' : 'is-split', r.winner === r.b ? 'is-winner' : bothSteal ? 'is-burn' : 'is-loser')}>
          <div className="finale-char">
            <Character id={b?.character ?? 0} mood={bothSplit ? 'happy' : r.winner === r.b ? 'happy' : r.bChoice === 'steal' && bothSteal ? 'defeat' : r.winner === r.a ? 'shocked' : 'suspicious'} />
          </div>
          <div className="finale-name">{b?.name}{b?.isBot ? <CpuTag /> : null}</div>
          <div className={cx('finale-card', r.bChoice === 'steal' ? 'fc-steal' : 'fc-split')}>
            <span className="fc-back">?</span>
            <span className="fc-front">{r.bChoice === 'steal' ? 'STEAL' : 'SPLIT'}</span>
          </div>
          <div className="finale-pay num">{payB > 0 ? `+${fmtMoney(payB)}` : '$0'}</div>
        </div>
      </div>

      <div className="finale-outcome">
        <h2 className="finale-title">{title}</h2>
        <p className="finale-line">
          {bothSplit ? (
            <>Both finalists chose SPLIT. Each walks away with <b className="num">{fmtMoney(payA)}</b>{r.remainderTo ? <> — the odd dollar goes to {state.players.find((p) => p.id === r.remainderTo)?.name || 'the lower balance'}</> : null}.</>
          ) : bothSteal ? (
            <>Both finalists chose STEAL. <b className="num">{fmtMoney(r.burned)}</b> burns. Nobody gets the pool.</>
          ) : (
            <>{winner?.name || 'The winner'} chose STEAL. {winner?.name || 'The winner'} takes <b className="num">{fmtMoney(r.payouts[r.winner || ''] || 0)}</b>. Secured balances stay untouched.</>
          )}
        </p>
        {iWon ? <div className="finale-you">You won the final decision.</div> : myId === r.a || myId === r.b ? <div className="finale-you finale-you-lost">You were in the final two.</div> : null}
      </div>
    </div>
  );
}

export default function Reveal({ state }: { state: PublicState }) {
  if (state.step !== 'reveal' || !state.reveal) return null;
  const r = state.reveal;
  const byId: ById = (id) => state.players.find((p) => p.id === id);
  if (r.kind === 'finalBetrayal') return <Finale state={state} r={r} />;
  return (
    <div className="reveal-layer" aria-live="polite">
      {r.kind === 'greed' ? <GreedRevealView r={r} byId={byId} /> : null}
      {r.kind === 'betrayal' ? <PairCards r={r} byId={byId} /> : null}
      {r.kind === 'democracy' ? <VoteRevealView r={r} state={state} byId={byId} mode="democracy" /> : null}
      {r.kind === 'traitor' ? <TraitorRevealView r={r} byId={byId} /> : null}
      {r.kind === 'sacrifice' ? <SacrificeRevealView r={r} byId={byId} /> : null}
      {r.kind === 'finalJudgment' ? <VoteRevealView r={r} state={state} byId={byId} mode="finalJudgment" /> : null}
      {r.kind === 'auction' ? <AuctionRevealView r={r} byId={byId} /> : null}
    </div>
  );
}
