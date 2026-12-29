'use strict';
/* global api, I18N, Solo, SoloDraw, Sfx */
// The solo games window: choose a game, play it, and see everyone's scores.

const params = new URLSearchParams(location.search);
const lang = params.get('lang') || 'mn';
const t = (k, v) => I18N.translate(lang, k, v);
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const num = (n) => Number(n).toLocaleString('en-US');
const { VIEW } = Solo;
const STEP = 1 / 120;

const GAMES = {
  lock: { name: t('Safe cracker'), what: t('Stop the pointer on the gold notch and open safe after safe.'),
    how: t('Press when the pointer is on the gold notch; its bright middle gives double points. A blue notch adds 3 seconds, a red one takes 4. A miss costs time.'), keys: [['Space', t('or a mouse click: press')]] },
  climb: { name: t('Pit climb'), what: t('Jump up the benches before the water catches you.'),
    how: t('You jump by yourself; steer left and right. Leave on one side and you come back on the other. Grey cracked benches break, green pads throw you higher. A falling rock costs a helmet.'), keys: [['← →', t('or A and D: steer')]] },
  drone: { name: t('Drone run'), what: t('Fly the survey drone through an endless tunnel.'),
    how: t('Hold to climb, let go to sink. Fly between the props and pick up green cells before the battery runs out. A blue shield saves you from one crash.'), keys: [['Space', t('or the mouse button: hold to climb')]] },
  blast: { name: t('Blast crew'), what: t('Blast through the rock, clear the pests and find the lift.'),
    how: t('Lay a charge and get out of the way. The lift is hidden under a rock and works once all pests are gone. Several pests in one blast give more points.'), keys: [['← ↑ ↓ →', t('or WASD: walk')], ['Space', t('lay a charge')]] },
  night: { name: t('Night shift'), what: t('Hold out against the pests as long as you can.'),
    how: t('Your tools work by themselves: keep moving and collect crystals. Every new level lets you choose an upgrade. A boss comes every 100 seconds.'), keys: [['← ↑ ↓ →', t('or WASD: walk')], ['1 2 3', t('choose an upgrade')]] },
};
const UPS = {
  pick: [t('Pickaxe'), t('Flies at the nearest pest')], drill: [t('Drills'), t('Circle around you')], dynamite: [t('Dynamite'), t('Blasts a whole group')],
  cable: [t('Live cable'), t('Jumps from pest to pest')], fan: [t('Fan'), t('Hurts everything close to you')], boots: [t('Boots'), t('Walk faster')],
  helmet: [t('Helmet'), t('More health, less damage')], magnet: [t('Magnet'), t('Collect crystals from further away')], battery: [t('Battery'), t('Tools work more often')],
  gloves: [t('Gloves'), t('Tools hit harder')], food: [t('Hot lunch'), t('Gives back 45 health')],
};
const WHY = {
  time: t('Time is up'), rock: t('A falling rock got you'), water: t('The water caught you'), prop: t('The drone hit a prop'), wall: t('The drone hit the rock'), dead: t('The shift is over for you'),
};

let kind = GAMES[params.get('game')] ? params.get('game') : ''; // the game shown
let rankOf = kind || 'lock';
let tab = 'month';
let game = null;
let state = 'menu'; // menu | ready | run | pause | up | over
let fx = new SoloDraw.Fx();
let vis = { t };
let clock = 0;
let banked = true; // the score of this run is saved
let boards = {};

document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = t(n.dataset.t); });
document.title = t('Solo games');

// ------------------------------------------------------------------ ranking
const COLORS = ['#c0563f', '#3f7fc0', '#3f9a62', '#b9822a', '#8357b8', '#2b9a9a', '#b8578a'];
const colorOf = (id) => COLORS[[...String(id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % COLORS.length];
const initials = (n) => String(n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

async function loadBoard(g) {
  boards[g] = await api.soloBoard(g);
  if (g === rankOf) drawBoard();
  drawBests();
}
function drawBoard() {
  const b = boards[rankOf];
  $('rankTitle').textContent = GAMES[rankOf].name;
  document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === tab));
  if (!b) return;
  const champ = tab === 'month' && b.champion;
  $('champ').classList.toggle('hidden', !champ);
  if (champ) $('champ').textContent = `🏆 ${t('Last month’s champion: {name}, {n}', { name: b.champion.name, n: num(b.champion.score) })}`;
  $('rows').innerHTML = b[tab].map((r, i) => {
    const pic = b.avatars[r.id];
    const d = new Date(r.ts);
    const date = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
    return `<li class="row${r.id === b.me ? ' me' : ''}"><i>${i + 1}</i>${pic ? `<img class="av" alt="" src="${esc(pic)}">` : `<span class="av" style="background:${colorOf(r.id)}">${esc(initials(r.name))}</span>`}
      <span class="nm"><b>${esc(r.name)}</b><small>${date}</small></span><strong>${num(r.score)}</strong></li>`;
  }).join('') || `<li class="none">${esc(t('No scores yet. Play a round and be the first!'))}</li>`;
}
function drawBests() {
  document.querySelectorAll('.card').forEach((c) => {
    const b = boards[c.dataset.game];
    const mine = b && b.all.find((r) => r.id === b.me);
    c.querySelector('em').textContent = mine ? t('Your best: {n}', { n: num(mine.score) }) : t('Not played yet');
  });
}
function showRank(g) { if (rankOf !== g) { rankOf = g; drawBoard(); } }
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (b) { tab = b.dataset.tab; drawBoard(); } };

// ------------------------------------------------------------------ menu
// Each card shows a real moment of its game, played for a few seconds.
function preview(g) {
  const s = new Solo.GAMES[g](g === 'blast' ? 11 : 4);
  const steps = { lock: 60, climb: 200, drone: 160, blast: 150, night: 60 * 14 }[g];
  for (let i = 0; i < steps && !s.over; i++) {
    if (s.choices) s.choose(0);
    s.update(g === 'night' ? 1 / 60 : STEP, { hold: g === 'drone' && s.d.y > s.gateY(s.gates[0]) });
  }
  if (g === 'night') Object.assign(s.have, { drill: 2, fan: 1 });
  if (g === 'blast') { s.pause = 0; s.charges.push({ x: 3, y: 1, t: 1 }); }
  s.events.length = 0;
  return s;
}
for (const g of Object.keys(GAMES)) {
  const b = document.createElement('button');
  b.className = 'card';
  b.dataset.game = g;
  b.innerHTML = `<canvas width="540" height="360"></canvas><div><b>${esc(GAMES[g].name)}</b><span>${esc(GAMES[g].what)}</span><em></em></div>`;
  const c = b.querySelector('canvas').getContext('2d');
  c.scale(540 / VIEW.w, 360 / VIEW.h);
  SoloDraw.games[g](c, preview(g), 1.2, { t });
  b.onclick = () => openGame(g);
  b.onmouseenter = () => showRank(g);
  b.onfocus = () => showRank(g);
  $('cards').append(b);
}

function openMenu() {
  bank();
  state = 'menu';
  game = null;
  $('play').classList.add('hidden');
  $('menu').classList.remove('hidden');
}
function openGame(g) {
  bank();
  kind = g;
  showRank(g);
  loadBoard(g);
  $('menu').classList.add('hidden');
  $('play').classList.remove('hidden');
  fresh();
  state = 'ready';
  card(`<h3>${esc(GAMES[g].name)}</h3><p>${esc(GAMES[g].how)}</p>
    <div class="keys">${[...GAMES[g].keys, ['Esc', t('pause')]].map(([k, w]) => `<span><kbd>${esc(k)}</kbd> ${esc(w)}</span>`).join('')}</div>
    <div class="btns"><button class="btn primary" data-go="start">${esc(t('Start'))}</button></div>`);
  resize();
}

// ------------------------------------------------------------------ a run
function fresh() {
  game = new Solo.GAMES[kind]();
  fx = new SoloDraw.Fx();
  vis = { t };
  banked = true;
  clearInput();
  $('score').textContent = '0';
}
function start() {
  fresh();
  banked = false;
  state = 'run';
  hideCard();
  if (document.activeElement) document.activeElement.blur();
  Sfx.play('go');
}
function pause() {
  if (state !== 'run') return;
  state = 'pause';
  clearInput();
  card(`<h3>${esc(t('Paused'))}</h3><div class="btns"><button class="btn" data-go="menu">${esc(t('All games'))}</button><button class="btn primary" data-go="resume">${esc(t('Continue'))}</button></div>`);
}
function resume() { state = 'run'; hideCard(); clearInput(); if (document.activeElement) document.activeElement.blur(); }

// Saves the score of this run (also when it is left halfway).
function bank() {
  if (banked || !game) return Promise.resolve(null);
  banked = true;
  return api.soloScore(kind, game.score).catch(() => null);
}
async function finish() {
  state = 'over';
  const g = kind;
  const run = game;
  Sfx.play('lose');
  const r = await bank();
  await loadBoard(g).catch(() => {});
  if (game !== run) return;
  // A short look at what went wrong before the result covers it.
  await new Promise((ok) => setTimeout(ok, 650));
  if (game !== run) return;
  const b = boards[g];
  const place = b ? b.month.findIndex((q) => q.id === b.me) + 1 : 0;
  const record = r && r.isBest;
  if (record) Sfx.play('win');
  card(`<h3>${esc(WHY[run.why] || t('Game over'))}</h3><div class="big">${num(run.score)}</div>
    <div class="note">${esc(record ? t('Your new record!') : r ? t('Your best: {n}', { n: num(r.best) }) : '')}</div>
    ${place ? `<p>${esc(t('Your place this month: {n}', { n: place }))}</p>` : ''}
    <div class="btns"><button class="btn" data-go="menu">${esc(t('All games'))}</button><button class="btn primary" data-go="start">${esc(t('Play again'))}</button></div>`);
}

function card(html) { $('overCard').innerHTML = html; $('over').classList.remove('hidden'); }
function hideCard() { $('over').classList.add('hidden'); }
function offer() {
  state = 'up';
  clearInput();
  card(`<h3>${esc(t('Level {n}: choose an upgrade', { n: game.level }))}</h3><div class="ups">${game.choices.map((k, i) => `<button class="up" data-up="${i}"><canvas width="104" height="104"></canvas>
    <span><b>${esc(UPS[k][0])}${k === 'food' ? '' : ` · ${game.lv(k) + 1}`}</b><span>${esc(UPS[k][1])}</span></span><kbd>${i + 1}</kbd></button>`).join('')}</div>`);
  document.querySelectorAll('.up canvas').forEach((c, i) => SoloDraw.tool(c.getContext('2d'), game.choices[i], 52, 52, 2.4));
}
function choose(i) {
  if (state !== 'up' || !game.choices || !game.choices[i]) return;
  game.choose(i);
  Sfx.play('tkPick');
  resume();
}
$('over').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.up) choose(Number(b.dataset.up));
  else if (b.dataset.go === 'start') start();
  else if (b.dataset.go === 'resume') resume();
  else if (b.dataset.go === 'menu') openMenu();
};

// ------------------------------------------------------------------ input
const input = {};
const mouse = { down: false };
const keys = new Set();
const MAP = { ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right', ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', Space: 'action' };
function clearInput() { keys.clear(); mouse.down = false; input.action = false; }
function readInput() {
  for (const k of ['left', 'right', 'up', 'down']) input[k] = false;
  for (const code of keys) if (MAP[code] !== 'action') input[MAP[code]] = true;
  input.hold = keys.has('Space') || keys.has('ArrowUp') || keys.has('KeyW') || mouse.down;
}
addEventListener('keydown', (e) => {
  if (e.code === 'Escape' || e.code === 'KeyP') {
    if (state === 'run') pause(); else if (state === 'pause') resume(); else if (state === 'ready') openMenu();
    return;
  }
  if (state === 'up' && /^(Digit|Numpad)[1-3]$/.test(e.code)) { choose(Number(e.code.slice(-1)) - 1); return; }
  if (e.repeat && state !== 'menu') { e.preventDefault(); return; }
  if ((e.code === 'Enter' || e.code === 'Space') && !$('over').classList.contains('hidden') && ['ready', 'over', 'pause'].includes(state)) {
    e.preventDefault();
    if (state === 'pause') resume(); else start();
    return;
  }
  if (state !== 'run' || !MAP[e.code]) return;
  e.preventDefault();
  keys.add(e.code);
  if (MAP[e.code] === 'action') input.action = true;
});
addEventListener('keyup', (e) => keys.delete(e.code));
$('cv').addEventListener('pointerdown', () => { if (state === 'run') { mouse.down = true; input.action = true; } });
addEventListener('pointerup', () => { mouse.down = false; });
addEventListener('blur', () => { clearInput(); pause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
addEventListener('beforeunload', () => { bank(); });
$('btnMenu').onclick = openMenu;
$('btnPause').onclick = () => (state === 'pause' ? resume() : pause());

const PREFS = 'lanmsg.games.v1';
function drawSound() { $('btnSound').textContent = Sfx.enabled() ? '🔊' : '🔇'; $('btnSound').title = t('Game sounds'); }
$('btnSound').onclick = () => {
  try { const p = JSON.parse(localStorage.getItem(PREFS) || '{}'); p.sounds = p.sounds === false; localStorage.setItem(PREFS, JSON.stringify(p)); } catch { /* not kept */ }
  drawSound();
  $('btnSound').blur();
};

// ------------------------------------------------------------------ what just happened: sounds and sparks
const { AMBER, TEAL, RED } = SoloDraw;
const ROCKS = ['#c98a4b', '#7a4f2e', '#a9713f'];
const lastSound = {};
function sound(name, arg, gap = 0) {
  if (clock - (lastSound[name] ?? -9) < gap) return;
  lastSound[name] = clock;
  Sfx.play(name, arg);
}
const FX = {
  lock: {
    pin: (e, x, y) => { sound(e.perfect ? 'tkPick' : 'place'); fx.burst(x, y, e.perfect ? 20 : 9, [AMBER, '#fff1c9']); fx.label(x, y - 20, `+${e.pts}`, e.perfect ? AMBER : '#fff', e.perfect ? 30 : 22); },
    open: (e) => { sound('allclear'); fx.burst(480, 334, 70, [AMBER, '#fff1c9', TEAL], 420); fx.label(480, 200, `+${num(e.bonus)}`, AMBER, 44); fx.label(480, 440, `+${Math.round(e.extra)} ${t('s')}`, '#8fd8ff', 28); },
    time: (e, x, y) => { sound('tkShield'); fx.label(x, y, `+3 ${t('s')}`, '#8fd8ff', 26); },
    miss: (e, x, y) => { sound('illegal'); vis.miss = 0.25; fx.shake = 7; fx.label(x, y, `−${e.lost} ${t('s')}`, RED, 26); },
  },
  climb: {
    hop: () => sound('shift'), crumble: (e, x, y) => { sound('tkBrick'); fx.burst(x, y, 12, ['#9a8570', '#6d5a4b'], 140); }, spring: () => sound('wlWhoosh'),
    ore: (e, x, y) => { sound('wlCoin'); fx.label(x, y, '+20', AMBER); }, jet: () => sound('tkRocket'), helmet: () => sound('tkLife'),
    hit: (e, x, y) => { sound('wlBoom'); fx.shake = 12; fx.burst(x, y - 20, 18, ROCKS); },
  },
  drone: {
    gate: () => sound('shift'), gem: (e, x, y) => { sound('wlCoin'); fx.burst(x, y, 6, [TEAL, '#eafffb'], 130); }, cell: (e, x, y) => { sound('tkPowerup'); fx.burst(x, y, 12, ['#8ee05a', '#e9ffe0']); },
    shield: () => sound('tkShield'), shieldhit: (e, x, y) => { sound('tkArmor'); fx.shake = 10; fx.ring(x, y, 60, '#49b6ff'); },
    crash: (e, x, y) => { sound('tkBoom'); fx.shake = 16; fx.burst(x, y, 40, [AMBER, RED, '#8b9aa5'], 320); },
  },
  blast: {
    place: () => sound('lock'), boom: () => { sound('tkBoom', null, 0.08); fx.shake = Math.max(fx.shake, 7); }, rock: (e, x, y) => fx.burst(x, y, 12, ROCKS),
    kill: (e, x, y) => { sound('wlCoin'); fx.label(x, y, `+${num(e.pts)}`, AMBER, 24); fx.burst(x, y, 12, ['#86c950', '#5f9e3c']); }, item: () => sound('tkPick'),
    die: (e, x, y) => { sound('wlDeath'); fx.shake = 14; fx.burst(x, y, 24, ['#e8761f', '#f7f3ea']); }, lift: () => sound('tkClear'), late: () => sound('wlScourge'),
  },
  night: {
    throw: () => sound('cardSelect', null, 0.1), hit: (e, x, y) => fx.burst(x, y, 3, ['#cfdbe3'], 110), kill: (e, x, y) => { sound('tkTally', null, 0.05); fx.burst(x, y, e.kind === 'boss' ? 50 : 6, ['#86c950', '#8b7a86', '#c4553a'], e.kind === 'boss' ? 380 : 150); },
    boom: (e, x, y) => { sound('tkBrick', null, 0.08); fx.ring(x, y, e.r, '#ff8a2b'); fx.burst(x, y, 14, [AMBER, RED]); fx.shake = Math.max(fx.shake, 4); },
    zap: (e) => { sound('wlBolt', null, 0.15); fx.line(e.path.map((q) => { const [x, y] = SoloDraw.place('night', game, q); return { x, y }; }), '#8fd8ff'); },
    hurt: () => { sound('wlHurt'); fx.shake = Math.max(fx.shake, 6); }, xp: () => sound('shift', null, 0.06), levelup: () => sound('tkPowerup'), boss: () => { sound('wlHorn'); fx.label(480, 170, t('A boss is coming!'), RED, 34); },
  },
};
function react() {
  for (const e of game.events) {
    const f = FX[kind][e.type];
    if (f) { const [x, y] = SoloDraw.place(kind, game, e); f(e, x, y); }
  }
  game.events.length = 0;
}

// ------------------------------------------------------------------ the loop
const cv = $('cv');
const g2 = cv.getContext('2d');
function resize() {
  const box = $('stage').getBoundingClientRect();
  const k = Math.min(box.width / VIEW.w, box.height / VIEW.h);
  const dpr = Math.min(2, devicePixelRatio || 1);
  cv.style.width = `${VIEW.w * k}px`;
  cv.style.height = `${VIEW.h * k}px`;
  cv.width = Math.round(VIEW.w * k * dpr);
  cv.height = Math.round(VIEW.h * k * dpr);
}
addEventListener('resize', resize);

let before = performance.now();
let owed = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - before) / 1000);
  before = now;
  if (state === 'menu' || !game) return;
  if (state !== 'pause' && state !== 'up') { clock += dt; fx.update(dt); if (vis.miss) vis.miss = Math.max(0, vis.miss - dt); }
  if (state === 'run') {
    owed += dt;
    readInput();
    while (owed >= STEP && !game.over && !game.choices) {
      game.update(STEP, input);
      input.action = false;
      owed -= STEP;
    }
    if (game.over || game.choices) owed = 0;
    react();
    $('score').textContent = num(game.score);
    if (game.over) finish();
    else if (game.choices) offer();
  }
  const k = cv.width / VIEW.w;
  const sh = fx.shake;
  g2.setTransform(k, 0, 0, k, 0, 0);
  g2.fillStyle = '#0c0907';
  g2.fillRect(0, 0, VIEW.w, VIEW.h);
  g2.translate((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh);
  SoloDraw.games[kind](g2, game, clock, vis);
  fx.draw(g2);
}

api.on(({ type, payload }) => {
  if (type === 'scores') for (const g of Object.keys(boards)) loadBoard(g).catch(() => {});
  if (type === 'solo-game' && (payload ? payload !== kind || state === 'menu' : state === 'ready' || state === 'over')) { if (payload) { if (state === 'run') pause(); else openGame(payload); } else openMenu(); }
});

drawSound();
drawBoard();
Promise.all(Object.keys(GAMES).map(loadBoard)).catch(() => {});
if (kind) openGame(kind);
requestAnimationFrame(frame);
// For tests.
window.SOLO = { get game() { return game; }, get state() { return state; }, get clock() { return clock; } };
