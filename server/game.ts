// Spielregeln. Der Server entscheidet alles; view() gibt jedem Handy nur, was es sehen darf.
import { randomInt } from 'node:crypto';
import words from './words.json' with { type: 'json' };
import questions from './questions.json' with { type: 'json' };

export const GAMES = {
  imposter: 'Imposter',
  circa: 'Circa Imposter',
  liar: 'Wer ist der Lügner?',
  dumbest: 'Der Dümmste fliegt',
} as const;
export type GameId = keyof typeof GAMES;
export type Player = { id: string; name: string; online: boolean; bot?: boolean; points?: number; offlineSince?: number };
export type Phase = 'lobby' | 'answer' | 'talk' | 'vote' | 'lastchance' | 'end';
type Quiz = { text: string; options: string[]; solution: string };
type Result = { question: string; solution: string; answers: { name: string; answer: string; correct: boolean }[] };
type Round = {
  id: number;
  game: GameId;
  names: Record<string, string>; // bleibt, auch wenn jemand den Raum verlässt
  participants: string[];
  alive: string[];
  imposters: string[];
  starter: string;
  votes: Record<string, string>;
  ballots: { name: string; target: string }[]; // letzte Abstimmung zum Aufdecken, leeres Ziel = neutral
  answers: Record<string, string>;
  note: string;
  winner?: 'crew' | 'imposter';
  // Imposter
  category: string;
  word: string;
  clue: string; // Hilfswort für den Imposter
  hint: boolean;
  // Circa Imposter und Lügner
  question: string;
  fake: string;
  // Der Dümmste fliegt
  quiz: Quiz[];
  step: number;
  turn: number;
  deadline?: number; // nur mit Timer
  score: Record<string, number>;
  results: Result[];
  final?: { question: string; solution: number };
  champion?: string;
};
type Settings = { game: GameId; category: string; imposters: number; hint: boolean; timer: boolean };
export type Room = { players: Player[]; host?: string; phase: Phase; round?: Round; settings: Settings; used: Set<string>; waits: Record<string, number>; testMode?: boolean };

const WORDS = words as unknown as Record<string, [word: string, clue: string][]>;
export const CATEGORIES = Object.keys(WORDS);
export const MAX_PLAYERS = 20;
const QUESTIONS_PER_ROUND = 3;
export const HOST_GRACE_MS = 30_000;
export const QUIZ_MS = 20_000;

export const newRoom = (testMode = false): Room => ({
  players: [], phase: 'lobby', settings: { game: 'imposter', category: '', imposters: 1, hint: true, timer: false }, used: new Set(), waits: {}, testMode,
});
const nextHost = (room: Room) => (room.players.find((p) => p.online && !p.bot) ?? room.players.find((p) => !p.bot))?.id;

// Ein kurz gesperrtes Handy verliert die Host-Rolle nicht.
export function checkHost(room: Room, now = Date.now()) {
  const host = room.players.find((p) => p.id === room.host);
  if (!host || (!host.online && now - (host.offlineSince ?? now) >= HOST_GRACE_MS)) room.host = nextHost(room);
}
const pick = <T>(list: T[]) => list[randomInt(list.length)];
const shuffle = <T>(list: T[]) => {
  const pool = [...list];
  return list.map(() => pool.splice(randomInt(pool.length), 1)[0]);
};

// Wer länger nicht Imposter war, ist wahrscheinlicher dran; null wird die Chance nie, sonst wäre der letzte Imposter sicher unschuldig.
// waits steht am Raum und nicht am Spieler: Spielerdaten gehen an alle Handys.
function pickImposters(room: Room, ids: string[], count: number) {
  const chance = (id: string) => 1 + (room.waits[id] ?? 1);
  const chosen: string[] = [];
  while (chosen.length < count) {
    const open = ids.filter((id) => !chosen.includes(id));
    let ticket = randomInt(open.reduce((sum, id) => sum + chance(id), 0));
    chosen.push(open.find((id) => (ticket -= chance(id)) < 0)!);
  }
  for (const id of ids) room.waits[id] = chosen.includes(id) ? 0 : chance(id);
  return chosen;
}

// Keine Wiederholung im selben Raum, bis alles einmal dran war.
function draw<T>(room: Room, list: T[]): T {
  let open = list.filter((x) => !room.used.has(JSON.stringify(x)));
  if (!open.length) {
    list.forEach((x) => room.used.delete(JSON.stringify(x)));
    open = list;
  }
  const item = pick(open);
  room.used.add(JSON.stringify(item));
  return item;
}

export function addPlayer(room: Room, id: string, rawName: unknown): string | undefined {
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 16) : '';
  if (!name) return 'Bitte gib einen Namen ein.';
  if (room.players.length >= MAX_PLAYERS) return 'Der Raum ist voll.';
  if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return 'Der Name ist schon vergeben.';
  room.players.push({ id, name, online: true });
  room.host ??= id;
}

export function removePlayer(room: Room, id: string) {
  room.players = room.players.filter((p) => p.id !== id);
  checkHost(room);
  delete room.waits[id];
  const r = room.round;
  if (!r) return;
  r.alive = r.alive.filter((x) => x !== id);
  delete r.votes[id];
  delete r.answers[id];
  if (r.starter === id && r.alive.length) r.starter = pick(r.alive);
  for (const [voter, target] of Object.entries(r.votes)) if (target === id) delete r.votes[voter];
  // Ohne Imposter rät niemand mehr das Wort.
  if (room.phase === 'lastchance' && !room.players.some((p) => r.imposters.includes(p.id))) return end(room, 'crew');
  if (room.phase !== 'answer' && room.phase !== 'talk' && room.phase !== 'vote') return;
  if (r.game === 'dumbest') {
    if (r.alive.length < 2) return crown(room, r.alive[0]);
    if (r.alive.length === 2 && !r.final) return nextQuizRound(room);
  } else {
    const winner = winnerOf(r);
    if (winner) return end(room, winner);
  }
  if (room.phase === 'vote' && r.alive.every((x) => x in r.votes)) tally(room);
  else if (room.phase === 'answer' && r.alive.every((x) => x in r.answers)) answersDone(room);
}

function winnerOf(r: Round) {
  if (r.imposters.every((i) => !r.alive.includes(i))) return 'crew';
  const imposters = r.alive.filter((x) => r.imposters.includes(x)).length;
  if (imposters >= r.alive.length - imposters) return 'imposter';
}

// Jeder Sieger bekommt einen Punkt; die Punkte gelten, solange der Raum offen ist.
function reward(room: Room, ids: string[]) {
  for (const p of room.players) if (ids.includes(p.id)) p.points = (p.points ?? 0) + 1;
}

function end(room: Room, winner: 'crew' | 'imposter') {
  const r = room.round!;
  reward(room, winner === 'imposter' ? r.imposters : r.participants.filter((id) => !r.imposters.includes(id)));
  r.winner = winner;
  room.phase = 'end';
}

function crown(room: Room, id: string | undefined) {
  room.round!.champion = id;
  if (id) reward(room, [id]);
  room.phase = 'end';
}

function startClock(room: Room) {
  const r = room.round!;
  r.deadline = room.settings.timer && !r.final ? Date.now() + QUIZ_MS : undefined;
}

// Zeit abgelaufen: Wer nicht geantwortet hat, geht leer aus.
export function checkClock(room: Room, now = Date.now()) {
  if (room.phase === 'answer' && room.round?.deadline && now >= room.round.deadline) answersDone(room);
}

function nextQuizRound(room: Room) {
  const r = room.round!;
  r.answers = {};
  r.votes = {};
  r.results = [];
  r.score = {};
  r.step = 0;
  r.turn++;
  if (r.alive.length === 2) {
    const [question, solution] = draw(room, questions.estimate as [string, number][]);
    r.final = { question, solution };
  } else {
    r.quiz = Array.from({ length: QUESTIONS_PER_ROUND }, () => {
      const [text, ...options] = draw(room, questions.quiz);
      return { text, solution: options[0], options: shuffle(options) };
    });
  }
  startClock(room);
  room.phase = 'answer';
}

function answersDone(room: Room) {
  const r = room.round!;
  r.ballots = [];
  if (r.game !== 'dumbest') {
    room.phase = 'talk';
    return;
  }
  if (r.final) return finishFinal(room);
  const q = r.quiz[r.step];
  r.results.push({
    question: q.text,
    solution: q.solution,
    answers: r.alive.map((id) => {
      const correct = r.answers[id] === q.solution;
      if (correct) r.score[id] = (r.score[id] ?? 0) + 1;
      return { name: r.names[id], answer: r.answers[id] ?? '–', correct };
    }),
  });
  r.answers = {};
  r.turn++;
  if (++r.step >= r.quiz.length) room.phase = 'talk';
  else startClock(room);
}

function finishFinal(room: Room) {
  const r = room.round!;
  const { question, solution } = r.final!;
  const distance = (id: string) => (id in r.answers ? Math.abs(Number(r.answers[id]) - solution) : Infinity);
  const [a, b] = r.alive;
  if (distance(a) === distance(b)) {
    nextQuizRound(room);
    r.note = `Gleichstand (richtig war ${solution}). Neue Schätzfrage!`;
    return;
  }
  const best = distance(a) < distance(b) ? a : b;
  r.results = [{ question, solution: String(solution), answers: r.alive.map((id) => ({ name: r.names[id], answer: r.answers[id] ?? '–', correct: id === best })) }];
  r.note = '';
  crown(room, best);
}

function tally(room: Room) {
  const r = room.round!;
  const counts: Record<string, number> = {};
  for (const target of Object.values(r.votes).filter(Boolean)) counts[target] = (counts[target] ?? 0) + 1;
  const max = Math.max(0, ...Object.values(counts));
  let top = Object.keys(counts).filter((id) => counts[id] === max);
  r.ballots = Object.entries(r.votes).map(([id, target]) => ({ name: r.names[id], target: target && r.names[target] }));
  r.votes = {};
  room.phase = 'talk';
  if (r.game === 'dumbest' && top.length > 1) {
    // Gleichstand: wer weniger richtig hatte, fliegt; sonst Los.
    const worst = Math.min(...top.map((id) => r.score[id] ?? 0));
    top = [pick(top.filter((id) => (r.score[id] ?? 0) === worst))];
  }
  if (top.length !== 1) {
    r.note = `${top.length ? 'Gleichstand' : 'Alle haben sich enthalten'}: Niemand fliegt. Redet noch eine Runde.`;
    return;
  }
  const out = top[0];
  r.alive = r.alive.filter((x) => x !== out);
  if (r.game === 'dumbest') {
    r.note = `${r.names[out]} fliegt!`;
    return nextQuizRound(room);
  }
  const caught = r.imposters.includes(out);
  r.note = `${r.names[out]} ist raus und war ${caught ? 'ein' : 'kein'} Imposter.`;
  // Fragespiele: der erste falsche Rauswurf entscheidet für den Imposter.
  const winner = r.game !== 'imposter' && !caught ? 'imposter' : winnerOf(r);
  // Nur beim Wort-Spiel gibt es etwas zu erraten.
  if (winner === 'crew' && r.game === 'imposter') room.phase = 'lastchance';
  else if (winner) end(room, winner);
}

const waiting = (room: Room) => room.players.filter((p) => room.round!.alive.includes(p.id) && !(p.id in room.round!.votes));

// Wer das geratene Wort bewertet: jemand, der es kennt.
const judgeId = (room: Room) =>
  room.players.find((p) => p.online && !p.bot && room.round!.participants.includes(p.id) && !room.round!.imposters.includes(p.id))?.id;

export type Action =
  | { type: 'start'; game?: GameId; category?: string; imposters?: number; hint?: boolean; timer?: boolean }
  | { type: 'openVote' | 'closeVote' | 'lobby' | 'addBots' | 'imposterWins' }
  | { type: 'closeAnswers'; turn: number }
  | { type: 'vote' | 'kick' | 'makeHost'; target: string }
  | { type: 'abort'; round: number }
  | { type: 'answer'; value: string; turn?: number }
  | { type: 'judge'; correct: boolean };

function parseAnswer(r: Round, value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.trim().slice(0, 60);
  if (r.game === 'liar') return text || undefined;
  if (r.game === 'dumbest' && !r.final) return r.quiz[r.step].options.includes(value) ? value : undefined;
  // Deutsche Schreibweise: 42.195 sind zweiundvierzigtausend, 3,5 ist dreieinhalb.
  const plain = /^-?[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(text) ? text.replaceAll('.', '') : text;
  const n = Number(plain.replace(',', '.'));
  return text && Number.isFinite(n) ? String(n) : undefined;
}

function start(room: Room, action: Extract<Action, { type: 'start' }>): string | undefined {
  if (room.phase !== 'lobby' && room.phase !== 'end') return 'Es läuft schon eine Runde.';
  const ids = room.players.filter((p) => p.online).map((p) => p.id);
  if (ids.length < 3) return 'Ihr braucht mindestens 3 Spieler.';
  const game = typeof action.game === 'string' && Object.hasOwn(GAMES, action.game) ? action.game : 'imposter';
  const names = Object.fromEntries(room.players.map((p) => [p.id, p.name]));
  const count = game === 'imposter' && action.imposters === 2 && ids.length >= 6 ? 2 : 1;
  room.settings = {
    game,
    category: CATEGORIES.includes(action.category ?? '') ? action.category! : '',
    imposters: action.imposters === 2 ? 2 : 1,
    hint: !!action.hint,
    timer: !!action.timer,
  };
  const r: Round = {
    id: randomInt(1e9), game, names, participants: ids, alive: [...ids],
    imposters: game === 'dumbest' ? [] : pickImposters(room, ids, count),
    starter: pick(ids), votes: {}, ballots: [], answers: {}, note: '',
    category: '', word: '', clue: '', hint: room.settings.hint, question: '', fake: '',
    quiz: [], step: 0, turn: 0, score: {}, results: [],
  };
  room.round = r;
  if (game === 'imposter') {
    r.category = room.settings.category || pick(CATEGORIES);
    [r.word, r.clue] = draw(room, WORDS[r.category]);
    room.phase = 'talk';
  } else if (game === 'dumbest') {
    nextQuizRound(room);
  } else {
    [r.question, r.fake] = shuffle(draw(room, questions[game]));
    room.phase = 'answer';
  }
}

export function act(room: Room, playerId: string, action: Action): string | undefined {
  const r = room.round;
  if (action?.type === 'vote') {
    if (room.phase !== 'vote' || !r?.alive.includes(playerId)) return 'Du kannst gerade nicht abstimmen.';
    // Leeres Ziel = neutral.
    if (action.target !== '' && (!r.alive.includes(action.target) || action.target === playerId)) return 'Ungültige Stimme.';
    r.votes[playerId] = action.target;
    if (r.alive.every((id) => id in r.votes)) tally(room);
    return;
  }
  if (action?.type === 'answer') {
    if (r && action.turn !== undefined && action.turn !== r.turn) return; // Doppeltipp oder Zeit abgelaufen: galt der vorigen Frage
    if (room.phase !== 'answer' || !r?.alive.includes(playerId)) return 'Du kannst gerade nicht antworten.';
    const value = parseAnswer(r, action.value);
    if (value === undefined) return r.game === 'liar' ? 'Bitte schreib eine Antwort.' : 'Bitte gib eine Zahl ein.';
    r.answers[playerId] = value;
    if (r.alive.every((id) => id in r.answers)) answersDone(room);
    return;
  }
  if (action?.type === 'judge') {
    if (room.phase !== 'lastchance' || playerId !== judgeId(room) && playerId !== room.host) return 'Das darfst du gerade nicht.';
    end(room, action.correct === true ? 'imposter' : 'crew');
    return;
  }
  if (playerId !== room.host) return 'Das darf nur der Host.';
  switch (action?.type) {
    case 'start':
      return start(room, action);
    case 'addBots': {
      if (!room.testMode || room.phase !== 'lobby') return 'Testspieler gibt es gerade nicht.';
      for (let n = 1, added = 0; added < 3 && room.players.length < MAX_PLAYERS; n++)
        if (!addPlayer(room, `bot-${randomInt(1e9)}`, `Test ${n}`)) {
          room.players.at(-1)!.bot = true;
          added++;
        }
      return;
    }
    case 'openVote':
      if (room.phase !== 'talk') return 'Gerade keine Abstimmung möglich.';
      r!.note = '';
      r!.ballots = [];
      room.phase = 'vote';
      return;
    case 'closeVote':
      if (room.phase !== 'vote') return 'Es läuft keine Abstimmung.';
      // Nur Offline-Spieler dürfen fehlen, sonst hängt die Runde an einem toten Handy.
      if (waiting(room).some((p) => p.online)) return 'Es haben noch nicht alle gewählt.';
      tally(room);
      return;
    case 'closeAnswers':
      if (room.phase !== 'answer') return 'Es läuft keine Frage.';
      if (action.turn !== r!.turn) return; // Doppeltipp: die Frage ist schon vorbei
      if (r!.final && r!.alive.some((id) => !(id in r!.answers) && room.players.some((p) => p.id === id && p.online)))
        return 'Im Finale warten wir auf beide, solange sie online sind.';
      answersDone(room);
      return;
    case 'imposterWins':
      if (!r || r.game === 'dumbest' || !['talk', 'vote', 'lastchance'].includes(room.phase)) return 'Gerade nicht möglich.';
      end(room, 'imposter');
      return;
    case 'kick':
      if (action.target === playerId || !room.players.some((p) => p.id === action.target)) return 'Diesen Spieler kannst du nicht entfernen.';
      removePlayer(room, action.target);
      return;
    case 'makeHost':
      if (!room.players.some((p) => p.id === action.target && p.online && !p.bot)) return 'Dieser Spieler kann gerade nicht Host sein.';
      room.host = action.target;
      return;
    case 'abort':
      // Rückfrage zu spät bestätigt: das Ergebnis bleibt stehen.
      if (room.phase === 'end' || r?.id !== action.round) return 'Die Runde ist schon vorbei.';
      room.phase = 'lobby';
      room.round = undefined;
      return;
    case 'lobby':
      room.phase = 'lobby';
      room.round = undefined;
      return;
    default:
      return 'Unbekannte Aktion.';
  }
}

const BOT_WORDS = ['Pizza', 'Keine Ahnung', 'Netflix', 'Italien', 'Schlafen', 'Ein Hund', 'Nudeln'];

function botAnswer(r: Round) {
  if (r.game === 'liar') return pick(BOT_WORDS);
  if (r.final) return String(Math.round(r.final.solution * (0.5 + randomInt(101) / 100)));
  return r.game === 'dumbest' ? pick(r.quiz[r.step].options) : String(1 + randomInt(12));
}

// Testspieler antworten und stimmen ab, bis wieder ein Mensch dran ist.
export function runBots(room: Room) {
  for (let i = 0; i < 100; i++) {
    const r = room.round;
    if (!r || (room.phase !== 'answer' && room.phase !== 'vote')) return;
    const done = room.phase === 'vote' ? r.votes : r.answers;
    const bot = room.players.find((p) => p.bot && r.alive.includes(p.id) && !(p.id in done));
    if (!bot) return;
    act(room, bot.id, room.phase === 'vote' ? { type: 'vote', target: pick(r.alive.filter((x) => x !== bot.id)) } : { type: 'answer', value: botAnswer(r) });
  }
}

export type View = ReturnType<typeof view>;

export function view(room: Room, me: string) {
  return {
    me,
    host: room.host,
    // Während der Runde würde die gewählte Kategorie dem Imposter helfen.
    settings: room.phase === 'lobby' || room.phase === 'end' ? room.settings : { ...room.settings, category: '' },
    phase: room.phase,
    categories: CATEGORIES,
    onlyOfflineMissing: room.phase === 'vote' && waiting(room).every((p) => !p.online),
    testMode: !!room.testMode,
    games: GAMES,
    players: room.players.map((p) => ({
      ...p,
      out: !!room.round && room.round.participants.includes(p.id) && !room.round.alive.includes(p.id),
      done: room.phase === 'vote' ? !!room.round && p.id in room.round.votes : room.phase === 'answer' && !!room.round && p.id in room.round.answers,
    })),
    round: room.round && roundView(room, room.round, me),
  };
}

function roundView(room: Room, r: Round, me: string) {
  const playing = r.participants.includes(me);
  const open = room.phase === 'end';
  const wordGame = r.game === 'imposter';
  const askGame = r.game === 'circa' || r.game === 'liar';
  // Nur beim Wort-Spiel weiß der Imposter Bescheid. Bei den Fragespielen darf er es nicht merken.
  const imposter = wordGame && r.imposters.includes(me);
  const answering = room.phase === 'answer';
  const quiz = r.game === 'dumbest' && answering && !r.final ? r.quiz[r.step] : undefined;
  const revealed = askGame && !answering;
  return {
    id: r.id,
    turn: r.turn,
    game: r.game,
    playing,
    alive: r.alive.includes(me),
    imposter,
    word: wordGame && (open || (playing && !imposter)) ? r.word : undefined,
    category: wordGame && (open || (playing && !imposter)) ? r.category : undefined,
    clue: wordGame && r.hint && (open || imposter) ? r.clue : undefined,
    imposters: !askGame && !wordGame ? undefined : open || room.phase === 'lastchance' ? r.imposters.map((id) => r.names[id]) : undefined,
    judge: room.phase === 'lastchance' && judgeId(room) === me,
    question: !answering ? undefined : askGame ? (playing ? (r.imposters.includes(me) ? r.fake : r.question) : undefined) : (r.final?.question ?? quiz?.text),
    options: quiz?.options,
    step: quiz && `${r.step + 1}/${r.quiz.length}`,
    final: !!r.final,
    // Restzeit statt Uhrzeit: Handyuhren gehen falsch.
    timeLeft: answering && r.deadline ? Math.max(0, r.deadline - Date.now()) : undefined,
    myAnswer: r.answers[me],
    realQuestion: revealed ? r.question : undefined,
    fakeQuestion: askGame && open ? r.fake : undefined,
    answers: revealed ? r.participants.filter((id) => id in r.answers).map((id) => ({ name: r.names[id], answer: r.answers[id] })) : undefined,
    results: r.game === 'dumbest' && !answering ? r.results : undefined,
    champion: r.champion && r.names[r.champion],
    starter: r.names[r.starter],
    myVote: r.votes[me],
    note: r.note,
    ballots: r.ballots,
    winner: r.winner,
  };
}
