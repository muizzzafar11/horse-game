import React from 'react';
import { useApp } from '../store';
import { api } from '../net';
import { audio } from '../audio';
import { copyText, cx } from '../util';
import { CHARACTERS } from '../../engine/characters';
import { Character } from '../art/Characters';
import { Emblem, Icon } from '../art/Brand';
import { Spinner, Toggle } from '../components/ui';
import Chat from '../components/Chat';

export default function Lobby() {
  const lobby = useApp((s) => s.lobby);
  const profile = useApp((s) => s.profile);
  const offset = useApp((s) => s.clockOffset);
  const addToast = useApp((s) => s.addToast);
  const openModal = useApp((s) => s.openModal);
  const [leaveBusy, setLeaveBusy] = React.useState(false);
  const [startBusy, setStartBusy] = React.useState(false);
  const [tick, setTick] = React.useState(0);

  React.useEffect(() => {
    const t = window.setInterval(() => setTick((x) => x + 1), 250);
    return () => window.clearInterval(t);
  }, []);

  React.useEffect(() => {
    audio.unlock();
    audio.play('join');
  }, []);

  if (!lobby) return null;
  const isHost = !!lobby.you?.isHost;
  const isQuick = lobby.type === 'quick';
  const isPrivate = lobby.type === 'private';
  const members = lobby.members;
  const botsOn = lobby.settings.bots;
  const needHumans = !botsOn && members.filter((m) => m.connected).length < 10;
  const connectedHumans = members.filter((m) => m.connected).length;
  const seated = [...members].sort((a, b) => (a.isHost ? -1 : 0) - (b.isHost ? -1 : 0));
  const host = members.find((m) => m.isHost);
  const elapsed = lobby.searchStartedAt ? Date.now() + offset - lobby.searchStartedAt : 0;
  const waitLeft = Math.max(0, lobby.fillWaitMs - elapsed);
  const waitPct = lobby.fillWaitMs > 0 ? Math.max(0, Math.min(1, waitLeft / lobby.fillWaitMs)) : 0;
  void tick;

  const copyCode = async () => {
    if (!lobby.code) return;
    await copyText(lobby.code);
    addToast('Room code copied. Share it with your friends.', 'gold');
    api.analytics('invite_copy', { kind: 'code' });
  };

  const copyInvite = async () => {
    const url = lobby.inviteUrl || `${window.location.origin}/r/${lobby.code}`;
    await copyText(url);
    addToast('Invite link copied.', 'gold');
    api.analytics('invite_copy', { kind: 'link' });
  };

  const nativeShare = async () => {
    const url = lobby.inviteUrl || `${window.location.origin}/r/${lobby.code}`;
    api.analytics('share_click', { kind: 'invite' });
    if (navigator.share) {
      try { await navigator.share({ title: 'TRUST NOBODY', text: 'Join my private room. 10 players. $1,000,000. One final decision.', url }); return; } catch { /* cancelled */ }
    }
    await copyInvite();
  };

  const start = async () => {
    if (startBusy || !isHost) return;
    audio.unlock(); audio.play('confirm');
    setStartBusy(true);
    await api.start();
    setStartBusy(false);
  };

  const leave = async () => {
    if (leaveBusy) return;
    setLeaveBusy(true);
    audio.play('click');
    await (isQuick ? api.cancelQuick() : api.leaveRoom());
    setLeaveBusy(false);
  };

  const kick = async (id: string) => {
    audio.play('click');
    await api.kick(id);
  };

  const toggleBots = async (v: boolean) => {
    audio.play('click');
    await api.setSettings({ bots: v });
  };

  const setDuration = async (d: 'normal' | 'fast') => {
    audio.play('click');
    await api.setSettings({ durations: d });
  };

  return (
    <div className="screen lobby">
      <header className="topbar">
        <div className="topbar-brand"><Emblem size={34} /><span className="topbar-name">TRUST NOBODY</span></div>
        <div className="topbar-actions">
          <button className="icon-btn" onClick={() => openModal('how')} aria-label="How to play"><Icon name="book" size={20} /></button>
          <button className="icon-btn" onClick={() => openModal('settings')} aria-label="Settings"><Icon name="gear" size={20} /></button>
          <button className="btn btn-ghost btn-sm" onClick={() => void leave()} disabled={leaveBusy}>
            <Icon name="logout" size={16} /> {isQuick ? 'CANCEL' : 'LEAVE'}
          </button>
        </div>
      </header>

      <div className="lobby-body">
        <main className="lobby-main">
          {isQuick ? (
            <section className="lobby-hero">
              <div className="lobby-kicker"><span className="live-dot live-on" /> QUICK PLAY · MATCHMAKING</div>
              <h1 className="lobby-title">Finding players…</h1>
              <p className="lobby-sub">The room starts automatically. Empty seats are filled by CPU players when the timer ends.</p>
              <div className="quick-timer" role="timer" aria-label="Time until bots fill empty seats">
                <div className="qt-bar"><div className="qt-fill" style={{ width: `${(1 - waitPct) * 100}%` }} /></div>
                <div className="qt-meta">
                  <span>{connectedHumans} / 10 humans in the room</span>
                  <span className="num">{waitLeft > 0 ? `Bots fill seats in ${Math.ceil(waitLeft / 1000)}s` : 'Starting…'}</span>
                </div>
              </div>
            </section>
          ) : (
            <section className="lobby-hero">
              <div className="lobby-kicker"><Icon name="lock" size={14} /> PRIVATE ROOM</div>
              <h1 className="lobby-title">Invite your victims</h1>
              <p className="lobby-sub">Share the code or link. Friends join instantly — no account needed. Host sets the rules.</p>
              <div className="invite-box">
                <button className="invite-code" onClick={() => void copyCode()} title="Copy room code" aria-label={`Room code ${lobby.code}. Click to copy.`}>
                  <span className="invite-code-label">ROOM CODE</span>
                  <span className="invite-code-value" data-testid="room-code">{(lobby.code || '------').split('').join(' ')}</span>
                  <span className="invite-copy-hint"><Icon name="copy" size={14} /> Tap to copy</span>
                </button>
                <div className="invite-actions">
                  <button className="btn btn-gold btn-sm" onClick={() => void copyInvite()}><Icon name="copy" size={16} /> COPY INVITE LINK</button>
                  <button className="btn btn-dark btn-sm" onClick={() => void nativeShare()}><Icon name="share" size={16} /> SHARE</button>
                </div>
                <div className="invite-url" title={lobby.inviteUrl || ''}>{lobby.inviteUrl || ''}</div>
              </div>
            </section>
          )}

          <section className="seats-panel panel">
            <div className="seats-head">
              <h2 className="panel-title">THE TABLE <span className="panel-count">{members.length} / 10 humans</span></h2>
              {isPrivate ? <span className="seats-hint">{botsOn ? 'CPU players fill empty seats at start' : 'Bots disabled — needs 10 humans'}</span> : null}
            </div>
            <div className="lobby-seats">
              {Array.from({ length: 10 }).map((_, i) => {
                const m = seated[i];
                if (!m) {
                  return (
                    <div key={`empty-${i}`} className="lobby-seat lobby-seat-empty">
                      <div className="ls-avatar ls-empty-avatar"><Icon name="plus" size={20} /></div>
                      <div className="ls-info"><span className="ls-name">Open seat</span><span className="ls-sub">{isQuick ? 'Bots can fill this' : 'Waiting for a player'}</span></div>
                    </div>
                  );
                }
                const ch = CHARACTERS[m.character % 16];
                return (
                  <div key={m.id} className={cx('lobby-seat', m.isYou && 'lobby-seat-you', m.isHost && 'lobby-seat-host', !m.connected && 'lobby-seat-off')} data-testid={`lobby-seat-${i}`}>
                    <div className="ls-avatar"><Character id={m.character} /></div>
                    <div className="ls-info">
                      <span className="ls-name">
                        {m.name}
                        {m.isHost ? <span className="host-tag"><Icon name="crown" size={12} /> HOST</span> : null}
                        {m.isYou ? <span className="you-tag">YOU</span> : null}
                      </span>
                      <span className="ls-sub">{!m.connected ? 'Reconnecting…' : ch.theme}{profile ? '' : ''}</span>
                    </div>
                    {isHost && !m.isYou && isPrivate ? (
                      <button className="ls-kick" onClick={() => void kick(m.id)} aria-label={`Remove ${m.name} from the room`} title="Remove from room">
                        <Icon name="close" size={15} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="lobby-controls panel">
            {isPrivate ? (
              <>
                <div className="ctrl-row">
                  <div className="ctrl-info">
                    <span className="ctrl-label">CPU players</span>
                    <span className="ctrl-hint">Fill empty seats with bots (with distinct personalities)</span>
                  </div>
                  <Toggle checked={botsOn} onChange={(v) => void toggleBots(v)} label="CPU players" disabled={!isHost} />
                </div>
                <div className="ctrl-row">
                  <div className="ctrl-info">
                    <span className="ctrl-label">Round pace</span>
                    <span className="ctrl-hint">Normal: 6–9 minutes · Fast: shorter timers</span>
                  </div>
                  <div className="seg" role="group" aria-label="Round pace">
                    <button className={cx('seg-btn', lobby.settings.durations === 'normal' && 'seg-on')} onClick={() => void setDuration('normal')} disabled={!isHost}>NORMAL</button>
                    <button className={cx('seg-btn', lobby.settings.durations === 'fast' && 'seg-on')} onClick={() => void setDuration('fast')} disabled={!isHost}>FAST</button>
                  </div>
                </div>
                <div className="ctrl-start">
                  {isHost ? (
                    <>
                      <button className="btn btn-gold btn-xl" onClick={() => void start()} disabled={startBusy || needHumans} data-testid="start-match">
                        {startBusy ? <Spinner /> : <Icon name="play" size={22} />} {needHumans ? `NEED ${10 - connectedHumans} MORE HUMANS` : 'START THE GAME'}
                      </button>
                      <span className="ctrl-start-hint">
                        {needHumans ? 'Bots are off. Enable CPU players or invite more humans.' : `${connectedHumans} human${connectedHumans === 1 ? '' : 's'} + ${10 - connectedHumans} CPU · $1,000,000 prize pool`}
                      </span>
                    </>
                  ) : (
                    <div className="waiting-host">
                      <Spinner size={18} />
                      <div>
                        <strong>Waiting for {host?.name || 'the host'} to start</strong>
                        <span>{connectedHumans} / 10 seats taken · CPU players {botsOn ? 'on' : 'off'}</span>
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="ctrl-start">
                <div className="waiting-host waiting-quick">
                  <Spinner size={18} />
                  <div>
                    <strong>Preparing the vault…</strong>
                    <span>The match starts by itself when the timer ends or all 10 seats are full.</span>
                  </div>
                  <button className="btn btn-ghost btn-sm" onClick={() => void leave()} disabled={leaveBusy}>CANCEL SEARCH</button>
                </div>
              </div>
            )}
          </section>
        </main>

        <aside className="lobby-aside" aria-label="Room chat">
          <div className="lobby-chat-wrap"><Chat mode="lobby" /></div>
        </aside>
      </div>
    </div>
  );
}
