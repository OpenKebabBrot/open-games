// Alle Bildschirme im Raum. Ohne Seiteneffekte beim Import, damit der Render-Test sie laden kann.
import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Action, GameId, View } from '../server/game.ts';

type Round = NonNullable<View['round']>;
type Act = (a: Action) => void;
type GameProps = { view: View; code: string; act: Act; leave: () => void };

const VOTE_TITLE: Record<GameId, string> = {
  imposter: 'Wer ist der Imposter?',
  circa: 'Wer ist der Imposter?',
  liar: 'Wer ist der Lügner?',
  dumbest: 'Wer ist der Dümmste?',
};

const RULES: Record<GameId, { goal: string; steps: string[]; win: string }> = {
  imposter: {
    goal: 'Alle kennen dasselbe geheime Wort, nur der Imposter nicht.',
    steps: [
      'Tippe auf deine Karte und schau sie dir heimlich an. Der Imposter sieht dort höchstens ein Hilfswort.',
      'Reihum sagt jeder ein Wort, das zum geheimen Wort passt. Nicht zu eindeutig, sonst errät es der Imposter.',
      'Redet darüber, wer sich verdächtig macht, und stimmt ab. Wer die meisten Stimmen hat, ist raus. Bei Gleichstand fliegt niemand.',
      'War es kein Imposter, spielt der Rest weiter.',
    ],
    win: 'Sind alle Imposter erwischt, dürfen sie noch einmal das Wort raten: Richtig heißt, der Imposter gewinnt, falsch heißt, die Gruppe gewinnt. Der Imposter gewinnt auch, wenn nur noch gleich viele Unschuldige übrig sind.',
  },
  circa: {
    goal: 'Alle beantworten eine Frage mit einer Zahl. Einer hat heimlich eine andere Frage und weiß es selbst nicht.',
    steps: [
      'Gib deine Zahl ein. Sag deine Frage nicht laut.',
      'Wenn alle fertig sind, seht ihr die Antworten und die Frage der Gruppe. Passt sie nicht zu deiner, bist du der Imposter: Lass dir nichts anmerken.',
      'Erklärt reihum eure Zahlen und stimmt ab, wer die andere Frage hatte.',
    ],
    win: 'Erwischt ihr den Imposter, gewinnt die Gruppe. Fliegt jemand anderes, gewinnt sofort der Imposter. Bei Gleichstand redet ihr weiter.',
  },
  liar: {
    goal: 'Wie Circa Imposter, nur mit Worten statt Zahlen: Einer hat heimlich eine andere Frage und weiß es selbst nicht.',
    steps: [
      'Schreib eine kurze Antwort. Sag deine Frage nicht laut.',
      'Wenn alle fertig sind, seht ihr die Antworten und die Frage der Gruppe. Passt sie nicht zu deiner, bist du der Lügner: Rede dich heraus.',
      'Erklärt reihum eure Antworten und stimmt ab, wer lügt.',
    ],
    win: 'Erwischt ihr den Lügner, gewinnt die Gruppe. Fliegt jemand anderes, gewinnt sofort der Lügner. Bei Gleichstand redet ihr weiter.',
  },
  dumbest: {
    goal: 'Ein Quiz, bei dem nach jeder Runde einer fliegt.',
    steps: [
      'Jeder beantwortet drei Fragen am eigenen Handy. Mit Timer habt ihr 20 Sekunden pro Frage.',
      'Danach seht ihr, wer was geantwortet hat, und stimmt ab, wer sich am dümmsten angestellt hat.',
      'Wer die meisten Stimmen hat, fliegt. Bei Gleichstand fliegt, wer weniger richtig hatte, sonst entscheidet das Los.',
      'Das geht so weiter, bis nur noch zwei übrig sind.',
    ],
    win: 'Die letzten zwei bekommen dieselbe Schätzfrage. Wer näher dran ist, gewinnt.',
  },
};

function Rules({ ids, names }: { ids: GameId[]; names: View['games'] }) {
  return (
    <section className="rules">
      <h2>So geht’s</h2>
      {ids.map((id) => (
        <details key={id}>
          <summary>{names[id]}</summary>
          <p>{RULES[id].goal}</p>
          <ol>
            {RULES[id].steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>
            <b>Wer gewinnt?</b> {RULES[id].win}
          </p>
          <p>Jeder Sieger bekommt einen Punkt. Wer sich bei einer Abstimmung nicht festlegen will, bleibt neutral.</p>
        </details>
      ))}
    </section>
  );
}

// Display bleibt an; beim Wechsel in eine andere App gibt der Browser die Sperre frei, deshalb neu anfordern.
function useAwake(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let lock: WakeLockSentinel | undefined;
    let over = false;
    const request = async () => {
      if (document.visibilityState !== 'visible') return;
      // Ältere Browser können es nicht, Energiesparmodus darf ablehnen.
      const next = await navigator.wakeLock?.request('screen').catch(() => undefined);
      if (over) void next?.release();
      else lock = next;
    };
    void request();
    document.addEventListener('visibilitychange', request);
    return () => {
      over = true;
      document.removeEventListener('visibilitychange', request);
      void lock?.release();
    };
  }, [active]);
}

function Countdown({ ms }: { ms: number }) {
  const [left, setLeft] = useState(ms);
  useEffect(() => {
    const end = Date.now() + ms;
    const tick = () => setLeft(Math.max(0, end - Date.now()));
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [ms]);
  return <p role="timer">Noch <b>{Math.ceil(left / 1000)}</b> Sekunden</p>;
}

export function Game({ view, code, act, leave }: GameProps) {
  const { round, phase, players, me } = view;
  const host = view.host === me;
  const [manage, setManage] = useState(false);
  useAwake(phase !== 'lobby' && phase !== 'end');
  return (
    <>
      <section className={`screen phase-${phase}`}>
      {phase === 'lobby' && <Lobby view={view} code={code} act={act} />}
      {round && phase !== 'lobby' && <h2>{view.games[round.game]}</h2>}
      {round?.note && phase !== 'lobby' && <p className="note">{round.note}</p>}
      {round && !round.playing && phase !== 'end' && <p>Du spielst ab der nächsten Runde mit.</p>}
      {phase === 'answer' && round && (
        <>
          <Question key={`${round.id}-${round.turn}`} round={round} act={act} />
          {host && <button className="link" onClick={() => act({ type: 'closeAnswers', turn: round.turn })}>Nicht länger warten</button>}
        </>
      )}
      {(phase === 'talk' || phase === 'vote') && round && (
        <>
          {round.game === 'imposter' && round.playing && <Card key={round.id} round={round} />}
          <Answers round={round} />
        </>
      )}
      {phase === 'talk' && round && (
        <>
          <p>
            {round.game === 'dumbest' ? (
              'Wer hat sich am dümmsten angestellt?'
            ) : (
              <>
                <b>{round.starter}</b> fängt an. {round.game === 'imposter' ? 'Jeder sagt reihum ein Wort dazu.' : 'Erklärt eure Antworten.'}
              </>
            )}
          </p>
          {host ? <button onClick={() => act({ type: 'openVote' })}>Abstimmung starten</button> : <p>Der Host startet die Abstimmung.</p>}
        </>
      )}
      {phase === 'vote' && round && (
        <>
          <h2>{VOTE_TITLE[round.game]}</h2>
          {!round.alive && <p>Du schaust zu.</p>}
          {players
            .filter((p) => !p.out && p.id !== me)
            .map((p) => (
              <button key={p.id} className={round.myVote === p.id ? '' : 'secondary'} disabled={!round.alive} aria-pressed={round.myVote === p.id} onClick={() => act({ type: 'vote', target: p.id })}>
                {p.name}
              </button>
            ))}
          {round.alive && (
            <button className={round.myVote === '' ? '' : 'secondary'} aria-pressed={round.myVote === ''} onClick={() => act({ type: 'vote', target: '' })}>
              Neutral bleiben
            </button>
          )}
          {host && view.onlyOfflineMissing && <button className="link" onClick={() => act({ type: 'closeVote' })}>Ohne Offline-Spieler beenden</button>}
        </>
      )}
      {phase === 'lastchance' && round && (
        <>
          <h2>Letzte Chance für {round.imposters?.join(' & ')}</h2>
          <p>Der Imposter darf einmal laut das Wort raten.</p>
          {round.judge || host ? (
            <>
              <p>{round.word ? <>Das Wort ist <b>{round.word}</b>. </> : null}Richtig geraten?</p>
              <button onClick={() => act({ type: 'judge', correct: true })}>Richtig</button>
              <button className="secondary" onClick={() => act({ type: 'judge', correct: false })}>Falsch</button>
            </>
          ) : (
            <p>Die Gruppe entscheidet, ob es richtig war.</p>
          )}
        </>
      )}
      {host && round && round.game !== 'dumbest' && (phase === 'talk' || phase === 'vote') && (
        <button className="link" onClick={() => confirm('Runde beenden, der Imposter gewinnt?') && act({ type: 'imposterWins' })}>Imposter hat gewonnen</button>
      )}
      {phase === 'end' && round && (
        <>
          <End round={round} />
          {host ? (
            <>
              <button onClick={() => act({ type: 'start', ...view.settings })}>Nochmal spielen</button>
              <button className="secondary" onClick={() => act({ type: 'lobby' })}>Anderes Spiel</button>
            </>
          ) : (
            <p>Der Host startet die nächste Runde.</p>
          )}
        </>
      )}
      {round && round.ballots.length > 0 && (
        <div className="answer-list">
          <h3>So habt ihr gewählt</h3>
          {round.ballots.map((b) => (
            <p key={b.name}>
              <span>{b.name}</span><b>{b.target || 'neutral'}</b>
            </p>
          ))}
        </div>
      )}
      {host && phase !== 'lobby' && phase !== 'end' && (
        <button className="link" onClick={() => confirm('Runde abbrechen? Niemand bekommt Punkte.') && act({ type: 'abort', round: round!.id })}>Runde abbrechen</button>
      )}
      </section>
      {(phase === 'lobby' || phase === 'end') && <Leaderboard players={players} />}
      <Rules ids={round && phase !== 'lobby' ? [round.game] : (Object.keys(view.games) as GameId[])} names={view.games} />
      <section className="players" aria-label="Spieler im Raum">
        <h2>Spieler <span>{players.length}</span></h2>
      <ul>
        {players.map((p) => (
          <li key={p.id} className={p.out || !p.online ? 'dim' : ''}>
            {p.name}
            {p.id === view.host && ' · Host'}
            {p.out && ' · raus'}
            {!p.online && ' · offline'}
            {p.done && ' ✓'}
            {host && manage && p.id !== me && (
              <div className="manage">
                {p.online && !p.bot && (
                  <button className="secondary" aria-label={`${p.name} zum Host machen`} onClick={() => confirm(`${p.name} zum Host machen?`) && act({ type: 'makeHost', target: p.id })}>Zum Host machen</button>
                )}
                <button className="secondary" aria-label={`${p.name} entfernen`} onClick={() => confirm(`${p.name} aus dem Raum entfernen?`) && act({ type: 'kick', target: p.id })}>Entfernen</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {host && players.length > 1 && (
        <button className="link" aria-expanded={manage} onClick={() => setManage(!manage)}>{manage ? 'Fertig' : 'Spieler verwalten'}</button>
      )}
      </section>
      <button className="link" onClick={leave}>Raum verlassen</button>
    </>
  );
}

function Leaderboard({ players }: { players: View['players'] }) {
  if (!players.some((p) => p.points)) return null;
  return (
    <section className="leaderboard">
      <h2>Punkte</h2>
      <ol>
        {[...players]
          .sort((a, b) => (b.points ?? 0) - (a.points ?? 0))
          .map((p) => (
            <li key={p.id}>
              {p.name}: <b>{p.points ?? 0}</b>
            </li>
          ))}
      </ol>
    </section>
  );
}

function Question({ round, act }: { round: Round; act: Act }) {
  const [value, setValue] = useState('');
  if (!round.question) return null;
  return (
    <>
      {round.step && <p>Frage {round.step}</p>}
      {round.final && <p>Finale: Wer näher dran ist, gewinnt.</p>}
      {round.timeLeft !== undefined && <Countdown ms={round.timeLeft} />}
      <p className="question">{round.question}</p>
      {!round.alive ? (
        <p>Du schaust zu.</p>
      ) : round.options ? (
        <div className="option-list">
          {round.options.map((o) => (
            <button key={o} className={round.myAnswer === o ? '' : 'secondary'} aria-pressed={round.myAnswer === o} onClick={() => act({ type: 'answer', value: o, turn: round.turn })}>
              {o}
            </button>
          ))}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act({ type: 'answer', value, turn: round.turn });
          }}
        >
          <input aria-label="Deine Antwort" value={value} maxLength={60} inputMode={round.game === 'liar' ? 'text' : 'decimal'} onChange={(e) => setValue(e.target.value)} />
          <button disabled={!value.trim()}>Antwort abschicken</button>
          {round.myAnswer !== undefined && <p>Gespeichert: {round.myAnswer}</p>}
        </form>
      )}
    </>
  );
}

function Answers({ round }: { round: Round }) {
  return (
    <>
      {round.realQuestion && (
        <>
          <p>Die Frage war:</p>
          <p className="question">{round.realQuestion}</p>
          {round.fakeQuestion && <p>Die Imposter-Frage war: <b>{round.fakeQuestion}</b></p>}
        </>
      )}
      {round.answers && <div className="answer-list">
        {round.answers.map((a) => (
          <p key={a.name}>
            <span>{a.name}</span><b>{a.answer}</b>
          </p>
        ))}
      </div>}
      {round.results?.map((q) => (
        <section key={q.question} className="note">
          <p>{q.question}</p>
          <p>
            Richtig: <b>{q.solution}</b>
          </p>
          {q.answers.map((a) => (
            <div key={a.name}>
              {a.correct ? '✓' : '✗'} {a.name}: {a.answer}
            </div>
          ))}
        </section>
      ))}
    </>
  );
}

function End({ round }: { round: Round }) {
  if (round.game === 'dumbest')
    return (
      <>
        <h2>{round.champion ?? 'Niemand'} gewinnt!</h2>
        <Answers round={round} />
      </>
    );
  return (
    <>
      <h2>{round.winner === 'crew' ? 'Die Gruppe gewinnt!' : 'Der Imposter gewinnt!'}</h2>
      <p>
        Imposter: <b>{round.imposters?.join(' & ')}</b>
      </p>
      {round.word ? (
        <p>
          Das Wort war <b>{round.word}</b> ({round.category}).{round.clue && <> Das Hilfswort war <b>{round.clue}</b>.</>}
        </p>
      ) : (
        <>
          <Answers round={round} />
        </>
      )}
    </>
  );
}

function Card({ round }: { round: Round }) {
  const [open, setOpen] = useState(false);
  return (
    <button className="card" onClick={() => setOpen(!open)}>
      {!open ? (
        'Antippen, um deine Karte zu sehen'
      ) : (
        <>
          <strong>{round.imposter ? 'Du bist der Imposter' : round.word}</strong>
          {round.category && <span>Kategorie: {round.category}</span>}
          {round.clue && <span>Dein Hilfswort: <b>{round.clue}</b></span>}
          <small>Antippen zum Verdecken</small>
        </>
      )}
    </button>
  );
}

function Lobby({ view, code, act }: { view: View; code: string; act: Act }) {
  const [game, setGame] = useState<GameId>(view.settings.game);
  const [category, setCategory] = useState(view.settings.category);
  const [imposters, setImposters] = useState(view.settings.imposters);
  const [hint, setHint] = useState(view.settings.hint);
  const [timer, setTimer] = useState(view.settings.timer);
  const [qr, setQr] = useState('');
  const count = view.players.filter((p) => p.online).length;

  useEffect(() => {
    QRCode.toDataURL(`${location.origin}${location.pathname}?room=${code}`, { margin: 1, width: 220 }).then(setQr);
  }, [code]);

  return (
    <>
      <div className="lobby-invite">
        <p>Raumcode</p>
        <p className="code">{code}</p>
        {qr && <img className="qr" src={qr} width={220} height={220} alt={`QR-Code zum Beitreten in Raum ${code}`} />}
      </div>
      {view.host !== view.me ? (
        <p>Warte, bis der Host startet.</p>
      ) : (
        <div className="lobby-settings">
          <label>
            Spiel
            <select value={game} onChange={(e) => setGame(e.target.value as GameId)}>
              {Object.entries(view.games).map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </label>
          {game === 'imposter' && (
            <>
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
                Imposter bekommt ein Hilfswort
              </label>
            </>
          )}
          {game === 'dumbest' && (
            <label className="row">
              <input type="checkbox" checked={timer} onChange={(e) => setTimer(e.target.checked)} />
              20 Sekunden pro Quizfrage
            </label>
          )}
          <button disabled={count < 3} onClick={() => act({ type: 'start', game, category, imposters, hint, timer })}>
            {count < 3 ? `Noch ${3 - count} Spieler nötig` : 'Runde starten'}
          </button>
          {view.testMode && <button className="secondary" onClick={() => act({ type: 'addBots' })}>3 Testspieler hinzufügen</button>}
        </div>
      )}
    </>
  );
}
