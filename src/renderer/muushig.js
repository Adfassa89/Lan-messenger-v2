'use strict';
/* global api, I18N, Muushig, Sfx, EndFx, Cards */
// The Muushig table. The PC that opened the table (the host) runs
// Muushig.Match and sends every player what they may see; players send
// their choices to the host. Same network messages as the 13 table.

const params = new URLSearchParams(location.search);
const conv = params.get('conv');
const gameId = params.get('id');
let t = (k, v) => I18N.translate(params.get('lang') || 'mn', k, v);
const $ = (id) => document.getElementById(id);
const { rank, suit, RANKS, SUITS } = Muushig;
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let info = null;
let isHost = false;
let me = null;
let players = []; // lobby: [{ id, name }] in seat order
let settings = { start: 15, rate: 0, turnTime: 30 };
let started = false;
let match = null; // host only
let view = null; // what this player sees
let clockSkew = 0;
const names = {};
const avatars = {};
let selected = new Set();
let take7 = false;
let pending = false;
let nextTimer = null;
let posted = false;
let trickHold = null; // the last trick, shown for a moment: { cards, winner, until }

const send = (peerId, data) => api.rtcSend(peerId, gameId, data);
const toAll = (data) => { for (const p of players) if (p.id !== me) send(p.id, data); };
const toHost = (data) => send(info.host, data);

// ------------------------------------------------------------------ avatars
const COLORS = ['#e05a4f', '#4f8ae0', '#3fae6a', '#d99a2b', '#9a5fd6', '#2bb3b3', '#d65f9a', '#7a8a3a'];
const colorOf = (id) => COLORS[[...String(id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % COLORS.length];
const initials = (n) => String(n || '?').trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
function avatarHtml(id, cls = '') {
  const pic = avatars[id];
  const style = pic ? `background-image:url("${pic}")` : `background:${colorOf(id)}`;
  return `<span class="av ${cls}" style='${style}'>${pic ? '' : esc(initials(names[id]))}</span>`;
}
async function loadAvatars(ids) {
  const need = ids.filter((id) => !(id in avatars));
  if (!need.length) return;
  for (const id of need) avatars[id] = null;
  try {
    const got = await api.arenaAvatars(need);
    let changed = false;
    for (const [id, url] of Object.entries(got || {})) if (url) { avatars[id] = url; changed = true; }
    if (changed) { if (started) render(); else renderLobby(); }
  } catch { /* initials then */ }
}

// ------------------------------------------------------------------ cards
const cardHtml = (c, cls = '') => (c === null || c === undefined ? Cards.back(cls) : Cards.html(c, RANKS[rank(c)], suit(c), cls));
const cardName = (c) => `${RANKS[rank(c)]}${SUITS[suit(c)]}`;
const suitIcon = (s) => `<span class="suit-ico${s === 0 || s === 2 ? ' red' : ''}">${Cards.suitSvg(s)}</span>`;
// Your hand: by suit, trumps on the right, low to high.
function sortHand(hand, trump) {
  const key = (c) => (suit(c) === trump ? 10 : suit(c)) * 10 + rank(c);
  return hand.slice().sort((a, b) => key(a) - key(b));
}

// ------------------------------------------------------------------ lobby
function rulesText() {
  return [
    t('Cards from low to high: 7 8 9 10 J Q K A. Everyone gets 5 cards; the next card is turned up and its suit is trumps.'),
    t('Each round, going round clockwise from the dealer\'s left, say whether you play or sit out. Sitting out changes nothing.'),
    t('Players who are in may swap up to 5 cards from the stock. Whoever holds the 7 of trumps may take the face-up card for it.'),
    t('Follow the suit led with a higher card if you can; without that suit you must trump; only with neither may you play any card.'),
    t('The highest trump takes the trick, otherwise the highest card of the suit led. The winner leads next.'),
    t('Everyone starts at {n} points: minus 1 for each trick. In but no trick at all: muushig, plus 5. First to 0 wins.', { n: settings.start }),
  ];
}
function renderLobby() {
  $('lobbySub').textContent = isHost
    ? t('Players join from the chat. 2 – 5 players; start when everyone is in.')
    : started ? t('The match has started.') : t('Waiting for {name} to start the match…', { name: info.hostName });
  const seats = [0, 1, 2, 3, 4].map((i) => {
    const p = players[i];
    if (!p) return `<div class="seat-item empty">${esc(t('Empty seat'))}</div>`;
    return `<div class="seat-item">${avatarHtml(p.id)}<b>${esc(p.name)}</b>${p.id === info.host ? `<small>${esc(t('Host'))}</small>` : ''}</div>`;
  }).join('');
  if ($('lobbyList').dataset.html !== seats) { $('lobbyList').innerHTML = seats; $('lobbyList').dataset.html = seats; }
  $('lobbyOpts').classList.toggle('hidden', !isHost);
  const seg = (id, key, list) => {
    const html = list.map(([v, l]) => `<button data-k="${key}" data-v="${v}" class="${settings[key] === v ? 'on' : ''}">${esc(l)}</button>`).join('');
    if ($(id).dataset.html !== html) { $(id).innerHTML = html; $(id).dataset.html = html; }
  };
  seg('startSeg', 'start', [10, 15, 20].map((n) => [n, String(n)]));
  seg('rateSeg', 'rate', [[0, t('Off')], [100, '100₮'], [200, '200₮'], [500, '500₮'], [1000, '1000₮']]);
  seg('turnSeg', 'turnTime', [[0, t('Off')], [20, '20 s'], [30, '30 s'], [45, '45 s']]);
  $('lobbyRules').textContent = [
    t('Start at {n} points; the first to reach 0 wins.', { n: settings.start }),
    settings.rate ? t('Each point is worth {n}₮.', { n: settings.rate }) : '',
    settings.turnTime ? t('{n} s per turn.', { n: settings.turnTime }) : '',
  ].filter(Boolean).join(' ');
  $('btnStart').classList.toggle('hidden', !isHost);
  $('btnStart').disabled = players.length < 2;
  $('btnStart').textContent = players.length < 2 ? t('Waiting for players…') : t('Deal the cards ({n} players)', { n: players.length });
  $('howText').innerHTML = rulesText().map((x) => `<p>${esc(x)}</p>`).join('') + `<p><b>${esc(t('Controls'))}</b></p><ul>${[
    t('Click a card to pick it; click it again (or press Play) to play it. Cards you may not play are dimmed.'),
    t('When swapping, click the cards to throw away, then press Swap.'),
    t('Enter does the main button; Esc clears your picks.'),
  ].map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

$('lobbyOpts').addEventListener('click', (e) => {
  const b = e.target.closest('[data-k]');
  if (!b || !isHost) return;
  settings[b.dataset.k] = Number(b.dataset.v);
  renderLobby();
  toAll({ kind: 'mu-lobby', players, settings });
});

$('btnStart').addEventListener('click', () => {
  if (!isHost || started || players.length < 2) return;
  started = true;
  match = new Muushig.Match(players, { ...settings, seed: Math.floor(Math.random() * 2 ** 31) });
  toAll({ kind: 'mu-start', players });
  enterTable();
  match.deal(Date.now());
  broadcast();
  hostLoop();
});

function enterTable() {
  started = true;
  $('lobby').classList.add('hidden');
  $('table').classList.remove('hidden');
  Sfx.play('start');
}

// ------------------------------------------------------------------ host
function broadcast() {
  const fx = match.takeEvents();
  const now = Date.now();
  for (const p of match.players) {
    if (match.gone.has(p.id)) continue;
    const v = match.view(p.id, now);
    if (p.id === me) onView(v, fx);
    else send(p.id, { kind: 'mu-view', v, fx });
  }
  if (match.over) { postResults(); return; }
  const g = match.game;
  // After a round: deal the next one shortly (sooner when nobody played).
  if (g && g.done && !nextTimer) nextTimer = setTimeout(nextRound, g.redeal ? 2500 : 9000);
}

function nextRound() {
  clearTimeout(nextTimer);
  nextTimer = null;
  if (!match || match.over || !match.game || !match.game.done) return;
  match.deal(Date.now());
  broadcast();
}

function hostLoop() {
  setInterval(() => {
    if (!match || match.over) return;
    match.tick(Date.now());
    if (match.events.length) broadcast();
  }, 250);
}

function hostAct(id, d) {
  if (!match) return;
  if (d.next) { if (id === me) nextRound(); return; }
  const r = match.act(id, d, Date.now());
  if (r.error) {
    if (id === me) { pending = false; showError(r.error); } else send(id, { kind: 'mu-err', error: r.error });
  }
  broadcast();
}

function postResults() {
  if (posted || !match || !match.over) return;
  posted = true;
  const ids = match.players.map((p) => p.id);
  const order = ids.slice().sort((a, b) => match.scores[a] - match.scores[b]);
  const net = match.over.settle.net;
  const lines = order.map((id, i) => `${['🥇', '🥈', '🥉'][i] || `${i + 1}.`} ${names[id] || '?'} – ${t('{n} points', { n: match.scores[id] })}${match.rate ? ` (${net[id] >= 0 ? '+' : ''}${net[id]}₮)` : ''}`);
  const who = match.over.winners.map((id) => names[id] || '?').join(', ');
  api.warlockResult(conv, gameId, `🃏 ${t('Muushig')} – ${t('{name} wins!', { name: who || '?' })}\n${lines.join('\n')}`).catch(() => {});
}

// ------------------------------------------------------------------ network
api.on(({ type, payload }) => {
  if (type !== 'rtc' || payload.sid !== gameId) return;
  const from = payload.peerId;
  const d = payload.data || {};
  if (isHost) {
    if (d.kind === 'mu-join') {
      if (!players.some((p) => p.id === from)) {
        if (started || players.length >= 5) { send(from, { kind: 'mu-full' }); return; }
        players.push({ id: from, name: String(d.name || '?').slice(0, 40) });
        names[from] = players[players.length - 1].name;
        loadAvatars([from]);
        Sfx.play('notify');
      }
      renderLobby();
      toAll({ kind: 'mu-lobby', players, settings });
    } else if (d.kind === 'mu-leave') {
      if (!started) {
        players = players.filter((p) => p.id !== from);
        renderLobby();
        toAll({ kind: 'mu-lobby', players, settings });
      } else if (match) { match.leave(from, Date.now()); broadcast(); }
    } else if (d.kind === 'mu-act') hostAct(from, d);
    return;
  }
  if (from !== info.host) return;
  if (d.kind === 'mu-lobby') {
    players = Array.isArray(d.players) ? d.players : [];
    for (const p of players) names[p.id] = p.name;
    if (d.settings) settings = d.settings;
    loadAvatars(players.map((p) => p.id));
    renderLobby();
  } else if (d.kind === 'mu-start') {
    if (Array.isArray(d.players)) { players = d.players; for (const p of players) names[p.id] = p.name; }
    if (!started) enterTable();
  } else if (d.kind === 'mu-view') {
    if (!started) enterTable();
    onView(d.v, d.fx || []);
  } else if (d.kind === 'mu-err') { pending = false; updateActions(); showError(d.error); } else if (d.kind === 'mu-full') $('lobbySub').textContent = t('This table is full or the match has already started.');
  else if (d.kind === 'mu-closed') toast(t('{name} closed the table.', { name: info.hostName }));
});

// One choice at a time: the buttons stay off until the host answers.
function act(d) {
  if (!d.next) {
    if (pending) return;
    pending = true;
    clearTimeout(act.timer);
    act.timer = setTimeout(() => { pending = false; updateActions(); }, 3000);
    updateActions();
  }
  if (isHost) hostAct(me, d);
  else toHost({ kind: 'mu-act', ...d });
}

// ------------------------------------------------------------------ view updates
function onView(v, fx) {
  pending = false;
  clearTimeout(act.timer);
  clockSkew = v.now - Date.now();
  for (const p of v.players) if (!names[p.id]) names[p.id] = p.name;
  loadAvatars(v.players.map((p) => p.id));
  // Where cards come from, measured before the screen changes.
  const from = {};
  for (const e of fx) {
    if (e.e !== 'card') continue;
    const el = e.id === me ? $('hand').querySelector(`[data-c="${e.card}"]`) : document.querySelector(`.seat[data-id="${CSS.escape(e.id)}"] .av`);
    from[e.card] = el ? el.getBoundingClientRect() : null;
  }
  const prev = view;
  view = v;
  const dealt = fx.some((e) => e.e === 'deal');
  if (dealt) { selected.clear(); take7 = false; trickHold = null; $('results').classList.add('hidden'); }
  const g = v.game;
  if (g && (!prev || !prev.game || prev.game.phase !== g.phase || prev.game.turn !== g.turn)) { selected.clear(); if (g.phase !== 'exchange') take7 = false; }
  const trick = fx.find((e) => e.e === 'trick');
  if (trick && g && g.lastTrick) trickHold = { cards: g.lastTrick.cards, winner: g.lastTrick.winner, until: Date.now() + 1400 };
  render();
  for (const e of fx) effect(e, from);
  if (dealt) animateDeal();
}

function effect(e, from) {
  switch (e.e) {
    case 'deal': Sfx.play('cardDeal'); break;
    case 'in': bubble(e.id, t('In'), 'in'); break;
    case 'out': bubble(e.id, t('Sit out'), 'out'); Sfx.play('cardPass'); break;
    case 'swap':
      bubble(e.id, e.took7 ? t('Took the face-up card, swapped {n}', { n: e.n }) : e.n ? t('Swapped {n}', { n: e.n }) : t('Kept all'));
      if (e.n) Sfx.play('cardDeal');
      break;
    case 'play': toast(t('Tricks start: {name} leads', { name: names[view.game.turn] || '?' })); break;
    case 'card': flyIn(e.card, from[e.card]); Sfx.play('cardPlay'); break;
    case 'trick':
      setTimeout(() => { bubble(e.id, t('Took the trick')); Sfx.play('cardSweep'); sweepTrick(e.id); }, 900);
      break;
    case 'redeal': toast(t('Fewer than two players are in – the cards are dealt again'), 3000); break;
    case 'timeout': if (e.id === me) toast(t('Time is up – the game chose for you')); break;
    case 'left': toast(t('{name} left the table', { name: names[e.id] || '?' })); break;
    case 'roundOver': setTimeout(() => roundOver(e), 1500); break;
    case 'matchOver': setTimeout(() => matchOver(e), 2600); break;
    default: break;
  }
}

// ------------------------------------------------------------------ render
// Seats around the table from you (bottom), clockwise in play order.
function seatSpots(n) {
  return { 1: [], 2: ['top'], 3: ['left', 'right'], 4: ['left', 'top', 'right'], 5: ['left', 'tl', 'tr', 'right'] }[n] || ['left', 'tl', 'tr', 'right'];
}
function seatStyle(spot) {
  const top = Math.round(innerHeight * 0.34);
  return {
    top: 'left:50%;top:58px;transform:translateX(-50%)',
    tl: 'left:27%;top:58px;transform:translateX(-50%)',
    tr: 'left:73%;top:58px;transform:translateX(-50%)',
    left: `left:34px;top:${top}px;align-items:flex-start`,
    right: `right:34px;top:${top}px;align-items:flex-end`,
  }[spot];
}
// Where each player's card lies in the middle (offset from the centre, in px).
const TRICK_AT = { me: [0, 70], left: [-150, -5], right: [150, -5], top: [0, -80], tl: [-95, -75], tr: [95, -75] };
let spotOf = {};

function statusOf(id) {
  const g = view.game;
  if (!g || !g.order.includes(id)) return '';
  if (g.decided[id] === false) return `<span class="chip out">${esc(t('Sat out'))}</span>`;
  if (g.phase === 'decide') return g.decided[id] === true ? `<span class="chip in">${esc(t('In'))}</span>` : `<span class="chip">…</span>`;
  const n = g.tricks[id] || 0;
  if (g.phase === 'exchange' && !(id in g.swapped)) return `<span class="chip in">${esc(t('In'))}</span>`;
  return `<span class="chip tricks">${esc(t('Tricks: {n}', { n }))}${'<i></i>'.repeat(n)}</span>`;
}

function render() {
  const v = view;
  if (!v) return;
  const g = v.game;
  const all = v.players.map((p) => p.id);
  const idx = all.indexOf(me);
  const others = idx >= 0 ? [...all.slice(idx + 1), ...all.slice(0, idx)] : all;
  const spots = seatSpots(Math.min(5, all.length));
  spotOf = { [me]: 'me' };
  $('roundTag').textContent = t('Round {n} of Muushig', { n: v.round });
  $('trumpTag').innerHTML = g ? `${esc(t('Trumps'))} ${suitIcon(g.trump)}` : '';
  $('rateTag').classList.toggle('hidden', !v.rate);
  $('rateTag').textContent = t('{n}₮ per point', { n: v.rate });
  const turnOf = (id) => g && !g.done && g.turn === id;
  $('seats').innerHTML = others.map((id, i) => {
    const spot = spots[i] || 'top';
    spotOf[id] = spot;
    const inRound = g && g.order.includes(id) && g.decided[id] !== false && !v.gone.includes(id);
    const count = g && inRound ? g.counts[id] : 0;
    const backs = count > 0 ? `<div class="backs" style="width:${38 + Math.max(0, count - 1) * 9}px">${Array.from({ length: count }, (_, k) => `<div class="card back" style="left:${k * 9}px"></div>`).join('')}</div>` : '';
    const out = v.gone.includes(id) || (g && g.decided[id] === false);
    return `<div class="seat ${spot}${turnOf(id) ? ' turn' : ''}${out ? ' out' : ''}" data-id="${esc(id)}" style="${seatStyle(spot)}">
      <div class="who"><span class="av-wrap">${avatarHtml(id)}${turnOf(id) && v.turnTime ? '<span class="ring"></span>' : ''}${v.dealer === id ? `<span class="dealer" title="${esc(t('Dealer'))}">${esc(t('D'))}</span>` : ''}</span>
        <div class="info"><b>${esc(names[id] || '?')}</b><small><em>${v.scores[id] ?? v.start}</em> ${esc(t('pts'))}${v.gone.includes(id) ? ` · ${esc(t('left'))}` : ''}</small></div></div>
      <div class="seat-row">${backs}${g ? statusOf(id) : ''}</div></div>`;
  }).join('');
  // You.
  const mine = turnOf(me);
  $('meBar').className = `me-bar${mine ? ' turn' : ''}`;
  $('meBar').innerHTML = `<span class="av-wrap">${avatarHtml(me, 'lg')}${mine && v.turnTime ? '<span class="ring"></span><span class="secs" id="mySecs"></span>' : ''}${v.dealer === me ? `<span class="dealer" title="${esc(t('Dealer'))}">${esc(t('D'))}</span>` : ''}</span>
    <div class="info"><b>${esc(names[me] || '')}</b><small><em>${v.scores[me] ?? v.start}</em> ${esc(t('pts'))}</small>${g ? statusOf(me) : ''}</div>`;
  renderStock();
  renderTrick();
  renderHand();
  updateActions();
}

function renderStock() {
  const g = view.game;
  if (!g) { $('stock').innerHTML = ''; return; }
  const hidden = g.stock - (g.face !== null ? 1 : 0);
  const pile = Array.from({ length: Math.min(hidden, 6) }, (_, k) => `<div class="card back" style="left:${k * 2}px;top:${-k * 2}px"></div>`).join('');
  $('stock').innerHTML = `${g.face !== null ? `<div class="face-up">${cardHtml(g.face)}</div>` : ''}<div class="pile-backs">${pile}</div>
    <div class="stock-label">${esc(t('Stock: {n}', { n: g.stock }))}</div>`;
}

function trickCardStyle(id, k) {
  const [dx, dy] = TRICK_AT[spotOf[id]] || [0, 0];
  return `left:calc(50% + ${dx}px);top:calc(44% + ${dy}px);transform:translate(-50%,-50%) rotate(${((k % 3) - 1) * 4}deg)`;
}
function renderTrick() {
  const g = view.game;
  const el = $('trick');
  if (!g || g.phase !== 'play') { el.innerHTML = ''; return; }
  let cards = g.table;
  let winner = null;
  if (!cards.length && trickHold && trickHold.until > Date.now()) { cards = trickHold.cards; winner = trickHold.winner; }
  el.innerHTML = cards.map((p, k) => `<div class="tcard${winner === p.id ? ' best' : ''}" style="${trickCardStyle(p.id, k)}" data-c="${p.card}">${cardHtml(p.card)}<span class="tname">${esc(p.id === me ? t('You') : names[p.id] || '?')}</span></div>`).join('');
}
function flyIn(card, src) {
  const el = $('trick').querySelector(`[data-c="${card}"] .card`);
  if (!el || !src) return;
  const to = el.getBoundingClientRect();
  el.animate([
    { transform: `translate(${src.left + src.width / 2 - (to.left + to.width / 2)}px, ${src.top + src.height / 2 - (to.top + to.height / 2)}px) scale(.7)` },
    { transform: 'none' },
  ], { duration: 380, easing: 'cubic-bezier(.2,.9,.3,1.05)' });
}
function sweepTrick(winner) {
  const target = winner === me ? $('meBar') : document.querySelector(`.seat[data-id="${CSS.escape(winner)}"]`);
  const els = [...$('trick').querySelectorAll('.tcard')];
  if (!target || !els.length || (view.game && view.game.table.length)) return;
  const tr = target.getBoundingClientRect();
  for (const el of els) {
    const r = el.getBoundingClientRect();
    el.animate([{ transform: el.style.transform, opacity: 1 }, { transform: `translate(${tr.left + tr.width / 2 - (r.left + r.width / 2)}px, ${tr.top + tr.height / 2 - (r.top + r.height / 2)}px) scale(.3)`, opacity: 0 }], { duration: 450, easing: 'ease-in', fill: 'forwards' });
  }
  setTimeout(() => { trickHold = null; if (view) renderTrick(); }, 460);
}

let handOrder = [];
function renderHand() {
  const g = view.game;
  const hand = g && g.hand && g.decided[me] !== false ? g.hand : [];
  handOrder = sortHand(hand, g ? g.trump : -1);
  for (const c of [...selected]) if (!hand.includes(c)) selected.delete(c);
  const legal = g && g.legal ? new Set(g.legal) : null;
  const el = $('hand');
  el.innerHTML = handOrder.map((c) => cardHtml(c, `${selected.has(c) ? 'sel' : ''}${legal && !legal.has(c) ? ' no' : ''}`)).join('');
  layoutHand();
  el.classList.toggle('wait', !(g && !g.done && g.turn === me));
}
function layoutHand() {
  const cards = [...$('hand').children];
  const n = cards.length;
  if (!n) return;
  const cw = cards[0].offsetWidth || 80;
  const step = cw * 0.86;
  const x0 = (innerWidth - (cw + step * (n - 1))) / 2;
  cards.forEach((c, i) => {
    const k = n > 1 ? i / (n - 1) - 0.5 : 0;
    const lift = selected.has(Number(c.dataset.c)) ? -28 : 0;
    c.style.left = `${x0 + i * step}px`;
    c.style.zIndex = String(i + 1);
    c.style.transform = `translateY(${Math.abs(k) * Math.abs(k) * 22 + lift}px) rotate(${k * 8}deg)`;
  });
}

// The buttons for what you can do now.
function hasSeven() {
  const g = view && view.game;
  return !!(g && g.hand && g.hand.includes(g.trump) && g.face !== null && g.face !== g.trump);
}
function updateActions() {
  const g = view && view.game;
  const mine = !!(g && !g.done && g.turn === me && !view.over);
  const hint = $('hint');
  hint.className = 'hint';
  let html = '';
  if (!g || g.done || view.over) hint.textContent = '';
  else if (!mine) {
    const what = { decide: t('{name} is deciding…', { name: names[g.turn] || '?' }), exchange: t('{name} is swapping cards…', { name: names[g.turn] || '?' }), play: t('Waiting for {name}…', { name: names[g.turn] || '?' }) }[g.phase];
    hint.textContent = g.decided[me] === false ? `${t('You sat out this round.')} ${what}` : what;
  } else if (g.phase === 'decide') {
    hint.textContent = t('Play this round or sit out?');
    html = `<button class="act play" data-a="in">${esc(t('Go in'))}</button><button class="act pass" data-a="out">${esc(t('Sit out'))}</button>`;
  } else if (g.phase === 'exchange') {
    const n = selected.size;
    const max = Math.min(5, g.stock);
    hint.textContent = n > max ? t('Only {n} cards are left in the stock', { n: max }) : t('Pick the cards to swap (up to {n}), or keep them all', { n: max });
    if (n > max) hint.classList.add('bad');
    html = `${hasSeven() ? `<button class="act ghost seven${take7 ? ' on' : ''}" data-a="seven">${esc(t('Take the face-up {card} for my 7', { card: cardName(g.face) }))}</button>` : ''}
      <button class="act play" data-a="swap"${n > max ? ' disabled' : ''}>${esc(n ? t('Swap {n}', { n }) : t('Keep all'))}</button>`;
  } else {
    const c = [...selected][0];
    hint.textContent = c !== undefined ? t('Click the card again or press Play') : g.table.length ? t('Your turn – follow the rules of the trick') : t('Your turn – lead any card');
    html = `<button class="act play" data-a="card"${c === undefined ? ' disabled' : ''}>${esc(t('Play card'))}</button>`;
  }
  if ($('actions').dataset.html !== html) { $('actions').innerHTML = html; $('actions').dataset.html = html; }
  for (const b of $('actions').querySelectorAll('button')) if (pending) b.disabled = true;
}

$('actions').addEventListener('mousedown', (e) => e.preventDefault()); // buttons never keep the focus
$('actions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  doAction(b.dataset.a);
});
function doAction(a) {
  const g = view && view.game;
  if (!g || g.turn !== me || pending) return;
  if (a === 'in' || a === 'out') act({ in: a === 'in' });
  else if (a === 'seven') { take7 = !take7; selected.delete(g.trump); updateActions(); renderHand(); } else if (a === 'swap') act({ swap: [...selected], take7: take7 && hasSeven() });
  else if (a === 'card' && selected.size) act({ card: [...selected][0] });
}

$('hand').addEventListener('click', (e) => {
  const el = e.target.closest('.card');
  const g = view && view.game;
  if (!el || !g || g.turn !== me || g.done || pending) return;
  const c = Number(el.dataset.c);
  if (g.phase === 'exchange') {
    if (take7 && c === g.trump) { toast(t('This 7 goes for the face-up card')); return; }
    if (selected.has(c)) selected.delete(c); else selected.add(c);
    Sfx.play('cardSelect');
  } else if (g.phase === 'play') {
    if (!g.legal || !g.legal.includes(c)) { showError('You must follow the rules of the trick'); return; }
    if (selected.has(c)) { act({ card: c }); return; }
    selected = new Set([c]);
    Sfx.play('cardSelect');
  } else return;
  for (const x of $('hand').children) x.classList.toggle('sel', selected.has(Number(x.dataset.c)));
  layoutHand();
  updateActions();
});
document.addEventListener('keydown', (e) => {
  if (!started) return;
  if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
  if (e.repeat) return;
  if (e.key === 'Enter') { const b = $('actions').querySelector('.act.play:not(:disabled)'); if (b) doAction(b.dataset.a); } else if (e.key === 'Escape') { selected.clear(); renderHand(); updateActions(); }
});

// ------------------------------------------------------------------ effects
function animateDeal() {
  const center = { x: innerWidth / 2, y: innerHeight * 0.44 };
  [...$('hand').children].forEach((c, i) => {
    const r = c.getBoundingClientRect();
    c.animate([
      { transform: `translate(${center.x - r.left - r.width / 2}px, ${center.y - r.top - r.height / 2}px) rotateY(180deg) scale(.6)`, filter: 'brightness(.3)' },
      { transform: c.style.transform, filter: 'none' },
    ], { duration: 380, delay: i * 70, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards' });
  });
}
function bubble(id, text, cls = '') {
  const host = id === me ? $('meBar') : document.querySelector(`.seat[data-id="${CSS.escape(id)}"]`);
  if (!host) return;
  const b = document.createElement('span');
  b.className = `bubble ${cls}`;
  b.textContent = text;
  if (id === me) Object.assign(b.style, { left: '60px', top: '-34px' });
  host.append(b);
  setTimeout(() => b.remove(), 1800);
}
let toastTimer = null;
function toast(text, ms = 2600) {
  $('toast').textContent = text;
  $('toast').classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.add('hidden'), ms);
}
function showError(err) {
  const map = {
    'Not your turn': t('It is not your turn'),
    'You must follow the rules of the trick': t('Follow the suit with a higher card if you can, otherwise trump'),
    'Not enough cards left in the stock': t('Not enough cards left in the stock'),
    'You do not have those cards': t('You do not have those cards'),
  };
  toast(map[err] || err);
  $('hand').classList.remove('shake');
  void $('hand').offsetWidth;
  $('hand').classList.add('shake');
  Sfx.play('cardNo');
}

// ------------------------------------------------------------------ end of a round / the match
function standingsTable(v, last) {
  const ids = v.players.map((p) => p.id);
  const order = ids.slice().sort((a, b) => v.scores[a] - v.scores[b]);
  const net = v.over && v.over.settle ? v.over.settle.net : null;
  const change = (id) => {
    if (!last) return '';
    if (!(id in last.points)) return `<td class="muted">${esc(t('Sat out'))}</td><td>–</td>`;
    const p = last.points[id];
    return `<td>${last.tricks[id] || 0}</td><td class="${p > 0 ? 'plus' : 'win'}">${p > 0 ? `+${p} ${esc(t('MUUSHIG'))}` : p}</td>`;
  };
  return `<table class="res-table"><tr><th>${esc(t('Player'))}</th>${last ? `<th>${esc(t('Tricks'))}</th><th>${esc(t('This round'))}</th>` : ''}<th>${esc(t('Points'))}</th>${net && v.rate ? `<th>${esc(t('Money'))}</th>` : ''}</tr>
    ${order.map((id) => `<tr class="${id === me ? 'me' : ''}${v.gone.includes(id) ? ' out' : ''}"><td><span class="name">${avatarHtml(id)}${esc(names[id] || '?')}</span></td>
      ${change(id)}<td><b>${v.scores[id]}</b></td>${net && v.rate ? `<td class="${net[id] >= 0 ? 'money-pos' : 'money-neg'}">${net[id] >= 0 ? '+' : ''}${net[id].toLocaleString()}₮</td>` : ''}</tr>`).join('')}</table>`;
}
function roundOver(e) {
  const v = view;
  if (!v || v.over) return;
  if (e.points[me] > 0) { toast(t('Muushig! No trick this round: +5'), 3500); Sfx.play('lose'); } else if (e.points[me] < 0) Sfx.play('win');
  const last = v.history[v.history.length - 1];
  const r = $('results');
  r.innerHTML = `<h2>${esc(t('Round {n} is over', { n: v.round }))}</h2><p>${esc(t('Trumps were'))} ${suitIcon(last ? last.trump : 0)}</p>
    ${standingsTable(v, last)}
    <div class="res-next">${esc(t('The next round starts in a few seconds…'))}</div>
    ${isHost ? `<div class="res-btns"><button class="big-btn" id="btnNext">${esc(t('Deal now'))}</button></div>` : ''}`;
  r.classList.remove('hidden');
  if ($('btnNext')) $('btnNext').onclick = () => act({ next: 1 });
}
function matchOver(e) {
  const v = view;
  $('results').classList.add('hidden');
  const won = e.winners.includes(me);
  const who = e.winners.map((id) => names[id] || '?').join(', ');
  const settle = v.over && v.over.settle;
  const pays = settle && v.rate ? settle.pays.map((p) => `<div>${esc(names[p.from] || '?')} → <b>${esc(names[p.to] || '?')}</b>: ${p.points} × ${v.rate}₮ = <span class="tg">${p.amount.toLocaleString()}₮</span></div>`).join('') : '';
  $('modalCard').innerHTML = `<h2 style="color:var(--gold);margin:0 0 6px">${won ? esc(t('You won the match!')) : esc(t('{name} wins the match!', { name: who }))}</h2>
    <p style="color:var(--muted);margin:0 0 10px">${esc(e.reason === 'left' ? t('The other players left.') : t('Reached 0 points first.'))}</p>
    ${standingsTable(v, null)}
    ${pays ? `<div class="pays"><b>${esc(t('Who pays whom'))}</b>${pays}</div>` : ''}
    <div class="res-btns"><button class="big-btn" id="btnCloseMatch">${esc(t('Close'))}</button></div>`;
  $('modal').classList.remove('hidden');
  $('btnCloseMatch').onclick = () => window.close();
  EndFx.show({ outcome: won ? 'win' : 'lose', title: won ? t('You won!') : t('{name} wins!', { name: who }), detail: '', buttons: [{ label: t('See the results'), primary: true, action: () => EndFx.close() }] });
}

$('btnScores').onclick = () => {
  if (!view) return;
  $('modalCard').innerHTML = `<h2 style="color:var(--gold);margin:0 0 10px">${esc(t('Scores'))}</h2>${standingsTable(view, null)}
    <div class="pays">${view.history.slice().reverse().slice(0, 12).map((h) => `<div>${esc(t('Round {n} of Muushig', { n: h.round }))} ${suitIcon(h.trump)}: ${Object.entries(h.points).map(([id, p]) => `${esc(names[id] || '?')} ${p > 0 ? `+${p}` : p}`).join(', ')}</div>`).join('')}</div>
    <div class="res-btns"><button class="big-btn" id="btnCloseScores">${esc(t('Close'))}</button></div>`;
  $('modal').classList.remove('hidden');
  $('btnCloseScores').onclick = () => $('modal').classList.add('hidden');
};
$('btnLeave').onclick = () => {
  if (view && !view.over && !confirm(t('Leave the match? You cannot come back in.'))) return;
  window.close();
};
window.addEventListener('resize', () => { if (started) render(); });

// Turn timer ring, and the last trick fading.
setInterval(() => {
  if (!view || !view.game || !view.turnTime) return;
  const g = view.game;
  const now = Date.now() + clockSkew;
  const p = Math.max(0, 1 - (now - g.turnStart) / (view.turnTime * 1000));
  for (const r of document.querySelectorAll('.ring')) r.style.setProperty('--p', `${p * 100}%`);
  const secs = document.getElementById('mySecs');
  if (secs) {
    secs.textContent = Math.max(0, Math.ceil((view.turnTime * 1000 - (now - g.turnStart)) / 1000));
    secs.classList.toggle('low', p < 0.25);
  }
}, 200);
let lastTurn = null;
setInterval(() => {
  const g = view && view.game;
  if (g && !g.done && g.turn === me && lastTurn !== `${view.round}:${g.phase}:${g.turnStart}`) { lastTurn = `${view.round}:${g.phase}:${g.turnStart}`; Sfx.play('cardTurn'); }
}, 300);

// ------------------------------------------------------------------ start
async function init() {
  info = await api.warlockInfo(conv, gameId);
  if (!info) { window.close(); return; }
  t = (k, v) => I18N.translate(info.language, k, v);
  document.documentElement.lang = info.language;
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = t(e.dataset.t);
  document.title = t('Muushig');
  me = info.me;
  isHost = info.host === me;
  names[me] = info.myName;
  names[info.host] = info.hostName;
  loadAvatars([me, info.host]);
  if (isHost) players = [{ id: me, name: info.myName }];
  else {
    const join = () => { if (!started) toHost({ kind: 'mu-join', name: info.myName }); };
    join();
    const timer = setInterval(() => (started ? clearInterval(timer) : join()), 1500);
  }
  renderLobby();
  window.addEventListener('beforeunload', () => {
    if (isHost) toAll({ kind: 'mu-closed' });
    else toHost({ kind: 'mu-leave' });
  });
}

// For automated tests.
window.MU = { get players() { return players; }, get view() { return view; }, get match() { return match; }, get me() { return me; }, act };

init();
