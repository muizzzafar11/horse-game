import React from 'react';
import { useApp } from './store';
import { api } from './net';
import { cx } from './util';
import { Emblem, VaultBackdrop, Wordmark } from './art/Brand';
import { ToastStack, Spinner } from './components/ui';
import Modals from './components/Modals';
import Home from './screens/Home';
import Lobby from './screens/Lobby';
import GameRoom from './screens/GameRoom';
import Results from './screens/Results';

function Splash({ reconnecting }: { reconnecting: boolean }) {
  return (
    <div className="splash">
      <div className="splash-emblem"><Emblem size={92} /></div>
      <div className="splash-word"><Wordmark size="lg" /></div>
      <div className="splash-status">
        <Spinner size={18} />
        <span>{reconnecting ? 'Connection lost — reconnecting to the vault…' : 'Opening the vault…'}</span>
      </div>
    </div>
  );
}

export default function App() {
  const authed = useApp((s) => s.authed);
  const connected = useApp((s) => s.connected);
  const state = useApp((s) => s.state);
  const lobby = useApp((s) => s.lobby);
  const reduced = useApp((s) => s.settings.reducedMotion);

  React.useEffect(() => {
    document.documentElement.classList.toggle('reduced-motion', reduced);
  }, [reduced]);

  // best-effort session duration analytics (no message content, no personal data)
  React.useEffect(() => {
    const start = Date.now();
    const onHide = () => { api.analytics('session_end', { durationMs: Date.now() - start }); };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, []);

  let screen: 'splash' | 'home' | 'lobby' | 'game' | 'results';
  if (!authed) screen = 'splash';
  else if (state?.results) screen = 'results';
  else if (state) screen = 'game';
  else if (lobby) screen = 'lobby';
  else screen = 'home';

  return (
    <div className={cx('app', reduced && 'reduced-motion', `screen-${screen}`)}>
      <VaultBackdrop />
      <div className="app-content">
        {screen === 'splash' ? <Splash reconnecting={!connected} /> : null}
        {screen === 'home' ? <Home /> : null}
        {screen === 'lobby' ? <Lobby /> : null}
        {screen === 'game' ? <GameRoom /> : null}
        {screen === 'results' ? <Results /> : null}
      </div>
      <ToastStack />
      <Modals />
      {authed && !connected ? (
        <div className="net-banner" role="status"><Spinner size={14} /> Connection lost — reconnecting…</div>
      ) : null}
    </div>
  );
}
