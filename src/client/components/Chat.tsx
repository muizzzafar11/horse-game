import React from 'react';
import { QUICK_MESSAGES } from '../../engine/types';
import type { ChatMessage } from '../../shared/protocol';
import { useApp } from '../store';
import { api } from '../net';
import { audio } from '../audio';
import { cx } from '../util';
import { Character } from '../art/Characters';
import { Icon } from '../art/Brand';
import { CpuTag, Modal } from './ui';

type ChatChannel = 'public' | 'pair' | 'spectator';

export default function Chat({ mode, onClose }: { mode: 'lobby' | 'game'; onClose?: () => void }) {
  const chats = useApp((s) => s.chats);
  const lobby = useApp((s) => s.lobby);
  const state = useApp((s) => s.state);
  const myId = useApp((s) => s.state?.you?.id ?? s.lobby?.you?.id ?? s.profile?.id ?? null);
  const typings = useApp((s) => s.typings);
  const pruneTypings = useApp((s) => s.pruneTypings);
  const mutedIds = useApp((s) => s.mutedIds);
  const toggleMute = useApp((s) => s.toggleMute);

  const kind = state?.round.kind;
  const step = state?.round.step;
  const active = !!state?.you?.active;
  const isFinalPhase = kind === 'finalBetrayal' && (step === 'discussion' || step === 'decision');
  const pairPhase = (kind === 'betrayal' && step === 'action') || isFinalPhase;
  const pairAvail = !!state && active && pairPhase && !!state.you?.partnerId;
  const partner = state?.players.find((p) => p.id === state?.you?.partnerId) || null;

  const channelList = React.useMemo<{ id: ChatChannel; label: string }[]>(() => {
    if (mode === 'lobby' || !state) return [{ id: 'public', label: 'Lobby' }];
    if (!active) return [{ id: 'spectator', label: 'Spectators' }];
    if (isFinalPhase) return [{ id: 'pair', label: 'Finalists' }];
    const list: { id: ChatChannel; label: string }[] = [{ id: 'public', label: 'Table' }];
    if (pairAvail) list.push({ id: 'pair', label: partner ? `Partner: ${partner.name}` : 'Partner' });
    return list;
  }, [mode, state, active, isFinalPhase, pairAvail, partner]);

  const [tab, setTab] = React.useState<ChatChannel>('public');
  const [text, setText] = React.useState('');
  const [seen, setSeen] = React.useState<Record<string, number>>({});
  const [actionFor, setActionFor] = React.useState<string | null>(null);
  const [reportFor, setReportFor] = React.useState<{ name: string } | null>(null);
  const [reportReason, setReportReason] = React.useState('Harassment');
  const [reportDetail, setReportDetail] = React.useState('');
  const [reportSent, setReportSent] = React.useState(false);
  const listRef = React.useRef<HTMLDivElement>(null);
  const lastTypingRef = React.useRef(0);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const allowed = channelList.map((c) => c.id);
  React.useEffect(() => {
    if (!allowed.includes(tab)) setTab(allowed[0] || 'public');
  }, [allowed.join(','), tab]);

  // auto-follow phase: jump into partner chat when a private negotiation opens
  React.useEffect(() => {
    if (mode !== 'game' || !state) return;
    if (!active) { setTab('spectator'); return; }
    if (pairAvail) { setTab('pair'); return; }
    if (tab === 'pair' || tab === 'spectator') setTab('public');
  }, [mode, state?.round.kind, state?.round.step, active, pairAvail]);

  React.useEffect(() => {
    const t = window.setInterval(() => pruneTypings(), 900);
    return () => window.clearInterval(t);
  }, [pruneTypings]);

  const visible = React.useMemo(
    () => chats.filter((m) => m.channel === tab || m.channel === 'system'),
    [chats, tab],
  );

  React.useEffect(() => {
    setSeen((prev) => ({ ...prev, [tab]: visible.length }));
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visible.length, tab]);

  const badgeFor = (ch: ChatChannel) => {
    if (ch === tab) return 0;
    const total = chats.filter((m) => m.channel === ch).length;
    return Math.max(0, total - (seen[ch] ?? 0));
  };

  const send = async (raw?: string) => {
    const value = (raw ?? text).trim();
    if (!value) return;
    if (raw === undefined) setText('');
    audio.unlock();
    const res = await api.chat(tab, value);
    if (!res.ok && raw === undefined) setText(value);
  };

  const onInput = (v: string) => {
    setText(v.slice(0, 140));
    const now = Date.now();
    if (now - lastTypingRef.current > 1600 && v.trim().length > 0) {
      lastTypingRef.current = now;
      void api.typing(tab);
    }
  };

  const typing = typings.filter((t) => t.channel === tab && t.playerId !== myId && t.until > Date.now());
  const me = state?.you?.id ?? lobby?.you?.id ?? null;
  const mutedCount = mutedIds.filter((id) => chats.some((m) => m.playerId === id)).length;

  const submitReport = async () => {
    if (!reportFor) return;
    const reason = [reportReason, reportDetail.trim()].filter(Boolean).join(' — ').slice(0, 280);
    await api.report(reportFor.name, reason);
    setReportSent(true);
    window.setTimeout(() => { setReportFor(null); setReportSent(false); setReportDetail(''); }, 1200);
  };

  return (
    <div className={cx('chat', `chat-${mode}`)}>
      <div className="chat-head">
        <div className="chat-tabs" role="tablist" aria-label="Chat channels">
          {channelList.map((c) => (
            <button
              key={c.id} role="tab" aria-selected={tab === c.id}
              className={cx('chat-tab', tab === c.id && 'chat-tab-on')}
              onClick={() => { setTab(c.id); setActionFor(null); }}
            >
              {c.id === 'spectator' ? <Icon name="eye" size={14} /> : c.id === 'pair' ? <Icon name="lock" size={14} /> : <Icon name="users" size={14} />}
              <span>{c.label}</span>
              {badgeFor(c.id) > 0 ? <b className="chat-badge">{badgeFor(c.id)}</b> : null}
            </button>
          ))}
        </div>
        {onClose ? <button className="icon-btn chat-close" onClick={onClose} aria-label="Close chat"><Icon name="close" size={20} /></button> : null}
      </div>

      {tab === 'pair' && partner ? (
        <div className="chat-note">
          <Icon name="lock" size={13} /> <span>Private channel with <strong>{partner.name}</strong>{partner.isBot ? ' (CPU)' : ''}. Only you two can read it.</span>
        </div>
      ) : null}
      {tab === 'spectator' ? (
        <div className="chat-note">
          <Icon name="eye" size={13} /> <span>Spectator chat. Active players cannot read this.</span>
        </div>
      ) : null}
      {mutedCount > 0 ? (
        <div className="chat-note chat-note-mute">
          {mutedCount} muted {mutedCount === 1 ? 'player' : 'players'} hidden
          <button className="link-btn" onClick={() => mutedIds.slice().forEach((id) => toggleMute(id))}>Unmute all</button>
        </div>
      ) : null}

      <div className="chat-list" ref={listRef} aria-live="polite">
        {visible.filter((m) => !(m.playerId && mutedIds.includes(m.playerId))).length === 0 ? (
          <div className="chat-empty">
            {tab === 'pair' ? 'No private messages yet. Say something only your partner can see.'
              : tab === 'spectator' ? 'No spectator messages yet.'
              : 'No messages yet. Break the silence.'}
          </div>
        ) : null}
        {visible.map((m: ChatMessage) => {
          if (m.playerId && mutedIds.includes(m.playerId)) return null;
          const mine = m.playerId !== null && m.playerId === me;
          const open = actionFor === m.id;
          return (
            <div key={m.id} className={cx('msg', mine && 'msg-mine', m.channel === 'system' && 'msg-system')}>
              {m.channel !== 'system' ? (
                <div className="msg-av"><Character id={m.character} /></div>
              ) : null}
              <div className="msg-main">
                {m.channel !== 'system' ? (
                  <div className="msg-meta">
                    <button className="msg-name" onClick={() => setActionFor(open ? null : m.id)} aria-expanded={open}>
                      {m.name}{m.isBot ? <CpuTag /> : null}
                    </button>
                    {mine ? <span className="msg-you">you</span> : null}
                  </div>
                ) : null}
                <div className="msg-text">{m.text}</div>
                {open && !mine && m.playerId ? (
                  <div className="msg-actions">
                    <button className="mini-btn" onClick={() => { toggleMute(m.playerId!); setActionFor(null); }}>
                      <Icon name="mute" size={13} /> Mute
                    </button>
                    <button className="mini-btn mini-danger" onClick={() => { setReportFor({ name: m.name }); setActionFor(null); }}>
                      <Icon name="flag" size={13} /> Report
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        {typing.length > 0 ? (
          <div className="chat-typing">
            <span className="typing-dots"><i /><i /><i /></span>
            {typing.map((t) => t.name).join(', ')} {typing.length === 1 ? 'is' : 'are'} typing…
          </div>
        ) : null}
      </div>

      <div className="chat-quick" aria-label="Quick messages">
        {QUICK_MESSAGES.map((q) => (
          <button key={q} className="quick-chip" onClick={() => void send(q)} type="button">{q}</button>
        ))}
      </div>

      <form className="chat-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input
          ref={inputRef}
          className="chat-input" value={text}
          onChange={(e) => onInput(e.target.value)}
          placeholder={tab === 'pair' ? 'Message your partner…' : tab === 'spectator' ? 'Talk with spectators…' : 'Negotiate, bluff, persuade…'}
          maxLength={140} aria-label="Chat message" autoComplete="off" enterKeyHint="send" data-testid="chat-input"
        />
        <button className="chat-send" type="submit" aria-label="Send message" disabled={!text.trim()} data-testid="chat-send">
          <Icon name="send" size={18} />
        </button>
      </form>

      {reportFor ? (
        <Modal title={`Report ${reportFor.name}`} onClose={() => { setReportFor(null); setReportSent(false); }}>
          {reportSent ? (
            <div className="report-done"><Icon name="check" size={28} /><p>Report sent. The moderators will review it.</p></div>
          ) : (
            <div className="report-form">
              <label className="field">
                <span className="field-label">Reason</span>
                <select className="input" value={reportReason} onChange={(e) => setReportReason(e.target.value)}>
                  <option>Harassment</option>
                  <option>Spam</option>
                  <option>Offensive name</option>
                  <option>Cheating or teaming</option>
                  <option>Other</option>
                </select>
              </label>
              <label className="field">
                <span className="field-label">Details (optional)</span>
                <textarea className="input textarea" maxLength={200} value={reportDetail} onChange={(e) => setReportDetail(e.target.value)} placeholder="What happened?" />
              </label>
              <button className="btn btn-gold btn-block" onClick={() => void submitReport()}><Icon name="flag" size={16} /> SEND REPORT</button>
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
