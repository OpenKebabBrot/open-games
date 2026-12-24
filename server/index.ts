import { createServer } from 'node:http';
import { randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Server, type Socket } from 'socket.io';
import sirv from 'sirv';
import { act, addPlayer, checkHost, HOST_GRACE_MS, newRoom, removePlayer, runBots, view, type Room } from './game.ts';

const PORT = Number(process.env.PORT ?? 8796);
const HOST = process.env.HOST ?? '127.0.0.1';
const MAX_ROOMS = 200;
const TEST_MODE = process.env.TEST_BOTS === '1'; // nur für Testserver
const IDLE_MS = 3 * 60 * 60 * 1000;
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

type Entry = { room: Room; tokens: Map<string, string>; touched: number };
const rooms = new Map<string, Entry>(); // shortcut: nur im Speicher, ein Neustart beendet alle Räume

const serve = sirv(fileURLToPath(new URL('../dist', import.meta.url)), { single: true });
const http = createServer((req, res) => serve(req, res));
const io = new Server(http, { maxHttpBufferSize: 4096 });

function newCode(): string {
  const code = Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('');
  return rooms.has(code) ? newCode() : code;
}

async function publish(code: string) {
  const entry = rooms.get(code);
  if (!entry) return;
  entry.touched = Date.now();
  runBots(entry.room);
  const sockets = await io.in(code).fetchSockets();
  const online = new Set(sockets.map((s) => s.data.id));
  for (const p of entry.room.players) {
    p.online = p.bot || online.has(p.id);
    p.offlineSince = p.online ? undefined : (p.offlineSince ?? Date.now());
  }
  checkHost(entry.room);
  for (const s of sockets) s.emit('view', view(entry.room, s.data.id));
}

async function enter(socket: Socket, code: string, id: string) {
  // ohne await, wenn frei: sonst rutscht ein Doppeltipp durch die Prüfung in create/join
  if (socket.data.code) await leaveRoom(socket);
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

io.on('connection', (socket) => {
  // Alles vom Handy ist ungeprüft: Payload kann null oder Unsinn sein.
  const on = (event: string, handler: (data: any) => Promise<object> | object) =>
    socket.on(event, async (data: unknown, ack: unknown) => {
      // Ein Fehler bei einem Handy darf nicht alle Räume beenden.
      const result = await Promise.resolve()
        .then(() => handler(data && typeof data === 'object' ? data : {}))
        .catch((e) => (console.error(event, e), { error: 'Das hat nicht geklappt.' }));
      if (typeof ack === 'function') ack(result);
    });

  on('create', async ({ name }) => {
    if (socket.data.code) return {};
    if (rooms.size >= MAX_ROOMS) return { error: 'Zu viele offene Räume, versuch es später.' };
    const room = newRoom(TEST_MODE);
    const id = randomUUID();
    const error = addPlayer(room, id, name);
    if (error) return { error };
    const code = newCode();
    const token = randomUUID();
    rooms.set(code, { room, tokens: new Map([[token, id]]), touched: Date.now() });
    await enter(socket, code, id);
    return { code, token };
  });

  on('join', async ({ code: raw, name }) => {
    if (socket.data.code) return {};
    const code = typeof raw === 'string' ? raw.toUpperCase() : '';
    const entry = rooms.get(code);
    if (!entry) return { error: 'Diesen Raum gibt es nicht.' };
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
  for (const [code, entry] of rooms)
    if (Date.now() - entry.touched > IDLE_MS && !io.sockets.adapter.rooms.has(code)) rooms.delete(code);
}, 60_000).unref();

http.listen(PORT, HOST, () => console.log(`open-games auf http://${HOST}:${PORT}`));
