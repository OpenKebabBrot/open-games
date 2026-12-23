import test from 'node:test';
import assert from 'node:assert/strict';
import { act, addPlayer, newRoom, removePlayer, view, type Room } from '../server/game.ts';

function room(n: number): Room {
  const r = newRoom();
  for (let i = 0; i < n; i++) assert.equal(addPlayer(r, `p${i}`, `Name${i}`), undefined);
  return r;
}
const vote = (r: Room, target: string) => {
  for (const id of [...r.round!.alive]) {
    if (r.phase !== 'vote') break;
    act(r, id, { type: 'vote', target: id === target ? r.round!.alive.find((x) => x !== id)! : target });
  }
};

test('Imposter sieht weder Wort noch Kategorie, Zuschauer auch nicht', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  addPlayer(r, 'late', 'Spät');
  const imp = r.round!.imposters[0];
  for (const id of [imp, 'late']) {
    const json = JSON.stringify(view(r, id));
    assert.ok(!json.includes(r.round!.word));
    assert.equal(view(r, id).round!.imposters, undefined);
    assert.equal(view(r, id).round!.category, undefined);
  }
  const crew = r.round!.participants.find((x) => x !== imp)!;
  assert.equal(view(r, crew).round!.word, r.round!.word);
});

test('Imposter rausgewählt: letzte Chance, dann gewinnt die Crew', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  act(r, 'p0', { type: 'openVote' });
  vote(r, r.round!.imposters[0]);
  assert.equal(r.phase, 'lastchance');
  act(r, 'p0', { type: 'reveal' });
  assert.equal(r.round!.winner, 'crew');
});

test('Zwei Unschuldige raus: Imposter gewinnt', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  for (let i = 0; i < 2; i++) {
    act(r, 'p0', { type: 'openVote' });
    vote(r, r.round!.alive.find((x) => !r.round!.imposters.includes(x))!);
  }
  assert.equal(r.phase, 'end');
  assert.equal(r.round!.winner, 'imposter');
});

test('Regeln: nur Host, mindestens 3, keine eigene Stimme, Gleichstand', () => {
  assert.ok(act(room(2), 'p0', { type: 'start' }));
  const r = room(4);
  assert.ok(act(r, 'p1', { type: 'start' }));
  act(r, 'p0', { type: 'start' });
  act(r, 'p0', { type: 'openVote' });
  assert.ok(act(r, 'p0', { type: 'vote', target: 'p0' }));
  act(r, 'p0', { type: 'vote', target: 'p1' });
  act(r, 'p1', { type: 'vote', target: 'p0' });
  act(r, 'p0', { type: 'closeVote' });
  assert.equal(r.phase, 'talk');
  assert.equal(r.round!.alive.length, 4);
});

test('Imposter verlässt den Raum: Runde endet', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  removePlayer(r, r.round!.imposters[0]);
  assert.equal(r.phase, 'end');
  assert.match(view(r, r.players[0].id).round!.imposters![0], /^Name\d$/);
  assert.match(view(r, r.players[0].id).round!.starter, /^Name\d$/);
});

test('Namen werden geprüft', () => {
  const r = room(1);
  assert.ok(addPlayer(r, 'x', 'name0'));
  assert.ok(addPlayer(r, 'x', '   '));
  assert.ok(addPlayer(r, 'x', { evil: true }));
});
