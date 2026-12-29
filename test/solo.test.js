'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { GAMES, angDiff, NIGHT } = require('../src/shared/solo');
const { Scores, monthOf, prevMonth, clean } = require('../src/shared/scores');
const { makePair, waitFor } = require('./helpers');

const DT = 1 / 120;
const none = {};
// Plays a game with a simple bot until it ends or the time is up.
function play(kind, seed, bot, seconds) {
  const g = new GAMES[kind](seed);
  let last = 0;
  for (let i = 0; i < seconds * 120 && !g.over; i++) {
    g.update(DT, bot(g) || none);
    g.events.length = 0;
    assert.ok(Number.isFinite(g.score) && g.score >= last, `${kind}: the score never falls`);
    last = g.score;
  }
  return g;
}

const BOTS = {
  lock: (g) => ({ action: !g.opening && Math.abs(angDiff(g.angle, g.notches[0].a)) < 0.04 }),
  climb: (g) => {
    // Picks the next bench when it takes off, and steers there.
    if (!g.aim || g.p.vy > g.lastVy + 100 || g.aim.gone || g.aim.y < g.cam - 60) {
      const side = (b) => { const d = Math.abs(b.x - g.p.x); return Math.min(d, 520 - d); };
      const ups = g.benches.filter((b) => b.y > g.p.y + 20 && b.y < g.p.y + 205);
      g.aim = ups.sort((x, y) => side(x) - x.y * 0.6 - (side(y) - y.y * 0.6))[0];
    }
    g.lastVy = g.p.vy;
    if (!g.aim) return none;
    let dx = g.aim.x - g.p.x;
    if (Math.abs(dx) > 260) dx = -dx;
    return { left: dx < -10, right: dx > 10 };
  },
  drone: (g) => {
    const gate = g.gates.find((q) => q.x > g.d.x - 45);
    return { hold: g.d.y + g.d.vy * 0.13 > g.gateY(gate) + 8 };
  },
};

test('lock: hits open safes and add time, misses cost time, it ends', () => {
  const g = play('lock', 1, BOTS.lock, 20);
  assert.ok(g.safe >= 3 && g.score > 1000, `safe ${g.safe}, ${g.score}`);
  const m = new GAMES.lock(2);
  m.press();
  assert.strictEqual(m.combo, 0);
  assert.ok(m.left < 40 && m.score === 0);
  assert.ok(play('lock', 3, () => none, 60).over);
});

test('climb: a simple bot gets far up, standing still drowns', () => {
  const tops = [1, 2, 3, 4, 5, 6].map((s) => play('climb', s, BOTS.climb, 120).score);
  assert.ok(Math.max(...tops) > 400, tops.join());
  assert.strictEqual(play('climb', 1, () => none, 120).over, true);
});

test('climb: the next bench is always within a jump', () => {
  const g = new GAMES.climb(9);
  g.cam = 40000;
  g.fill();
  const ys = g.benches.map((b) => b.y);
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] - ys[i - 1] < 215, `${ys[i] - ys[i - 1]}`);
});

test('drone: the props can be passed and the battery lasts for a good pilot', () => {
  const far = [1, 2, 3, 4, 5, 6].map((s) => play('drone', s, BOTS.drone, 90).d.x);
  assert.ok(Math.max(...far) > 8000, far.join());
  assert.ok(play('drone', 1, () => none, 30).over);
});

test('blast: a charge breaks rock, hurts the careless and clears pests', () => {
  const g = new GAMES.blast(5);
  g.pause = 0;
  g.pests = [];
  g.p.safe = 0;
  g.grid[1][3] = 'rock';
  g.grid[1][2] = '';
  g.addPest('gas', 1, 2);
  g.pests[0].x = 2; g.pests[0].y = 1;
  g.charges.push({ x: 1, y: 1, t: 0.001, under: true });
  g.update(DT, none);
  assert.strictEqual(g.grid[1][3], '');
  assert.strictEqual(g.pests.length, 0);
  assert.strictEqual(g.lives, 2);
  assert.ok(g.score >= 110);
});

test('blast: nobody ever walks into walls or rock', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const g = new GAMES.blast(seed);
    let k = 'right';
    for (let i = 0; i < 120 * 60 && !g.over; i++) {
      if (i % 40 === 0) k = g.pick(['left', 'right', 'up', 'down']);
      g.update(DT, { [k]: true, action: i % 300 === 0 });
      for (const e of [g.p, ...g.pests]) {
        assert.strictEqual(g.grid[Math.round(e.y)][Math.round(e.x)], '', `seed ${seed}`);
        assert.ok(Math.abs(e.x - Math.round(e.x)) < 1e-3 || Math.abs(e.y - Math.round(e.y)) < 1e-3, 'stays in a lane');
      }
    }
  }
});

test('blast: the lift takes you to the next level once the pests are gone', () => {
  const g = new GAMES.blast(7);
  g.pause = 0;
  g.lift = { x: 1, y: 1 };
  g.update(DT, none);
  assert.strictEqual(g.level, 1);
  g.pests = [];
  g.update(DT, none);
  assert.strictEqual(g.level, 2);
});

test('night: upgrades are offered and used, and every night ends', () => {
  for (const seed of [1, 2, 3]) {
    const g = new GAMES.night(seed);
    let i = 0;
    while (!g.over && g.time < 1500) {
      if (g.choices) { assert.ok(g.choices.length >= 1 && g.choices.length <= 3); g.choose(0); }
      // Goes for the nearest crystal, and away from pests that are close.
      const gem = g.gems.map((q) => [Math.hypot(q.x - g.p.x, q.y - g.p.y), q]).sort((x, y) => x[0] - y[0])[0];
      let vx = gem ? (gem[1].x - g.p.x) / gem[0] : -g.p.x / 500;
      let vy = gem ? (gem[1].y - g.p.y) / gem[0] : -g.p.y / 500;
      for (const e of g.foes) {
        const d = Math.hypot(e.x - g.p.x, e.y - g.p.y);
        if (d < 130) { vx += ((g.p.x - e.x) / d) * (130 - d) / 40; vy += ((g.p.y - e.y) / d) * (130 - d) / 40; }
      }
      g.update(1 / 60, { right: vx > 0.3, left: vx < -0.3, down: vy > 0.3, up: vy < -0.3 });
      g.events.length = 0;
      i++;
    }
    assert.ok(g.over, `still alive after ${Math.floor(g.time)} s`);
    assert.ok(g.level > 3 && g.kills > 20, `level ${g.level}, kills ${g.kills}, ${Math.floor(g.time)} s`);
    for (const k in g.have) assert.ok(g.have[k] <= NIGHT.max);
  }
});

const NOW = new Date(2026, 11, 20, 12).getTime();
const rec = (p, s, t = NOW, g = 'lock') => ({ g, p, n: p, s, t, m: monthOf(t) });

test('scores: the best counts, by month and all time; old months keep only the best ever', () => {
  const s = new Scores();
  const old = new Date(2026, 8, 5).getTime();
  s.merge([rec('a', 500, old), rec('a', 100), rec('b', 300), rec('b', 200), rec('b', 50, old)], NOW);
  assert.deepStrictEqual(s.ranking('lock').map((r) => [r.p, r.s]), [['a', 500], ['b', 300]]);
  assert.deepStrictEqual(s.ranking('lock', '2026-12').map((r) => [r.p, r.s]), [['b', 300], ['a', 100]]);
  assert.strictEqual(s.list().length, 3);
  assert.strictEqual(prevMonth('2027-01'), '2026-12');
});

test('scores: nonsense is refused, and the checksum does not depend on order', () => {
  for (const bad of [null, { ...rec('a', 5), g: 'x' }, { ...rec('a', 5), s: 1e12 }, { ...rec('a', 5), s: 1.5 }, { ...rec('a', 5), p: '<b>' }, { ...rec('a', 5), t: NOW + 9e8 }, { ...rec('a', 5), m: '2020-01' }]) assert.strictEqual(clean(bad, NOW), null);
  const x = new Scores();
  const y = new Scores();
  x.merge([rec('a', 1), rec('b', 2)], NOW);
  y.merge([rec('b', 2)], NOW);
  assert.notStrictEqual(x.hash(), y.hash());
  y.merge([rec('a', 1)], NOW);
  assert.strictEqual(x.hash(), y.hash());
});

test('scores: a new record reaches the other PC; older ones follow by checksum; only your own are taken live', async () => {
  const [a, b] = makePair();
  let beaten = null;
  b.on('score-beaten', (e) => { beaten = e; });
  try {
    b.addScore('drone', 70);
    b.addScore('lock', 400);
    await a.start();
    await b.start();
    await waitFor(() => a.peers.get(b.id)?.online && b.peers.get(a.id)?.online, 8000, 'both online');
    assert.strictEqual(a.addScore('lock', 900).isBest, true);
    await waitFor(() => beaten, 8000, 'the notice');
    assert.deepStrictEqual([beaten.game, beaten.score], ['lock', 900]);
    assert.deepStrictEqual(b.scoreBoard('lock').all.map((r) => r.score), [900, 400]);
    a._pingAll(); b._pingAll();
    await new Promise((r) => setTimeout(r, 100));
    a._pingAll(); b._pingAll();
    await waitFor(() => a.scoreBoard('drone').all.length === 1, 8000, 'the older record');
    assert.strictEqual(a.scores.hash(), b.scores.hash());
    a._onScores(b.id, { live: true, list: [{ g: 'night', p: 'someone', n: 'x', s: 5, t: Date.now(), m: monthOf(Date.now()) }] });
    assert.strictEqual(a.scoreBoard('night').all.length, 0);
    assert.strictEqual(a.addScore('lock', 10).isBest, false);
  } finally {
    await a.stop();
    await b.stop();
  }
});
