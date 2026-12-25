import React from 'react';
import type { PlayerResult } from '../../engine/types';
import { ACHIEVEMENTS } from '../../engine/types';
import { CHARACTERS } from '../../engine/characters';
import { useApp } from '../store';
import { api } from '../net';
import { audio } from '../audio';
import { copyText, cx, fmtDuration, fmtMoney, ordinal } from '../util';
import { Character } from '../art/Characters';
import { Emblem, Icon } from '../art/Brand';
import { CpuTag, MoneyTicker, Spinner } from '../components/ui';
import {
  CARD_FORMATS, renderShareCard, downloadCanvas, shareCanvasNative, characterToDataUrl, makeQrDataUrl,
  type CardFormat,
} from '../share';

export default function Results() {
  const state = useApp((s) => s.state);
  const profile = useApp((s) => s.profile);
  const lobby = useApp((s) => s.lobby);
  const settings = useApp((s) => s.settings);
  const addToast = useApp((s) => s.addToast);
  const results = state?.results;

  const [format, setFormat] = React.useState<CardFormat>('story');
  const [qr, setQr] = React.useState('');
  const [charImg, setCharImg] = React.useState<HTMLImageElement | null>(null);
  const [rendering, setRendering] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const soundRef = React.useRef(false);

  const myId = state?.you?.id ?? profile?.id ?? null;
  const me = results && myId ? results.players.find((p) => p.id === myId) || null : null;
  const winner = results ? results.players.find((p) => p.id === results.winnerId) || null : null;
  const cardPlayer: PlayerResult | null = me || results?.players[0] || null;
  const winnerIsMe = !!(me && results && results.winnerId === me.id);
  const siteUrl = typeof window !== 'undefined' ? window.location.origin + '/' : '';
  const roomInvite = lobby?.inviteUrl || (lobby?.code ? `${window.location.origin}/r/${lobby.code}` : siteUrl);
  const shareUrl = siteUrl;

  const finalistDetails = React.useMemo(() => {
    if (!results) return [];
    const fo = results.finalOutcome;
    return results.finalists.map((id) => {
      const p = results.players.find((x) => x.id === id)!;
      let gain = 0;
      let note = '';
      if (fo) {
        const bothSplit = fo.aChoice === 'split' && fo.bChoice === 'split';
        const bothSteal = fo.aChoice === 'steal' && fo.bChoice === 'steal';
        if (bothSplit) { gain = Math.floor(fo.poolBefore / 2); note = 'SPLIT · shared the last prize'; }
        else if (bothSteal) { gain = 0; note = 'STEAL · the prize burned'; }
        else {
          const stolen = p.finalDecision === 'steal';
          gain = stolen ? fo.poolBefore : 0;
          note = stolen ? 'STEAL · took the whole prize' : 'SPLIT · trusted a thief';
        }
      }
      return { p, gain, note };
    });
  }, [results]);

  const outcomeLine = React.useMemo(() => {
    if (!results) return '';
    const fo = results.finalOutcome;
    if (!fo) return '';
    const A = results.players.find((p) => p.id === fo.a);
    const B = results.players.find((p) => p.id === fo.b);
    if (!A || !B) return '';
    if (fo.aChoice === 'split' && fo.bChoice === 'split') return `${A.name} and ${B.name} both chose SPLIT and shared the last prize.`;
    if (fo.aChoice === 'steal' && fo.bChoice === 'steal') return `Both finalists chose STEAL. ${fmtMoney(fo.burned)} burned. Nobody took the pool.`;
    const thief = fo.aChoice === 'steal' ? A : B;
    const victim = fo.aChoice === 'steal' ? B : A;
    return `${thief.name} chose STEAL while ${victim.name} chose SPLIT — taking the entire remaining prize.`;
  }, [results]);

  React.useEffect(() => {
    audio.unlock();
    if (soundRef.current) return;
    soundRef.current = true;
    const t = window.setTimeout(() => {
      if (winnerIsMe) audio.play('victory');
      else audio.play('defeat');
    }, 250);
    return () => window.clearTimeout(t);
  }, [winnerIsMe]);

  React.useEffect(() => {
    if (!cardPlayer) return;
    let alive = true;
    void makeQrDataUrl(shareUrl).then((q) => { if (alive) setQr(q); });
    void characterToDataUrl(cardPlayer.character).then((img) => { if (alive) setCharImg(img); });
    return () => { alive = false; };
  }, [cardPlayer?.id, shareUrl]);

  React.useEffect(() => {
    if (!results || !cardPlayer || !canvasRef.current) return;
    let alive = true;
    setRendering(true);
    const data = { results, me: cardPlayer, url: shareUrl, qr, charImg };
    void renderShareCard(canvasRef.current, format, data).then(() => { if (alive) setRendering(false); }).catch(() => { if (alive) setRendering(false); });
    return () => { alive = false; };
  }, [results, cardPlayer?.id, format, qr, charImg, shareUrl]);

  if (!state || !results || !cardPlayer) return null;
  const reduced = settings.reducedMotion;
  const myAchievements = ACHIEVEMENTS.filter((a) => me && profile?.achievements?.includes(a.key));
  const highestSecured = Math.max(...results.players.map((p) => p.secured));
  const modeLabel = results.practice ? 'PRACTICE' : results.ranked ? 'QUICK PLAY · RANKED' : results.mode === 'quick' ? 'QUICK PLAY' : 'PRIVATE ROOM';

  const guard = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    audio.unlock(); audio.play('click');
    setBusy(key);
    try { await fn(); } finally { setBusy(null); }
  };

  const playAgain = () => guard('again', async () => {
    const wasPractice = results.mode === 'practice';
    await api.leaveRoom();
    if (wasPractice) await api.practice(); else await api.quickPlay();
  });

  const rematch = () => guard('rematch', async () => {
    await api.rematch();
  });

  const goHome = () => guard('home', async () => {
    await api.leaveRoom();
  });

  const download = () => guard('download', async () => {
    if (!canvasRef.current) return;
    const ok = await downloadCanvas(canvasRef.current, `trust-nobody-${cardPlayer.personality.key}-${format}.png`);
    addToast(ok ? 'Result card downloaded.' : 'Could not save the image on this device.', ok ? 'gold' : 'error');
    if (ok) api.analytics('result_download', { format });
  });

  const nativeShare = () => guard('share', async () => {
    if (!canvasRef.current) return;
    api.analytics('share_click', { kind: 'card', format });
    const r = await shareCanvasNative(canvasRef.current, 'TRUST NOBODY', `${cardPlayer.name}: ${cardPlayer.personality.title} — ${fmtMoney(cardPlayer.secured)}. Think you can beat that?`);
    if (r === 'unsupported') {
      const ok = await downloadCanvas(canvasRef.current, `trust-nobody-${cardPlayer.personality.key}-${format}.png`);
      addToast(ok ? 'Sharing is not available here — image downloaded instead.' : 'Sharing is not supported on this device.', 'info');
    } else if (r === 'shared') addToast('Result shared.', 'gold');
  });

  const copyChallenge = async () => {
    audio.play('click');
    const ok = await copyText(`${shareUrl}?challenge=${me ? me.secured : cardPlayer.secured}`);
    api.analytics('share_click', { kind: 'challenge_copy' });
    addToast(ok ? `Challenge link copied — dare a friend to beat ${fmtMoney(cardPlayer.secured)}.` : 'Copy failed. Copy the address bar instead.', ok ? 'gold' : 'error');
  };

  const inviteFriends = async () => {
    audio.play('click');
    const ok = await copyText(roomInvite);
    api.analytics('invite_copy', { kind: 'results' });
    addToast(ok ? 'Invite link copied.' : 'Copy failed.', ok ? 'gold' : 'error');
  };

  const confetti = winnerIsMe && !reduced ? Array.from({ length: 54 }, (_, i) => ({
    left: (i * 37 + 13) % 100, delay: ((i * 11) % 30) / 10, dur: 2.6 + ((i * 7) % 20) / 10,
    col: i % 4, rot: (i * 47) % 360,
  })) : [];

  return (
    <div className="screen results">
      {confetti.length > 0 ? (
        <div className="confetti" aria-hidden="true">
          {confetti.map((c, i) => <i key={i} className={`cf cf-${c.col}`} style={{ left: `${c.left}%`, animationDelay: `${c.delay}s`, animationDuration: `${c.dur}s`, transform: `rotate(${c.rot}deg)` }} />)}
        </div>
      ) : null}

      <header className="topbar results-topbar">
        <div className="topbar-brand"><Emblem size={34} /><span className="topbar-name">TRUST NOBODY</span></div>
        <div className="topbar-actions">
          <span className="res-mode-badge">{modeLabel}</span>
          <button className="btn btn-ghost btn-sm" onClick={() => void goHome()} disabled={!!busy}><Icon name="logout" size={16} /> HOME</button>
        </div>
      </header>

      <main className="results-main">
        {/* ---------- HERO ---------- */}
        <section className={cx('res-hero panel', winnerIsMe && 'res-hero-win', me?.finalist && 'res-hero-final')}>
          <div className="res-hero-main">
            <div className="res-kicker">FINAL RESULTS · {fmtDuration(results.durationMs)} · {results.humanCount} HUMAN{results.humanCount === 1 ? '' : 'S'} + {results.botCount} CPU</div>
            <h1 className="res-title">
              {winnerIsMe ? 'YOU WON THE VAULT' : <>{winner?.name?.toUpperCase()} WON THE VAULT</>}
            </h1>
            <p className="res-outcome">{outcomeLine}</p>
            {me ? (
              <div className="res-me">
                <div className="res-me-ava"><Character id={me.character} mood={winnerIsMe ? 'happy' : me.finalist ? 'idle' : 'suspicious'} /></div>
                <div className="res-me-info">
                  <div className="res-me-name">{me.name}{me.finalist ? <span className="res-final-tag"><Icon name="crown" size={12} /> FINALIST</span> : null}</div>
                  <div className="res-me-title">{me.personality.title}</div>
                  <p className="res-me-sentence">“{me.personality.sentence}”</p>
                </div>
                <div className="res-me-money">
                  <div className="res-money-label">{winnerIsMe ? 'YOUR WINNINGS' : 'YOU SECURED'}</div>
                  <div className="res-money-amount"><MoneyTicker value={me.secured} /></div>
                  <div className="res-money-rank">{ordinal(me.rank)} place</div>
                  {me.bonus > 0 ? <div className="res-money-bonus">+ {fmtMoney(me.bonus)} objective bonus</div> : null}
                </div>
              </div>
            ) : (
              <div className="res-spectator-note"><Icon name="eye" size={15} /> You watched this match as a spectator. Play a match to get your own result card.</div>
            )}
          </div>

          <div className="res-finalists">
            <div className="res-finalists-label">THE FINAL TWO</div>
            {finalistDetails.map(({ p, gain, note }) => (
              <div key={p.id} className={cx('res-finalist', p.id === results.winnerId && 'res-finalist-win')}>
                <div className="res-finalist-ava"><Character id={p.character} mood={p.finalDecision === 'steal' && p.id !== results.winnerId ? 'shocked' : gain > 0 ? 'happy' : p.finalDecision === 'steal' ? 'defeat' : 'idle'} /></div>
                <div className="res-finalist-info">
                  <div className="res-finalist-name">{p.name}{p.isBot ? <CpuTag /> : null}{p.id === myId ? <span className="you-tag">YOU</span> : null}</div>
                  <div className={cx('res-finalist-note', p.finalDecision === 'steal' ? 'is-steal' : 'is-split')}>
                    {p.finalDecision ? p.finalDecision.toUpperCase() : '—'} · {note.split('· ')[1] || ''}
                  </div>
                </div>
                <div className={cx('res-finalist-gain', 'num', gain > 0 ? 'gain-pos' : 'gain-zero')}>{gain > 0 ? `+${fmtMoney(gain)}` : '+$0'}</div>
              </div>
            ))}
            <div className="res-finalists-foot">Previously secured balances stay protected · Burned: <b className="num">{fmtMoney(results.burned)}</b></div>
          </div>
        </section>

        {/* ---------- STATS ---------- */}
        {me ? (
          <section className="res-section">
            <h2 className="res-h2"><span>YOUR MATCH</span></h2>
            <div className="res-stats">
              <div className="res-stat"><span className="rs-v num rs-gold">{fmtMoney(me.secured)}</span><span className="rs-l">Secured from the game</span></div>
              <div className="res-stat"><span className="rs-v num rs-green">{me.bonus > 0 ? `+${fmtMoney(me.bonus)}` : '$0'}</span><span className="rs-l">Objective bonus</span></div>
              <div className="res-stat"><span className="rs-v rs-v-text">{me.objective.title}{me.objective.achieved ? ' · DONE' : ' · MISSED'}</span><span className="rs-l">Secret objective</span></div>
              <div className="res-stat"><span className="rs-v num">{ordinal(me.rank)}</span><span className="rs-l">Final ranking</span></div>
              <div className="res-stat"><span className="rs-v num">{me.roundsSurvived}<small> / 10</small></span><span className="rs-l">Rounds survived</span></div>
              <div className="res-stat"><span className="rs-v num rs-red">{me.betrayalsSucceeded}<small> of {me.betrayals}</small></span><span className="rs-l">Successful betrayals</span></div>
              <div className="res-stat"><span className="rs-v num">{me.betrayedBy}</span><span className="rs-l">Players who betrayed you</span></div>
              <div className="res-stat"><span className="rs-v num rs-blue">{me.votesReceived}</span><span className="rs-l">Votes received</span></div>
              <div className="res-stat"><span className="rs-v num rs-green">{me.cooperative}</span><span className="rs-l">Cooperative decisions</span></div>
              <div className="res-stat"><span className="rs-v num">{fmtMoney(highestSecured)}</span><span className="rs-l">Highest secured balance</span></div>
              <div className="res-stat"><span className="rs-v num">{fmtDuration(results.durationMs)}</span><span className="rs-l">Match duration</span></div>
              <div className="res-stat"><span className="rs-v rs-v-text">{me.finalDecision ? me.finalDecision.toUpperCase() : (me.finalist ? '—' : 'DID NOT REACH')}</span><span className="rs-l">Final decision</span></div>
            </div>
            {myAchievements.length > 0 ? (
              <div className="res-achievements">
                <span className="res-ach-label">ACHIEVEMENTS IN YOUR PROFILE</span>
                <div className="res-ach-list">
                  {myAchievements.map((a) => <span key={a.key} className="ach-chip"><Icon name="trophy" size={13} /> {a.name}</span>)}
                </div>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* ---------- SECRET OBJECTIVES ---------- */}
        <section className="res-section">
          <h2 className="res-h2"><span>SECRET OBJECTIVES REVEALED</span></h2>
          <div className="res-objectives">
            {results.players.slice().sort((a, b) => (Number(b.objective.achieved) - Number(a.objective.achieved)) || b.objective.reward - a.objective.reward || a.rank - b.rank).map((p) => (
              <div key={p.id} className={cx('res-obj', p.objective.achieved && 'res-obj-done', p.id === myId && 'res-obj-me')}>
                <span className="res-obj-av"><Character id={p.character} mood={p.objective.achieved ? 'happy' : 'idle'} /></span>
                <div className="res-obj-main">
                  <div className="res-obj-top">
                    <span className="res-obj-name">{p.name}{p.isBot ? <CpuTag /> : null}{p.id === myId ? <span className="you-tag">YOU</span> : null}</span>
                    <span className="res-obj-title">{p.objective.title}</span>
                  </div>
                  <div className="res-obj-desc">
                    {p.objective.description}
                    {p.objective.key === 'protector' && p.objective.wardName ? <> Assigned player: <b>{p.objective.wardName}</b>.</> : null}
                  </div>
                </div>
                <div className={cx('res-obj-status', p.objective.achieved ? 'is-done' : 'is-missed')}>
                  {p.objective.achieved
                    ? <><Icon name="check" size={13} /> DONE <b className="num">+{fmtMoney(p.bonus)}</b></>
                    : <><Icon name="close" size={13} /> MISSED</>}
                </div>
              </div>
            ))}
          </div>
          <p className="res-obj-note">Secret objective bonuses are paid by the house, not from the prize pool. Money added by the house this match: <b className="num">{fmtMoney(results.minted)}</b> (completed objectives{results.minted > 0 ? ' and any Sacrifice grant' : ''}).</p>
        </section>

        {/* ---------- STANDINGS + TIMELINE ---------- */}
        <div className="res-two-col">
          <section className="panel res-standings">
            <h2 className="res-h2 res-h2-tight"><span>FINAL STANDINGS</span></h2>
            <div className="res-table" role="table" aria-label="Final standings">
              {results.players.map((p) => {
                const ch = CHARACTERS[p.character % 16];
                return (
                  <div key={p.id} role="row" className={cx('res-row', p.id === myId && 'res-row-me', p.id === results.winnerId && 'res-row-win', p.finalist && 'res-row-final')}>
                    <span className="res-rank num">{p.rank}</span>
                    <span className="res-row-av"><Character id={p.character} mood={p.id === results.winnerId ? 'happy' : p.finalist ? 'idle' : 'defeat'} /></span>
                    <span className="res-row-name">
                      <span className="res-row-nm">{p.name}{p.isBot ? <CpuTag /> : null}{p.id === myId ? <span className="you-tag">YOU</span> : null}{p.id === results.winnerId ? <span className="res-crown"><Icon name="crown" size={12} /> WINNER</span> : p.finalist ? <span className="res-final-tag">FINALIST</span> : null}</span>
                      <span className="res-row-sub">{p.personality.title} · {ch.theme}</span>
                    </span>
                    <span className="res-row-money num">{fmtMoney(p.secured)}{p.bonus > 0 ? <small className="res-row-bonus">+{fmtMoney(p.bonus)} objective bonus</small> : null}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="panel res-timeline">
            <h2 className="res-h2 res-h2-tight"><span>MATCH TIMELINE</span></h2>
            <ol className="tl-list">
              {results.timeline.map((t, i) => (
                <li key={i} className="tl-item">
                  <span className="tl-dot" />
                  <div>
                    <div className="tl-round">{t.round}</div>
                    <div className="tl-title">{t.title}</div>
                    <div className="tl-text">{t.text}</div>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        </div>

        {/* ---------- SHARE ---------- */}
        <section className="panel res-share">
          <div className="res-share-head">
            <div>
              <h2 className="res-h2 res-h2-tight"><span>SHARE YOUR RESULT</span></h2>
              <p className="res-share-sub">Create a result card and challenge your friends. Nothing is posted automatically — you decide where it goes.</p>
            </div>
          </div>
          <div className="res-share-body">
            <div className="share-preview">
              <div className="share-canvas-wrap">
                <canvas ref={canvasRef} className="share-canvas" aria-label="Shareable result card preview" />
                {rendering ? <div className="share-rendering"><Spinner size={22} /> Rendering card…</div> : null}
              </div>
            </div>
            <div className="share-controls">
              <div className="field-label">CARD FORMAT</div>
              <div className="seg seg-wide" role="group" aria-label="Card format">
                {(Object.keys(CARD_FORMATS) as CardFormat[]).map((f) => (
                  <button key={f} className={cx('seg-btn', format === f && 'seg-on')} onClick={() => { audio.play('click'); setFormat(f); }} data-testid={`format-${f}`}>
                    <strong>{CARD_FORMATS[f].label}</strong><small>{CARD_FORMATS[f].hint}</small>
                  </button>
                ))}
              </div>
              <div className="share-actions">
                <button className="btn btn-gold" onClick={() => void download()} disabled={!!busy || rendering} data-testid="download-card">
                  {busy === 'download' ? <Spinner size={18} /> : <Icon name="download" size={18} />} DOWNLOAD IMAGE
                </button>
                <button className="btn btn-dark" onClick={() => void nativeShare()} disabled={!!busy || rendering} data-testid="share-card">
                  {busy === 'share' ? <Spinner size={18} /> : <Icon name="share" size={18} />} SHARE
                </button>
                <button className="btn btn-dark" onClick={() => void copyChallenge()}><Icon name="copy" size={18} /> COPY CHALLENGE LINK</button>
                <button className="btn btn-dark" onClick={() => void inviteFriends()}><Icon name="users" size={18} /> INVITE FRIENDS</button>
              </div>
              <p className="share-note">The card includes your character, personality, earnings, key stats, a QR code and the play link. Formats: 1080×1920 story, 1080×1080 square, 1200×630 landscape.</p>
            </div>
          </div>
        </section>

        {/* ---------- CTA ---------- */}
        <section className="res-cta">
          <button className="btn btn-gold btn-xl" onClick={() => void playAgain()} disabled={!!busy} data-testid="play-again">
            {busy === 'again' ? <Spinner /> : <Icon name="play" size={22} />} PLAY AGAIN
          </button>
          {results.mode !== 'practice' ? (
            <button className="btn btn-dark btn-xl" onClick={() => void rematch()} disabled={!!busy} data-testid="rematch">
              {busy === 'rematch' ? <Spinner /> : <Icon name="users" size={20} />} REMATCH · SAME PLAYERS
            </button>
          ) : null}
          <button className="btn btn-ghost btn-xl" onClick={() => void goHome()} disabled={!!busy}>
            <Icon name="logout" size={19} /> RETURN TO HOME
          </button>
        </section>
        <div className="res-foot">All money is fictional in-game currency. No real-money gambling, no withdrawals, no purchases.</div>
      </main>

      {/* Hidden vector source used to paint the character on the share card canvas */}
      <div id="share-char" className="share-char-src" aria-hidden="true">
        <Character id={cardPlayer.character} mood={winnerIsMe || cardPlayer.id === results.winnerId ? 'happy' : 'idle'} />
      </div>
    </div>
  );
}
