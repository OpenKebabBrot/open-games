import test from 'node:test';
import assert from 'node:assert/strict';
import { limiter, visitor } from '../server/limit.ts';

test('Besucher: Header zählt nur vom eigenen Proxy, IPv6 zählt je Anschluss', () => {
  assert.equal(visitor('9.9.9.9', '1.2.3.4', '10.0.0.1'), '9.9.9.9');
  assert.equal(visitor('9.9.9.9', '1.2.3.4', undefined), '9.9.9.9');
  assert.equal(visitor('10.0.0.1', '1.2.3.4', '10.0.0.1'), '1.2.3.4');
  assert.equal(visitor('10.0.0.1', undefined, '10.0.0.1'), '10.0.0.1');
  assert.equal(visitor('2a02:3100:46f0:5d00:1:2:3:4', undefined, undefined), '2a02:3100:46f0:5d00');
  assert.equal(visitor('2a02:3100:46f0:5d00::9', undefined, undefined), '2a02:3100:46f0:5d00');
  assert.equal(visitor('2a02::1', undefined, undefined), '2a02:0:0:0');
});

test('Begrenzung greift und läuft ab', () => {
  const l = limiter(2, 1000);
  l.hit('a', 0);
  assert.equal(l.full('a', 1), false);
  l.hit('a', 1);
  assert.equal(l.full('a', 999), true);
  assert.equal(l.full('b', 999), false);
  assert.equal(l.full('a', 1000), false);
});
