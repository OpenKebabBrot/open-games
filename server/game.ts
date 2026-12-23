// Spielregeln. Der Server entscheidet alles; view() gibt jedem Handy nur, was es sehen darf.
import { randomInt } from 'node:crypto';
import words from './words.json' with { type: 'json' };

export type Player = { id: string; name: string; online: boolean };
export type Phase = 'lobby' | 'talk' | 'vote' | 'lastchance' | 'end';
type Round = {
  id: number;
  names: Record<string, string>; // bleibt, auch wenn jemand den Raum verlässt
  category: string;
  word: string;
  hint: boolean;
  participants: string[];
  alive: string[];
  imposters: string[];
  starter: string;
  votes: Record<string, string>;
  note: string;
  winner?: 'crew' | 'imposter';
};
export type Room = { players: Player[]; phase: Phase; round?: Round; used: Set<string> };

const WORDS: Record<string, string[]> = words;
export const CATEGORIES = Object.keys(WORDS);
export const MAX_PLAYERS = 20;

export const newRoom = (): Room => ({ players: [], phase: 'lobby', used: new Set() });
export const hostId = (room: Room) => (room.players.find((p) => p.online) ?? room.players[0])?.id;
const pick = <T>(list: T[]) => list[randomInt(list.length)];

export function addPlayer(room: Room, id: string, rawName: unknown): string | undefined {
  const name = typeof rawName === 'string' ? rawName.trim().slice(0, 16) : '';
  if (!name) return 'Bitte gib einen Namen ein.';
  if (room.players.length >= MAX_PLAYERS) return 'Der Raum ist voll.';
  if (room.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) return 'Der Name ist schon vergeben.';
  room.players.push({ id, name, online: true });
}

export function removePlayer(room: Room, id: string) {
  room.players = room.players.filter((p) => p.id !== id);
  const r = room.round;
  if (!r) return;
  r.alive = r.alive.filter((x) => x !== id);
  delete r.votes[id];
  if (r.starter === id && r.alive.length) r.starter = pick(r.alive);
  for (const [voter, target] of Object.entries(r.votes)) if (target === id) delete r.votes[voter];
  if (room.phase === 'talk' || room.phase === 'vote') {
    const winner = winnerOf(r);
    if (winner) end(room, winner);
    else if (room.phase === 'vote' && r.alive.every((x) => r.votes[x])) tally(room);
  }
}

function winnerOf(r: Round) {
  if (r.imposters.every((i) => !r.alive.includes(i))) return 'crew';
  const imposters = r.alive.filter((x) => r.imposters.includes(x)).length;
  if (imposters >= r.alive.length - imposters) return 'imposter';
}

function end(room: Room, winner: 'crew' | 'imposter') {
  room.round!.winner = winner;
  room.phase = 'end';
}

function tally(room: Room) {
  const r = room.round!;
  const counts: Record<string, number> = {};
  for (const target of Object.values(r.votes)) counts[target] = (counts[target] ?? 0) + 1;
  const max = Math.max(0, ...Object.values(counts));
  const top = Object.keys(counts).filter((id) => counts[id] === max);
  r.votes = {};
  room.phase = 'talk';
  if (top.length !== 1) {
    r.note = 'Gleichstand: Niemand fliegt. Redet noch eine Runde.';
    return;
  }
  const out = top[0];
  r.alive = r.alive.filter((x) => x !== out);
  const caught = r.imposters.includes(out);
  r.note = `${r.names[out]} ist raus und war ${caught ? 'ein' : 'kein'} Imposter.`;
  const winner = winnerOf(r);
  if (winner === 'crew') room.phase = 'lastchance';
  else if (winner) end(room, winner);
}

export type Action =
  | { type: 'start'; category?: string; imposters?: number; hint?: boolean }
  | { type: 'openVote' | 'closeVote' | 'reveal' | 'lobby' }
  | { type: 'vote'; target: string };

export function act(room: Room, playerId: string, action: Action): string | undefined {
  const r = room.round;
  if (action?.type === 'vote') {
    if (room.phase !== 'vote' || !r?.alive.includes(playerId)) return 'Du kannst gerade nicht abstimmen.';
    if (!r.alive.includes(action.target) || action.target === playerId) return 'Ungültige Stimme.';
    r.votes[playerId] = action.target;
    if (r.alive.every((id) => r.votes[id])) tally(room);
    return;
  }
  if (playerId !== hostId(room)) return 'Das darf nur der Host.';
  switch (action?.type) {
    case 'start': {
      if (room.phase !== 'lobby' && room.phase !== 'end') return 'Es läuft schon eine Runde.';
      const ids = room.players.filter((p) => p.online).map((p) => p.id);
      if (ids.length < 3) return 'Ihr braucht mindestens 3 Spieler.';
      const count = action.imposters === 2 && ids.length >= 6 ? 2 : 1;
      const category = CATEGORIES.includes(action.category ?? '') ? action.category! : pick(CATEGORIES);
      let open = WORDS[category].filter((w) => !room.used.has(w));
      if (!open.length) {
        WORDS[category].forEach((w) => room.used.delete(w));
        open = WORDS[category];
      }
      const word = pick(open);
      room.used.add(word);
      const pool = [...ids];
      const imposters = Array.from({ length: count }, () => pool.splice(randomInt(pool.length), 1)[0]);
      const names = Object.fromEntries(room.players.map((p) => [p.id, p.name]));
      room.round = { id: randomInt(1e9), names, category, word, hint: !!action.hint, participants: ids, alive: [...ids], imposters, starter: pick(ids), votes: {}, note: '' };
      room.phase = 'talk';
      return;
    }
    case 'openVote':
      if (room.phase !== 'talk') return 'Gerade keine Abstimmung möglich.';
      r!.note = '';
      room.phase = 'vote';
      return;
    case 'closeVote':
      if (room.phase !== 'vote') return 'Es läuft keine Abstimmung.';
      tally(room);
      return;
    case 'reveal':
      if (room.phase !== 'lastchance') return 'Noch nichts aufzulösen.';
      end(room, 'crew');
      return;
    case 'lobby':
      room.phase = 'lobby';
      room.round = undefined;
      return;
    default:
      return 'Unbekannte Aktion.';
  }
}

export type View = ReturnType<typeof view>;

export function view(room: Room, me: string) {
  const r = room.round;
  const playing = !!r?.participants.includes(me);
  const imposter = !!r?.imposters.includes(me);
  const open = room.phase === 'end';
  return {
    me,
    host: hostId(room),
    phase: room.phase,
    categories: CATEGORIES,
    players: room.players.map((p) => ({
      ...p,
      out: !!r && r.participants.includes(p.id) && !r.alive.includes(p.id),
      voted: !!r?.votes[p.id],
    })),
    round: r && {
      playing,
      alive: r.alive.includes(me),
      imposter,
      // Geheim: Wort nur für Mitspieler ohne Imposter-Rolle, Imposter-Liste erst wenn alle erwischt sind.
      word: open || (playing && !imposter) ? r.word : undefined,
      category: open || (playing && (!imposter || r.hint)) ? r.category : undefined,
      imposters: open || room.phase === 'lastchance' ? r.imposters.map((id) => r.names[id]) : undefined,
      starter: r.names[r.starter],
      id: r.id,
      myVote: r.votes[me],
      note: r.note,
      winner: r.winner,
    },
  };
}
