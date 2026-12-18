'use strict';
const test = require('node:test');
const assert = require('node:assert');
const M = require('../src/shared/muushig');

// Cards by name: '7D' = 7♦, 'AS' = A♠, '10H' = 10♥, 'JC' = J♣.
const c = (s) => M.RANKS.indexOf(s.slice(0, -1)) * 4 + 'DCHS'.indexOf(s.slice(-1));
const cs = (...xs) => xs.map(c);
const T = (...pairs) => pairs.map(([id, card]) => ({ id, card: c(card) }));
const D = 0; const C = 1; const H = 2; const S = 3; // suits

test('the pack: 7 lowest, ace highest', () => {
  assert.strictEqual(c('7D'), 0);
  assert.strictEqual(c('AS'), 31);
  assert.strictEqual(M.name(c('10H')), '10♥');
  assert.ok(M.rank(c('AH')) > M.rank(c('KH')));
});

test('follow suit with a higher card if you can, else any of that suit', () => {
  const hand = cs('8H', 'QH', '9S', 'AC', '7D');
  assert.deepStrictEqual(M.legal(hand, T(['x', '10H']), S).sort(), cs('QH').sort());
  assert.deepStrictEqual(M.legal(hand, T(['x', 'KH']), S).sort(), cs('8H', 'QH').sort(), 'cannot beat: any heart');
  assert.deepStrictEqual(M.legal(hand, [], S).length, 5, 'leading: anything');
});

test('no card of the suit led: you must trump, higher than a trump already played if you can', () => {
  const hand = cs('8S', 'QS', '9C', 'AC', '7D');
  assert.deepStrictEqual(M.legal(hand, T(['x', '10H']), S).sort(), cs('8S', 'QS').sort());
  assert.deepStrictEqual(M.legal(hand, T(['x', '10H'], ['y', '9S']), S).sort(), cs('QS').sort());
  assert.deepStrictEqual(M.legal(hand, T(['x', '10H'], ['y', 'KS']), S).sort(), cs('8S', 'QS').sort(), 'cannot over-trump: any trump');
  assert.deepStrictEqual(M.legal(cs('9C', 'AC', '7D'), T(['x', '10H']), S).length, 3, 'neither: anything');
});

test('once the suit led has been trumped, any card of that suit will do', () => {
  const hand = cs('8H', 'QH', '9S');
  assert.deepStrictEqual(M.legal(hand, T(['x', '10H'], ['y', '7S']), S).sort(), cs('8H', 'QH').sort());
});

test('who takes the trick', () => {
  assert.strictEqual(M.trickWinner(T(['a', '10H'], ['b', 'KH'], ['c', 'AC']), S), 'b', 'highest of the suit led');
  assert.strictEqual(M.trickWinner(T(['a', 'AH'], ['b', '7S'], ['c', 'KH']), S), 'b', 'a trump beats it');
  assert.strictEqual(M.trickWinner(T(['a', 'AH'], ['b', '7S'], ['c', '9S']), S), 'c', 'the higher trump');
  assert.strictEqual(M.trickWinner(T(['a', '8D'], ['b', 'AC']), H), 'a', 'another suit does not win');
});

test('points: minus one per trick, plus five for none (muushig)', () => {
  assert.strictEqual(M.roundPoints(0), 5);
  assert.strictEqual(M.roundPoints(1), -1);
  assert.strictEqual(M.roundPoints(5), -5);
});

const P = (n) => ['a', 'b', 'c', 'd', 'e'].slice(0, n).map((id) => ({ id, name: id.toUpperCase() }));

test('a deal: 5 cards each, the turned-up card sets trumps and is the last of the stock', () => {
  for (const n of [2, 3, 4, 5]) {
    const m = new M.Match(P(n), { seed: 3 });
    m.deal(0);
    const g = m.game;
    assert.strictEqual(Object.values(g.hands).flat().length, n * 5);
    assert.strictEqual(g.stock.length, 32 - n * 5);
    assert.strictEqual(g.stock[g.stock.length - 1], g.face);
    assert.strictEqual(g.trump, M.suit(g.face));
    const all = new Set([...Object.values(g.hands).flat(), ...g.stock]);
    assert.strictEqual(all.size, 32, 'every card once');
    assert.strictEqual(g.turn, m.after(m.dealer, g.seats), 'the dealer\'s left speaks first');
  }
});

test('fewer than two players in: the next dealer deals again', () => {
  const m = new M.Match(P(3), { seed: 4 });
  m.deal(0);
  const d = m.dealer;
  for (const id of [...m.game.order]) m.act(id, { in: id === m.game.order[0] });
  assert.ok(m.game.redeal && m.game.done);
  m.deal(1);
  assert.strictEqual(m.dealer, m.after(d, m.here()));
  assert.deepStrictEqual(m.scores, { a: 15, b: 15, c: 15 }, 'nobody scores');
});

test('exchange: swap up to 5 cards from the stock; the 7 of trumps takes the face-up card', () => {
  const m = new M.Match(P(2), { seed: 9 });
  m.deal(0);
  const g = m.game;
  const [p1, p2] = g.order;
  // Give p1 the 7 of trumps for this test (swap it with whatever card it is).
  const seven = g.trump;
  if (!g.hands[p1].includes(seven)) {
    const where = g.hands[p2].includes(seven) ? g.hands[p2] : g.stock;
    const mine = g.hands[p1][0];
    where[where.indexOf(seven)] = mine;
    g.hands[p1][0] = seven;
  }
  if (g.face === seven) return; // the 7 itself was turned up (cannot happen after the swap above)
  const face = g.face;
  m.act(p1, { in: true });
  m.act(p2, { in: true });
  assert.strictEqual(g.phase, 'exchange');
  const stockBefore = g.stock.length;
  const two = g.hands[p1].filter((x) => x !== seven).slice(0, 2);
  assert.ok(m.act(p1, { swap: two, take7: true }).ok);
  assert.ok(g.hands[p1].includes(face), 'took the face-up card');
  assert.ok(!g.hands[p1].includes(seven));
  assert.strictEqual(g.hands[p1].length, 5);
  assert.strictEqual(g.stock.length, stockBefore - 2);
  assert.strictEqual(g.stock[g.stock.length - 1], seven, 'the 7 now lies face up');
  assert.ok(m.act(p2, { swap: [...g.hands[p2], g.stock[0]] }).error, 'at most 5');
  assert.ok(m.act(p2, { swap: [] }).ok, 'keeping all is fine');
  assert.strictEqual(g.phase, 'play');
  assert.strictEqual(g.turn, p1, 'the first one in leads');
});

test('cannot swap more cards than the stock has left', () => {
  const m = new M.Match(P(5), { seed: 2 });
  m.deal(0);
  const g = m.game;
  for (const id of g.order) m.act(id, { in: true });
  const [p1, p2] = g.order;
  assert.ok(m.act(p1, { swap: g.hands[p1].slice(0, 5) }).ok); // 7 in stock -> 2 left
  assert.strictEqual(g.stock.length, 2);
  assert.ok(m.act(p2, { swap: g.hands[p2].slice(0, 3) }).error);
  assert.ok(m.act(p2, { swap: g.hands[p2].slice(0, 2) }).ok);
  assert.strictEqual(g.stock.length, 0);
});

// Plays out rounds with random (but legal) choices.
function playRandom(m, rnd, maxRounds = 200) {
  let rounds = 0;
  while (!m.over && rounds++ < maxRounds) {
    m.deal(rounds);
    const g = m.game;
    let guard = 0;
    while (!g.done && !m.over && guard++ < 200) {
      const id = g.turn;
      let r;
      if (g.phase === 'decide') r = m.act(id, { in: rnd() < 0.75 });
      else if (g.phase === 'exchange') {
        const k = Math.min(g.stock.length, Math.floor(rnd() * 4));
        r = m.act(id, { swap: g.hands[id].slice(0, k), take7: g.hands[id].includes(g.trump) && g.face !== g.trump && g.stock[g.stock.length - 1] === g.face && rnd() < 0.5 && !g.hands[id].slice(0, k).includes(g.trump) });
      } else {
        const ok = M.legal(g.hands[id], g.table, g.trump);
        r = m.act(id, { card: ok[Math.floor(rnd() * ok.length)] });
      }
      assert.ok(r.ok, `${g.phase}: ${r.error}`);
    }
    assert.ok(g.done || m.over, 'round finished');
    if (!g.redeal && !m.over) {
      const ins = Object.keys(g.decided).filter((id) => g.decided[id]);
      const total = ins.reduce((n, id) => n + g.tricks[id], 0);
      assert.strictEqual(total, 5, '5 tricks a round');
    }
  }
  return rounds;
}

test('random matches always finish, with a winner at 0 or below', () => {
  let seed = 1;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let k = 0; k < 300; k++) {
    const m = new M.Match(P(2 + (k % 4)), { seed: k + 1, rate: 100 });
    playRandom(m, rnd);
    assert.ok(m.over, 'match over');
    assert.ok(m.over.winners.length >= 1);
    for (const w of m.over.winners) assert.ok(m.scores[w] <= 0);
    const net = Object.values(m.over.settle.net).reduce((a, b) => a + b, 0);
    assert.strictEqual(net, 0, 'money adds up');
  }
});

test('the turn timer: sits out, keeps the cards, plays the lowest card allowed', () => {
  const m = new M.Match(P(3), { seed: 5, turnTime: 10 });
  m.deal(0);
  const g = m.game;
  const first = g.turn;
  m.tick(10001);
  assert.strictEqual(g.decided[first], false, 'sat out');
  m.act(g.turn, { in: true }, 10001);
  m.act(g.turn, { in: true }, 10001);
  m.tick(20002);
  assert.ok(g.turn in g.swapped || g.phase === 'exchange');
  m.tick(30003);
  assert.strictEqual(g.phase, 'play');
  const id = g.turn;
  const low = Math.min(...M.legal(g.hands[id], g.table, g.trump).map(M.rank));
  m.tick(40004);
  assert.strictEqual(M.rank(g.table[0].card), low);
});

test('a player leaving does not stall the round; the last one left wins', () => {
  const m = new M.Match(P(3), { seed: 6 });
  m.deal(0);
  const g = m.game;
  for (const id of g.order) m.act(id, { in: true });
  for (const id of g.order) m.act(id, { swap: [] });
  const lead = g.turn;
  m.act(lead, { card: g.hands[lead][0] });
  m.leave(g.turn);
  assert.ok(!m.over);
  assert.ok(g.turn && g.turn !== lead || g.done, 'someone else plays');
  m.leave(g.order.find((id) => !m.gone.has(id) && id !== lead));
  assert.ok(m.over);
  assert.deepStrictEqual(m.over.winners, [lead]);
});

test('reaching 0 ends the match; the lowest score wins', () => {
  const m = new M.Match(P(2), { seed: 7, start: 3 });
  let seed = 3;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  playRandom(m, rnd);
  assert.ok(m.over && m.over.reason === 'zero');
  const best = Math.min(...Object.values(m.scores));
  for (const w of m.over.winners) assert.strictEqual(m.scores[w], best);
});
