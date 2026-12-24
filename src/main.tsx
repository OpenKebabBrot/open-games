import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import type { Action, View } from '../server/game.ts';
import { Game } from './screens.tsx';
import './style.css';

const socket = io();
const urlCode = () => new URLSearchParams(location.search).get('room')?.toUpperCase() ?? '';
type Reply = { error?: string; code?: string; token?: string };

const stored = (): { code: string; token: string } | null => {
  try {
    return JSON.parse(localStorage.getItem('og-session') ?? 'null');
  } catch {
    return null;
  }
};

function App() {
  const [view, setView] = useState<View | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [online, setOnline] = useState(false);

  function gone() {
    localStorage.removeItem('og-session');
    history.replaceState(null, '', location.pathname);
    setView(null);
    setError('Du bist nicht mehr in diesem Raum: Er wurde beendet oder du wurdest entfernt.');
  }

  function send(event: string, data: object = {}) {
    // Nichts puffern: socket.io würde es vor dem Wiedereintritt in den Raum senden.
    if (!socket.connected) return setError('Keine Verbindung, versuch es gleich nochmal.');
    setError('');
    socket.emit(event, data, (reply: Reply) => {
      if (reply.error === 'gone') gone();
      else if (reply.error) setError(reply.error);
      else if (reply.token) {
        localStorage.setItem('og-session', JSON.stringify({ code: reply.code, token: reply.token }));
        setCode(reply.code!);
        history.replaceState(null, '', `?room=${reply.code}`);
      }
    });
  }

  useEffect(() => {
    // Nach Standby oder Neuladen wieder in denselben Raum.
    const connect = () => {
      setOnline(true);
      const s = stored();
      if (s && (!urlCode() || urlCode() === s.code)) send('resume', s);
    };
    socket.on('connect', connect);
    socket.on('disconnect', () => setOnline(false));
    socket.on('view', setView);
    socket.on('gone', gone);
    if (socket.connected) connect();
    return () => {
      socket.off('connect').off('disconnect').off('view').off('gone');
    };
  }, []);

  function leave() {
    if (!socket.connected) return setError('Keine Verbindung, versuch es gleich nochmal.');
    if (!confirm('Raum wirklich verlassen?')) return;
    setError('');
    // Erst nach der Antwort: vorher kann noch ein Stand des Raums unterwegs sein.
    socket.emit('leave', {}, (reply: Reply) => {
      if (reply.error) return setError(reply.error);
      localStorage.removeItem('og-session');
      history.replaceState(null, '', location.pathname);
      setView(null);
    });
  }

  return (
    <main>
      <header className="app-header">
        <h1>open-games</h1>
      </header>
      {!online && <p className="note">Verbinde …</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {view ? <Game view={view} code={code} act={(a) => send('act', a)} leave={leave} /> : <Start send={send} />}
    </main>
  );
}

function Start({ send }: { send: (event: string, data: object) => void }) {
  const [name, setName] = useState(localStorage.getItem('og-name') ?? '');
  const [code, setCode] = useState(urlCode);
  const go = (event: string, data: object) => {
    localStorage.setItem('og-name', name);
    send(event, data);
  };
  return (
    <section className="start-panel" aria-label="Spiel beitreten oder erstellen">
      <label>
        Dein Name
        <input value={name} maxLength={16} onChange={(e) => setName(e.target.value)} />
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          go('join', { code, name });
        }}
      >
        <label>
          Raumcode
          <input value={code} maxLength={4} autoCapitalize="characters" autoComplete="off" onChange={(e) => setCode(e.target.value.toUpperCase())} />
        </label>
        <button disabled={!name.trim() || code.length !== 4}>Beitreten</button>
      </form>
              <button className="secondary" disabled={!name.trim()} onClick={() => go('create', { name })}>
          Neuen Raum erstellen
        </button>
    </section>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
