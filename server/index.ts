import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import sirv from 'sirv';
import { act, addPlayer, checkClock, checkHost, HOST_GRACE_MS, newRoom, removePlayer, runBots, view, type Room } from './game.ts';
import { limiter, visitor } from './limit.ts';

const PORT = Number(process.env.PORT ?? 8796);
const HOST = process.env.HOST ?? '127.0.0.1';
const MAX_ROOMS = 200;
const TEST_MODE = process.env.TEST_BOTS === '1'; // nur für Testserver
const IDLE_MS = 3 * 60 * 60 * 1000;
const PROXY_IP = process.env.PROXY_IP; // Adresse des Reverse Proxy, nur ihm wird X-Real-IP geglaubt
const MAX_CONNECTIONS = 60; // gleichzeitig je Besucher
const MAX_TOTAL = 1000;
const MAX_TABS = 3; // Verbindungen je Spieler
const MAX_BACKLOG = 50; // ungelesene Nachrichten je Verbindung
const creates = limiter(20, 60 * 60 * 1000);
const wrongCodes = limiter(30, 10 * 60 * 1000);
const events = limiter(60, 10_000); // je Verbindung
const visitorEvents = limiter(600, 10_000);
const open = new Map<string, number>();
const TOO_FAST = { error: 'Zu viele Versuche, warte kurz.' };
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

type Entry = { room: Room; tokens: Map<string, string>; touched: number; clock?: NodeJS.Timeout };
const rooms = new Map<string, Entry>(); // shortcut: nur im Speicher, ein Neustart beendet alle Räume

const serve = sirv(fileURLToPath(new URL('../dist', import.meta.url)), { single: true });
const http = createServer((req, res) => {
  delete req.headers.range; // sirv stürzt bei unsinnigen Bereichen ab
  serve(req, res);
});
const io = new Server(http, {
  maxHttpBufferSize: 4096,
  connectTimeout: 5000,
  // Fremde Webseiten dürfen den Browser eines Besuchers nicht benutzen.
  allowRequest: ({ headers: { origin, host } }, done) => done(null, !origin || (URL.canParse(origin) && new URL(origin).host === host)),
});

function newCode(): string {
  const code = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return rooms.has(code) ? newCode() : code;
}

async function publish(code: string) {
  const entry = rooms.get(code);
  if (!entry) return;
  entry.touched = Date.now();
  checkClock(entry.room);
  runBots(entry.room);
  clearTimeout(entry.clock);
  const { phase, round } = entry.room;
  if (phase === 'answer' && round?.deadline) entry.clock = setTimeout(() => void publish(code), Math.max(1, round.deadline - Date.now()));
  const sockets = await io.in(code).fetchSockets();
  const online = new Set(sockets.map((s) => s.data.id));
  for (const p of entry.room.players) {
    p.online = p.bot || online.has(p.id);
    p.offlineSince = p.online ? undefined : (p.offlineSince ?? Date.now());
  }
  checkHost(entry.room);
  for (const s of sockets) {
    const conn = io.sockets.sockets.get(s.id)?.conn as unknown as { writeBuffer: unknown[]; close(discard: boolean): void } | undefined;
    // Wer nichts mehr abholt, füllt sonst den Speicher.
    if (conn && conn.writeBuffer.length > MAX_BACKLOG) conn.close(true);
    else s.emit('view', view(entry.room, s.data.id));
  }
}

async function enter(socket: Socket, code: string, id: string) {
  // ohne await, wenn frei: sonst rutscht ein Doppeltipp durch die Prüfung in create/join
  if (socket.data.code) await leaveRoom(socket);
  const tabs = [...io.sockets.sockets.values()].filter((s) => s.data.code === code && s.data.id === id);
  for (const s of tabs.slice(0, Math.max(0, tabs.length - MAX_TABS + 1))) s.disconnect(true);
  socket.data = { code, id };
  await socket.join(code);
  await publish(code);
}

async function leaveRoom(socket: Socket) {
  const { code } = socket.data;
  if (!code) return;
  socket.data = {};
  await socket.leave(code);
  await publish(code);
}

// Sitzung beenden, auch in weiteren Tabs desselben Spielers.
async function evict(code: string, entry: Entry, id: string, except?: Socket) {
  for (const [token, pid] of entry.tokens) if (pid === id) entry.tokens.delete(token);
  for (const s of io.sockets.sockets.values())
    if (s !== except && s.data.code === code && s.data.id === id) {
      s.data = {};
      await s.leave(code);
      s.emit('gone');
    }
}

// Schon hier zählen: auch Verbindungen, die sich nie bei Socket.IO anmelden, kosten Speicher.
io.engine.on('connection', (conn) => {
  const ip = visitor(conn.remoteAddress, conn.request.headers['x-real-ip'], PROXY_IP);
  open.set(ip, (open.get(ip) ?? 0) + 1);
  conn.once('close', () => {
    const left = open.get(ip)! - 1;
    if (left) open.set(ip, left);
    else open.delete(ip);
  });
  if (open.get(ip)! > MAX_CONNECTIONS || io.engine.clientsCount > MAX_TOTAL) conn.close(true);
});

// Ist alles voll, weicht der am längsten ungenutzte Raum ohne Verbindung.
function makeSpace() {
  if (rooms.size < MAX_ROOMS) return true;
  let oldest: string | undefined;
  for (const [code, entry] of rooms)
    if (!io.sockets.adapter.rooms.has(code) && (!oldest || entry.touched < rooms.get(oldest)!.touched)) oldest = code;
  return !!oldest && rooms.delete(oldest);
}

io.on('connection', (socket) => {
  const ip = visitor(socket.handshake.address, socket.handshake.headers['x-real-ip'], PROXY_IP);
  // Alles vom Handy ist ungeprüft: Payload kann null oder Unsinn sein.
  const on = (event: string, handler: (data: any) => Promise<object> | object) =>
    socket.on(event, async (data: unknown, ack: unknown) => {
      // Ein Fehler bei einem Handy darf nicht alle Räume beenden.
      const result = await Promise.resolve()
        .then(() => {
          if (events.full(socket.id) || visitorEvents.full(ip)) return TOO_FAST;
          events.hit(socket.id);
          visitorEvents.hit(ip);
          return handler(data && typeof data === 'object' ? data : {});
        })
        .catch((e) => (console.error(event, e), { error: 'Das hat nicht geklappt.' }));
      if (typeof ack === 'function') ack(result);
    });

  on('create', async ({ name }) => {
    if (socket.data.code) return {};
    if (creates.full(ip)) return TOO_FAST;
    const room = newRoom(TEST_MODE);
    const id = randomUUID();
    const error = addPlayer(room, id, name);
    if (error) return { error };
    if (!makeSpace()) return { error: 'Zu viele offene Räume, versuch es später.' };
    creates.hit(ip);
    const code = newCode();
    const token = randomUUID();
    rooms.set(code, { room, tokens: new Map([[token, id]]), touched: Date.now() });
    await enter(socket, code, id);
    return { code, token };
  });

  on('join', async ({ code: raw, name }) => {
    if (socket.data.code) return {};
    if (wrongCodes.full(ip)) return TOO_FAST;
    const code = typeof raw === 'string' ? raw.toUpperCase() : '';
    const entry = rooms.get(code);
    if (!entry) {
      wrongCodes.hit(ip);
      return { error: 'Diesen Raum gibt es nicht.' };
    }
    const id = randomUUID();
    const error = addPlayer(entry.room, id, name);
    if (error) return { error };
    const token = randomUUID();
    entry.tokens.set(token, id);
    await enter(socket, code, id);
    return { code, token };
  });

  on('resume', async ({ code, token }) => {
    const id = rooms.get(code)?.tokens.get(token);
    if (!id) return { error: 'gone' };
    await enter(socket, code, id);
    return { code, token };
  });

  on('act', async (action) => {
    const { code, id } = socket.data;
    const entry = rooms.get(code);
    if (!entry) return { error: 'Du bist in keinem Raum.' };
    const error = act(entry.room, id, action);
    if (error) return { error };
    if (action.type === 'kick') await evict(code, entry, action.target);
    await publish(code);
    return {};
  });

  on('leave', async () => {
    const { code, id } = socket.data;
    const entry = rooms.get(code);
    if (!entry) return {};
    removePlayer(entry.room, id);
    await evict(code, entry, id, socket);
    await leaveRoom(socket);
    if (entry.room.players.every((p) => p.bot)) rooms.delete(code);
    return {};
  });

  socket.on('disconnect', () => {
    const { code } = socket.data;
    if (!code) return;
    void publish(code);
    // Danach nochmal, falls der Host bis dahin nicht zurück ist.
    setTimeout(() => void publish(code), HOST_GRACE_MS + 100).unref();
  });
});

setInterval(() => {
  for (const l of [creates, wrongCodes, events, visitorEvents]) l.sweep();
  for (const [code, entry] of rooms)
    if (Date.now() - entry.touched > IDLE_MS && !io.sockets.adapter.rooms.has(code)) rooms.delete(code);
}, 60_000).unref();

for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(0)); // als PID 1 im Container sonst wirkungslos

http.listen(PORT, HOST, () => console.log(`open-games auf http://${HOST}:${PORT}`));
