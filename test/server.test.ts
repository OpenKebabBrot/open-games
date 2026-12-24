// Echter Server mit echten Verbindungen: Entfernen und kurz gesperrtes Host-Handy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { io, type Socket } from 'socket.io-client';
import type { View } from '../server/game.ts';

test('Entfernter Spieler fliegt raus, Host bleibt bei kurzem Abbruch Host', { timeout: 15_000 }, async (t) => {
  const root = new URL('..', import.meta.url);
  mkdirSync(new URL('dist', root), { recursive: true }); // der Server braucht den Ordner, auch vor dem ersten Build
  const port = 20_000 + (process.pid % 20_000);
  const server = spawn(process.execPath, ['server/index.ts'], { cwd: root, env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  const sockets: Socket[] = [];
  t.after(() => {
    sockets.forEach((s) => s.close());
    server.kill();
  });
  await once(server.stdout, 'data');
  const connect = () => {
    const s = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], forceNew: true });
    sockets.push(s);
    return s;
  };
  const viewWhere = (s: Socket, ok: (v: View) => boolean) =>
    new Promise<View>((resolve) => {
      const check = (v: View) => {
        if (ok(v)) {
          s.off('view', check);
          resolve(v);
        }
      };
      s.on('view', check);
    });

  const [a, b, c] = [connect(), connect(), connect()];
  const host = await a.emitWithAck('create', { name: 'A' });
  const seen = viewWhere(a, (v) => v.players.length === 3);
  await b.emitWithAck('join', { code: host.code, name: 'B' });
  const guest = await c.emitWithAck('join', { code: host.code, name: 'C' });
  const { players } = await seen;

  const gone = new Promise<void>((resolve) => c.once('gone', resolve));
  assert.deepEqual(await a.emitWithAck('act', { type: 'kick', target: players[2].id }), {});
  await gone;
  assert.equal((await c.emitWithAck('resume', guest)).error, 'gone');
  assert.ok((await c.emitWithAck('act', { type: 'lobby' })).error);
  const guestAgain = await c.emitWithAck('join', { code: host.code, name: 'C' });
  assert.ok(guestAgain.token);

  const [tab1, tab2] = [connect(), connect()];
  const twice = await tab1.emitWithAck('join', { code: host.code, name: 'D' });
  await tab2.emitWithAck('resume', twice);
  const tabGone = new Promise<void>((resolve) => tab2.once('gone', resolve));
  await tab1.emitWithAck('leave', {});
  await tabGone;

  const offline = viewWhere(b, (v) => !v.players[0].online);
  a.close();
  assert.equal((await offline).host, players[0].id);
  const back = viewWhere(b, (v) => v.players[0].online);
  assert.deepEqual(await connect().emitWithAck('resume', host), host);
  assert.equal((await back).host, players[0].id);

  // Unsinniger Range-Header und fremde Webseite.
  for (const range of ['bytes=5-2', 'bytes=0-99999999999999999999'])
    await fetch(`http://127.0.0.1:${port}/`, { headers: { range } });
  const handshake = (origin: string) => fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`, { headers: { origin } });
  assert.equal((await handshake('https://fremd.example')).status, 403);
  assert.equal((await handshake(`http://127.0.0.1:${port}`)).status, 200);

  // Höchstens drei Tabs je Spieler, der älteste weicht.
  c.close();
  const oldest = connect();
  const closed = new Promise<void>((resolve) => oldest.once('disconnect', () => resolve()));
  // Nacheinander verbinden, sonst steht nicht fest, wer der älteste ist.
  for (const s of [oldest, connect, connect, connect]) assert.ok((await (typeof s === 'function' ? s() : s).emitWithAck('resume', guestAgain)).token);
  await closed;

  // Raumcodes lassen sich nicht durchprobieren, andere Räume bleiben nutzbar.
  const guesser = connect();
  let reply: { error?: string } = {};
  for (let i = 0; i < 31; i++) reply = await guesser.emitWithAck('join', { code: '????', name: 'X' });
  assert.match(reply.error!, /Zu viele Versuche/);
  assert.deepEqual(await b.emitWithAck('act', { type: 'vote', target: '' }), { error: 'Du kannst gerade nicht abstimmen.' });
});
