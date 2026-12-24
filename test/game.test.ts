import test from 'node:test';
import assert from 'node:assert/strict';
import { act, addPlayer, checkClock, checkHost, HOST_GRACE_MS, newRoom, QUIZ_MS, removePlayer, runBots, view, type Room } from '../server/game.ts';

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

test('Imposter rausgewählt: letzte Chance, richtig geraten gewinnt', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  act(r, 'p0', { type: 'openVote' });
  vote(r, r.round!.imposters[0]);
  assert.equal(r.phase, 'lastchance');
  const [imp] = r.round!.imposters;
  const judge = r.players.find((p) => p.id !== imp)!.id;
  if (imp !== 'p0') assert.ok(act(r, imp, { type: 'judge', correct: true }));
  act(r, judge, { type: 'judge', correct: true });
  assert.equal(r.round!.winner, 'imposter');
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
  assert.ok(act(r, 'p0', { type: 'closeVote' }));
  assert.equal(r.phase, 'vote');
  act(r, 'p2', { type: 'vote', target: '' });
  assert.equal(r.phase, 'vote');
  act(r, 'p3', { type: 'vote', target: '' });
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

for (const game of ['circa', 'liar'] as const)
  test(`${game}: Imposter merkt nichts, Antworten erst wenn alle fertig sind`, () => {
    const r = room(4);
    act(r, 'p0', { type: 'start', game });
    const [imp] = r.round!.imposters;
    const crew = r.players.find((p) => p.id !== imp)!.id;
    assert.equal(view(r, imp).round!.imposter, false);
    assert.equal(view(r, imp).round!.imposters, undefined);
    assert.equal(view(r, imp).round!.question, r.round!.fake);
    assert.equal(view(r, crew).round!.question, r.round!.question);
    assert.ok(act(r, crew, { type: 'answer', value: '   ' }));
    act(r, crew, { type: 'answer', value: '7' });
    assert.equal(view(r, imp).round!.answers, undefined);
    assert.ok(!JSON.stringify(view(r, imp)).includes(r.round!.question));
    for (const p of r.players) act(r, p.id, { type: 'answer', value: '3,5' });
    assert.equal(r.phase, 'talk');
    assert.equal(view(r, imp).round!.realQuestion, r.round!.question);
    assert.equal(view(r, imp).round!.answers!.length, 4);
    act(r, 'p0', { type: 'openVote' });
    vote(r, imp);
    assert.equal(r.phase, 'end');
    assert.equal(r.round!.winner, 'crew');
  });

function playQuizRound(r: Room) {
  while (r.phase === 'answer' && !r.round!.final) {
    const q = r.round!.quiz[r.round!.step];
    assert.ok(!('solution' in view(r, 'p0').round!));
    for (const id of [...r.round!.alive]) act(r, id, { type: 'answer', value: q.solution });
  }
}

test('Der Dümmste fliegt: Runden, Rauswahl, Schätzfinale', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start', game: 'dumbest' });
  assert.ok(act(r, 'p0', { type: 'answer', value: 'gibt es nicht' }));
  for (let i = 0; i < 2; i++) {
    playQuizRound(r);
    assert.equal(r.phase, 'talk');
    assert.equal(view(r, 'p0').round!.results!.length, 3);
    act(r, 'p0', { type: 'openVote' });
    vote(r, r.round!.alive.at(-1)!);
  }
  assert.equal(r.round!.alive.length, 2);
  const [a, b] = r.round!.alive;
  const solution = r.round!.final!.solution;
  act(r, a, { type: 'answer', value: String(solution + 1) });
  act(r, b, { type: 'answer', value: String(solution + 50) });
  assert.equal(r.phase, 'end');
  assert.equal(r.round!.champion, a);
});

test('Der Dümmste fliegt: Gleichstand im Finale, Verlassen, Gleichstand in der Wahl', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: 'dumbest' });
  playQuizRound(r);
  act(r, 'p0', { type: 'openVote' });
  act(r, 'p0', { type: 'vote', target: 'p1' });
  act(r, 'p1', { type: 'vote', target: 'p2' });
  act(r, 'p2', { type: 'vote', target: 'p0' });
  assert.equal(r.round!.alive.length, 2);
  const [a, b] = r.round!.alive;
  act(r, a, { type: 'answer', value: '1' });
  act(r, b, { type: 'answer', value: '1' });
  assert.equal(r.phase, 'answer');
  removePlayer(r, a);
  assert.equal(r.phase, 'end');
  assert.equal(r.round!.champion, b);
});

test('Fragenkatalog ist sauber', async () => {
  const { default: q } = await import('../server/questions.json', { with: { type: 'json' } });
  for (const [text, ...options] of q.quiz) assert.equal(new Set(options).size, 4, text);
  for (const pair of [...q.circa, ...q.liar]) assert.equal(new Set(pair).size, 2);
  for (const list of [q.quiz, q.estimate, q.circa, q.liar]) assert.equal(new Set(list.map((x) => x[0])).size, list.length);
  // Das Zahlenfeld am iPhone hat kein Minus.
  for (const [text, n] of q.estimate) assert.ok(typeof n === 'number' && n > 0, String(text));
});

test('Manipulierter Start stürzt nicht ab', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: { toString: 1, valueOf: 1 } as never });
  assert.equal(r.round!.game, 'imposter');
});

test('Finale: Tausenderpunkt zählt, Abkürzen nur bei Offline-Finalist, Doppeltipp wirkungslos', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: 'dumbest' });
  const turn = r.round!.turn;
  act(r, 'p0', { type: 'closeAnswers', turn });
  act(r, 'p0', { type: 'closeAnswers', turn });
  assert.equal(r.round!.step, 1);
  playQuizRound(r);
  act(r, 'p0', { type: 'openVote' });
  for (const [voter, target] of [['p0', 'p2'], ['p1', 'p2'], ['p2', 'p0']]) act(r, voter, { type: 'vote', target });
  r.round!.final = { question: '?', solution: 42195 };
  act(r, 'p0', { type: 'answer', value: '42.195' });
  assert.ok(act(r, 'p0', { type: 'closeAnswers', turn: r.round!.turn }));
  act(r, 'p1', { type: 'answer', value: '1000' });
  assert.equal(r.round!.champion, 'p0');
});

test('Imposter wertet sich nicht selbst, außer er ist Spielleiter', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start' });
  r.round!.imposters = ['p1'];
  const imp = 'p1';
  act(r, 'p0', { type: 'openVote' });
  vote(r, imp);
  assert.ok(act(r, imp, { type: 'judge', correct: true }));
  assert.equal(r.phase, 'lastchance');
});

test('Alleine testen: jedes Spiel läuft mit Testspielern bis zum Ende', () => {
  for (const game of ['imposter', 'circa', 'liar', 'dumbest'] as const)
    for (let run = 0; run < 50; run++) {
      const r = newRoom(true);
      addPlayer(r, 'me', 'Ich');
      act(r, 'me', { type: 'addBots' });
      act(r, 'me', { type: 'start', game });
      for (let i = 0; i < 100 && r.phase !== 'end'; i++) {
        runBots(r);
        const x = r.round!;
        const alive = x.alive.includes('me');
        if (r.phase === 'talk') assert.equal(act(r, 'me', { type: 'openVote' }), undefined);
        else if (r.phase === 'vote' && alive) act(r, 'me', { type: 'vote', target: x.alive.find((id) => id !== 'me')! });
        else if (r.phase === 'answer' && alive) act(r, 'me', { type: 'answer', value: x.quiz[x.step] && !x.final && game === 'dumbest' ? x.quiz[x.step].solution : '5' });
        else if (r.phase === 'lastchance') assert.equal(act(r, 'me', { type: 'judge', correct: true }), undefined);
      }
      assert.equal(r.phase, 'end', game);
    }
});

test('Ohne Testmodus keine Testspieler', () => {
  const r = room(3);
  assert.ok(act(r, 'p0', { type: 'addBots' }));
  assert.equal(r.players.length, 3);
});

test('Circa: ein falscher Rauswurf reicht, Sieger bekommen Punkte', () => {
  const r = room(5);
  act(r, 'p0', { type: 'start', game: 'circa' });
  const [imp] = r.round!.imposters;
  for (const p of r.players) act(r, p.id, { type: 'answer', value: '3' });
  act(r, 'p0', { type: 'openVote' });
  vote(r, r.players.find((p) => p.id !== imp)!.id);
  assert.equal(r.phase, 'end');
  assert.equal(r.round!.winner, 'imposter');
  for (const p of r.players) assert.equal(p.points ?? 0, p.id === imp ? 1 : 0);
});

test('Spielleiter erklärt den Imposter zum Sieger; Imposter-Frage erst am Ende', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start', game: 'liar' });
  for (const p of r.players) act(r, p.id, { type: 'answer', value: 'x' });
  assert.equal(view(r, 'p2').round!.fakeQuestion, undefined);
  assert.ok(act(r, 'p1', { type: 'imposterWins' }));
  assert.equal(act(r, 'p0', { type: 'imposterWins' }), undefined);
  assert.equal(r.round!.winner, 'imposter');
  assert.equal(view(r, 'p2').round!.fakeQuestion, r.round!.fake);
  assert.ok(act(r, 'p0', { type: 'imposterWins' }));
  assert.equal(r.players.reduce((n, p) => n + (p.points ?? 0), 0), 1);
});

test('Lügner: ein falscher Rauswurf reicht', () => {
  const r = room(5);
  act(r, 'p0', { type: 'start', game: 'liar' });
  const [imp] = r.round!.imposters;
  for (const p of r.players) act(r, p.id, { type: 'answer', value: 'x' });
  act(r, 'p0', { type: 'openVote' });
  vote(r, r.players.find((p) => p.id !== imp)!.id);
  assert.equal(r.round!.winner, 'imposter');
});

test('Alle neutral: niemand fliegt; Offline-Spieler blockiert nicht', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start' });
  act(r, 'p0', { type: 'openVote' });
  for (const p of r.players) act(r, p.id, { type: 'vote', target: '' });
  assert.equal(r.phase, 'talk');
  assert.equal(r.round!.alive.length, 3);
  act(r, 'p0', { type: 'openVote' });
  act(r, 'p0', { type: 'vote', target: '' });
  act(r, 'p1', { type: 'vote', target: '' });
  r.players[2].online = false;
  assert.equal(view(r, 'p0').onlyOfflineMissing, true);
  act(r, 'p0', { type: 'closeVote' });
  assert.equal(r.phase, 'talk');
});

test('Host bleibt bei kurzer Pause, danach übernimmt der Nächste; Abgeben geht nur an Anwesende', () => {
  const r = room(3);
  Object.assign(r.players[0], { online: false, offlineSince: 1000 });
  checkHost(r, 1000 + HOST_GRACE_MS - 1);
  assert.equal(r.host, 'p0');
  checkHost(r, 1000 + HOST_GRACE_MS);
  assert.equal(r.host, 'p1');
  assert.ok(act(r, 'p1', { type: 'makeHost', target: 'p0' }));
  assert.ok(act(r, 'p2', { type: 'makeHost', target: 'p2' }));
  assert.equal(act(r, 'p1', { type: 'makeHost', target: 'p2' }), undefined);
  assert.equal(r.host, 'p2');
  removePlayer(r, 'p2');
  assert.equal(r.host, 'p1');
});

test('Entfernen: nur der Host, nicht sich selbst, Name wird frei', () => {
  const r = room(4);
  assert.ok(act(r, 'p1', { type: 'kick', target: 'p2' }));
  assert.ok(act(r, 'p0', { type: 'kick', target: 'p0' }));
  assert.equal(act(r, 'p0', { type: 'kick', target: 'p2' }), undefined);
  assert.equal(addPlayer(r, 'neu', 'Name2'), undefined);
});

test('Auswahl bleibt für „Nochmal“ erhalten, Abbrechen gibt keine Punkte', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: 'imposter', category: 'Orte', imposters: 2, hint: true });
  assert.equal(view(r, 'p1').settings.category, '');
  act(r, 'p0', { type: 'abort', round: r.round!.id });
  assert.equal(r.phase, 'lobby');
  assert.ok(r.players.every((p) => !p.points));
  assert.deepEqual(view(r, 'p0').settings, { game: 'imposter', category: 'Orte', imposters: 2, hint: true, timer: false });
  act(r, 'p0', { type: 'start', ...r.settings });
  act(r, 'p0', { type: 'imposterWins' });
  assert.ok(act(r, 'p0', { type: 'abort', round: r.round!.id }));
  assert.equal(r.phase, 'end');
  assert.equal(act(r, 'p0', { type: 'start', ...r.settings }), undefined);
  assert.equal(r.round!.category, 'Orte');
});

test('Stimmen werden erst nach der Abstimmung aufgedeckt', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start' });
  act(r, 'p0', { type: 'openVote' });
  act(r, 'p0', { type: 'vote', target: 'p1' });
  assert.deepEqual(view(r, 'p2').round!.ballots, []);
  act(r, 'p1', { type: 'vote', target: 'p0' });
  act(r, 'p2', { type: 'vote', target: '' });
  assert.deepEqual(view(r, 'p2').round!.ballots, [
    { name: 'Name0', target: 'Name1' }, { name: 'Name1', target: 'Name0' }, { name: 'Name2', target: '' },
  ]);
  act(r, 'p0', { type: 'openVote' });
  assert.deepEqual(view(r, 'p2').round!.ballots, []);
});

test('Imposter geht in der letzten Chance: Gruppe gewinnt', () => {
  const r = room(4);
  act(r, 'p0', { type: 'start' });
  const [imp] = r.round!.imposters;
  act(r, 'p0', { type: 'openVote' });
  vote(r, imp);
  removePlayer(r, imp);
  assert.equal(r.phase, 'end');
  assert.equal(r.round!.winner, 'crew');
});

test('Doppeltipp beantwortet nicht die nächste Frage', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: 'dumbest' });
  const { turn } = r.round!;
  act(r, 'p0', { type: 'closeAnswers', turn });
  act(r, 'p1', { type: 'answer', value: r.round!.quiz[1].solution, turn });
  assert.deepEqual(r.round!.answers, {});
});

test('Timer: Quizfrage läuft ab, Finale und Spiel ohne Timer nicht', () => {
  const r = room(3);
  act(r, 'p0', { type: 'start', game: 'dumbest', timer: true });
  assert.ok(view(r, 'p0').round!.timeLeft! <= QUIZ_MS);
  act(r, 'p0', { type: 'answer', value: r.round!.quiz[0].solution });
  checkClock(r, r.round!.deadline! - 1);
  assert.equal(r.round!.step, 0);
  for (let i = 0; i < 3; i++) checkClock(r, r.round!.deadline!);
  assert.equal(r.phase, 'talk');
  assert.deepEqual(r.round!.score, { p0: 1 });
  assert.equal(act(r, 'p1', { type: 'answer', value: 'zu spät', turn: r.round!.turn - 1 }), undefined);
  checkClock(r, Infinity);
  assert.equal(r.phase, 'talk');
  act(r, 'p0', { type: 'openVote' });
  vote(r, 'p2');
  assert.ok(r.round!.final);
  assert.equal(view(r, 'p0').round!.timeLeft, undefined);
  checkClock(r, Infinity);
  assert.equal(r.phase, 'answer');
  const off = room(3);
  act(off, 'p0', { type: 'start', game: 'dumbest' });
  checkClock(off, Infinity);
  assert.equal(off.round!.step, 0);
});

test('Hilfswort: nur der Imposter sieht es, abschaltbar, am Ende für alle', () => {
  for (const hint of [true, false]) {
    const r = room(4);
    act(r, 'p0', { type: 'start', hint });
    const { clue, word, imposters: [imp] } = r.round!;
    addPlayer(r, 'late', 'Spät');
    for (const p of r.players) assert.equal(view(r, p.id).round!.clue, hint && p.id === imp ? clue : undefined);
    assert.ok(!JSON.stringify(view(r, imp)).includes(word));
    assert.equal(view(r, imp).round!.category, undefined);
    act(r, 'p0', { type: 'imposterWins' });
    assert.equal(view(r, 'late').round!.clue, hint ? clue : undefined);
  }
});

test('Wörter: eindeutig, Hilfswort verrät das Wort nicht', async () => {
  const { default: w } = await import('../server/words.json', { with: { type: 'json' } });
  const all = Object.values(w).flat();
  assert.equal(new Set(all.map(([word]) => word)).size, all.length);
  for (const pair of all) {
    assert.equal(pair.length, 2);
    const [word, clue] = pair.map((x) => x.toLowerCase());
    assert.ok(clue && !word.includes(clue) && !clue.includes(word), word);
  }
});

test('Imposter: fair verteilt, selten zweimal hintereinander, Chancen bleiben geheim', () => {
  const r = room(6);
  const counts: Record<string, number> = {};
  let repeats = 0;
  let last: string[] = [];
  for (let i = 0; i < 6000; i++) {
    assert.equal(act(r, 'p0', { type: 'start', imposters: i % 2 ? 2 : 1 }), undefined);
    const { imposters } = r.round!;
    assert.equal(new Set(imposters).size, i % 2 ? 2 : 1);
    for (const id of imposters) counts[id] = (counts[id] ?? 0) + 1;
    if (imposters.some((id) => last.includes(id))) repeats++;
    last = imposters;
    act(r, 'p0', { type: 'imposterWins' });
  }
  for (const p of r.players) assert.ok(Math.abs(counts[p.id] - 1500) < 200, `${p.id}: ${counts[p.id]}`);
  assert.ok(repeats > 0 && repeats < 1200, String(repeats)); // reiner Zufall: 2000
  assert.ok(!JSON.stringify(view(r, 'p0')).includes('waits'));
});
