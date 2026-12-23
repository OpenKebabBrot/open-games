import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import QRCode from 'qrcode';
import type { Action, View } from '../server/game.ts';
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

  function send(event: string, data: object = {}) {
    // Nichts puffern: socket.io würde es vor dem Wiedereintritt in den Raum senden.
    if (!socket.connected) return setError('Keine Verbindung, versuch es gleich nochmal.');
    setError('');
    socket.emit(event, data, (reply: Reply) => {
      if (reply.error === 'gone') {
        localStorage.removeItem('og-session');
        setView(null);
      } else if (reply.error) setError(reply.error);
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
    if (socket.connected) connect();
    return () => {
      socket.off('connect').off('disconnect').off('view');
    };
  }, []);

  function leave() {
    if (!socket.connected) return setError('Keine Verbindung, versuch es gleich nochmal.');
    if (!confirm('Raum wirklich verlassen?')) return;
    send('leave');
    localStorage.removeItem('og-session');
    history.replaceState(null, '', location.pathname);
    setView(null);
  }

  return (
    <main>
      <h1>open-games</h1>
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
    <>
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
    </>
  );
}

type GameProps = { view: View; code: string; act: (a: Action) => void; leave: () => void };

function Game({ view, code, act, leave }: GameProps) {
  const { round, phase, players, me } = view;
  const host = view.host === me;
  return (
    <>
      {phase === 'lobby' && <Lobby view={view} code={code} act={act} />}
      {round && (phase === 'talk' || phase === 'vote') && (
        <>
          {round.note && <p className="note">{round.note}</p>}
          {round.playing ? <Card key={round.id} round={round} /> : <p>Du spielst ab der nächsten Runde mit.</p>}
        </>
      )}
      {phase === 'talk' && round && (
        <>
          <p>
            <b>{round.starter}</b> fängt an. Jeder sagt reihum ein Wort dazu.
          </p>
          {host ? <button onClick={() => act({ type: 'openVote' })}>Abstimmung starten</button> : <p>Der Host startet die Abstimmung.</p>}
        </>
      )}
      {phase === 'vote' && round && (
        <>
          <h2>Wer ist der Imposter?</h2>
          {!round.alive && <p>Du schaust zu.</p>}
          {players
            .filter((p) => !p.out && p.id !== me)
            .map((p) => (
              <button key={p.id} className={round.myVote === p.id ? '' : 'secondary'} disabled={!round.alive} aria-pressed={round.myVote === p.id} onClick={() => act({ type: 'vote', target: p.id })}>
                {p.name}
              </button>
            ))}
          {host && <button className="link" onClick={() => act({ type: 'closeVote' })}>Abstimmung jetzt beenden</button>}
        </>
      )}
      {phase === 'lastchance' && round && (
        <>
          <p className="note">{round.note}</p>
          <h2>Letzte Chance für {round.imposters?.join(' & ')}</h2>
          <p>Der Imposter darf einmal laut das Wort raten.</p>
          {host ? <button onClick={() => act({ type: 'reveal' })}>Wort auflösen</button> : <p>Der Host löst auf.</p>}
        </>
      )}
      {phase === 'end' && round && (
        <>
          <h2>{round.winner === 'crew' ? 'Die Gruppe gewinnt!' : 'Der Imposter gewinnt!'}</h2>
          <p>
            Das Wort war <b>{round.word}</b> ({round.category}).
          </p>
          <p>
            Imposter: <b>{round.imposters?.join(' & ')}</b>
          </p>
          {host ? <button onClick={() => act({ type: 'lobby' })}>Nächste Runde</button> : <p>Der Host startet die nächste Runde.</p>}
        </>
      )}
      <ul>
        {players.map((p) => (
          <li key={p.id} className={p.out || !p.online ? 'dim' : ''}>
            {p.name}
            {p.id === view.host && ' · Host'}
            {p.out && ' · raus'}
            {!p.online && ' · offline'}
            {phase === 'vote' && p.voted && ' ✓'}
          </li>
        ))}
      </ul>
      <button className="link" onClick={leave}>Raum verlassen</button>
    </>
  );
}

function Card({ round }: { round: NonNullable<View['round']> }) {
  const [open, setOpen] = useState(false);
  return (
    <button className="card" onClick={() => setOpen(!open)}>
      {!open ? (
        'Antippen, um deine Karte zu sehen'
      ) : (
        <>
          <strong>{round.imposter ? 'Du bist der Imposter' : round.word}</strong>
          {round.category && <span>Kategorie: {round.category}</span>}
          <small>Antippen zum Verdecken</small>
        </>
      )}
    </button>
  );
}

function Lobby({ view, code, act }: { view: View; code: string; act: (a: Action) => void }) {
  const [category, setCategory] = useState('');
  const [imposters, setImposters] = useState(1);
  const [hint, setHint] = useState(false);
  const [qr, setQr] = useState('');
  const link = `${location.origin}${location.pathname}?room=${code}`;
  const count = view.players.filter((p) => p.online).length;

  useEffect(() => {
    QRCode.toDataURL(link, { margin: 1, width: 220 }).then(setQr);
  }, [link]);

  return (
    <>
      <p>Raumcode</p>
      <p className="code">{code}</p>
      {qr && <img src={qr} width={220} height={220} alt={`QR-Code zum Beitreten: ${link}`} />}
      {view.host !== view.me ? (
        <p>Warte, bis der Host startet.</p>
      ) : (
        <>
          <h2>Imposter</h2>
          <label>
            Kategorie
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Zufällig</option>
              {view.categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          {count >= 6 && (
            <label>
              Anzahl Imposter
              <select value={imposters} onChange={(e) => setImposters(Number(e.target.value))}>
                <option value={1}>1</option>
                <option value={2}>2</option>
              </select>
            </label>
          )}
          <label className="row">
            <input type="checkbox" checked={hint} onChange={(e) => setHint(e.target.checked)} />
            Imposter sieht die Kategorie
          </label>
          <button disabled={count < 3} onClick={() => act({ type: 'start', category, imposters, hint })}>
            {count < 3 ? `Noch ${3 - count} Spieler nötig` : 'Runde starten'}
          </button>
        </>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
