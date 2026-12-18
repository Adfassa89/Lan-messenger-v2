'use strict';
// Muushig (Муушиг), the Mongolian trick-taking game, as played here:
//  - 2 – 5 players, a 32-card pack: 7 8 9 10 J Q K A in each suit (A highest).
//  - Everyone starts at 15 points; the first to reach 0 wins the match.
//  - Each round: the dealer gives 5 cards to everyone; the next card is turned
//    face up and its suit is trumps (тамга). It stays face up at the bottom of
//    the stock (the last card anyone can draw).
//  - Going round clockwise from the dealer's left, everyone says whether they
//    play this round or sit out (sitting out changes nothing). With fewer than
//    two players in, the cards are dealt again by the next dealer.
//  - Then, in the same order, each player who is in may swap up to 5 cards
//    for cards from the stock while it lasts. The holder of the 7 of trumps
//    may first take the face-up card in exchange for it.
//  - Tricks: the player left of the dealer (the first one in) leads. Follow
//    suit with a higher card if you can, else any card of that suit; with none
//    of that suit you must trump (higher than a trump already played if you
//    can); only with neither may you play anything. Highest trump wins, else
//    the highest card of the suit led. The winner leads the next trick.
//  - After 5 tricks: minus 1 point per trick taken; a player who was in but
//    took no trick is "muushig": plus 5 points.
//  - Optional money: at the end each player pays every player below them the
//    difference in points times the rate.
//
// The PC that opened the table (the host) runs Match; the others only see
// their own cards.
(function init(root) {
  const SUITS = ['♦', '♣', '♥', '♠'];
  const RANKS = ['7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const rank = (c) => Math.floor(c / 4); // 0 = 7 … 7 = A
  const suit = (c) => c % 4;
  const name = (c) => `${RANKS[rank(c)]}${SUITS[suit(c)]}`;
  const HAND = 5;
  const MUUSHIG = 5; // points added for taking no trick

  // The cards a player may play now.
  function legal(hand, table, trump) {
    if (!table.length) return hand.slice();
    const led = suit(table[0].card);
    const top = (s) => Math.max(-1, ...table.filter((p) => suit(p.card) === s).map((p) => rank(p.card)));
    const follow = hand.filter((c) => suit(c) === led);
    if (follow.length) {
      // Once a trump has beaten the suit led, any card of that suit will do.
      if (led !== trump && top(trump) >= 0) return follow;
      const higher = follow.filter((c) => rank(c) > top(led));
      return higher.length ? higher : follow;
    }
    const trumps = hand.filter((c) => suit(c) === trump);
    if (trumps.length) {
      const higher = trumps.filter((c) => rank(c) > top(trump));
      return higher.length ? higher : trumps;
    }
    return hand.slice();
  }

  // Who takes the trick: the highest trump, else the highest card of the suit led.
  function trickWinner(table, trump) {
    let best = table[0];
    for (const p of table.slice(1)) {
      const a = suit(p.card);
      const b = suit(best.card);
      if (a === b ? rank(p.card) > rank(best.card) : a === trump) best = p;
    }
    return best.id;
  }

  // Points for a round: -1 per trick, +5 for none.
  const roundPoints = (tricks) => (tricks > 0 ? -tricks : MUUSHIG);

  // Who pays whom: everyone pays everyone below them (difference x rate).
  function settle(scores, rate) {
    const ids = Object.keys(scores);
    const pays = [];
    const net = Object.fromEntries(ids.map((id) => [id, 0]));
    for (const a of ids) {
      for (const b of ids) {
        const d = scores[a] - scores[b];
        if (d > 0 && rate > 0) {
          pays.push({ from: a, to: b, points: d, amount: d * rate });
          net[a] -= d * rate;
          net[b] += d * rate;
        }
      }
    }
    return { pays, net };
  }

  function mulberry(a) {
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Match {
    // players: [{ id, name }] in seat order (clockwise).
    // opts: { start (15), rate, turnTime (s, 0 = off), seed, now }
    constructor(players, opts = {}) {
      this.players = players.map((p) => ({ id: p.id, name: p.name }));
      this.start = Number(opts.start) || 15;
      this.rate = Number(opts.rate) || 0;
      this.turnTime = Number(opts.turnTime) || 0;
      this.rand = mulberry(opts.seed || 1);
      this.scores = Object.fromEntries(this.players.map((p) => [p.id, this.start]));
      this.muushigs = Object.fromEntries(this.players.map((p) => [p.id, 0])); // rounds with no trick
      this.gone = new Set();
      this.round = 0;
      this.dealer = null;
      this.history = []; // [{ round, trump, in: [ids], tricks: { id: n }, points: { id: n } }]
      this.over = null; // { winners: [ids], reason, settle }
      this.events = [];
      this.game = null;
    }

    fx(e) { this.events.push(e); }
    here() { return this.players.map((p) => p.id).filter((id) => !this.gone.has(id)); }

    // The next player clockwise after id among the given ids (in seat order).
    after(id, ids) {
      const all = this.players.map((p) => p.id);
      let i = all.indexOf(id);
      for (let k = 0; k < all.length; k++) {
        i = (i + 1) % all.length;
        if (ids.includes(all[i])) return all[i];
      }
      return null;
    }

    deal(now = Date.now()) {
      if (this.over) return;
      const seats = this.here();
      if (seats.length < 2) { this.finish(seats, 'left'); return; }
      this.round++;
      // The deal passes clockwise; the first dealer is drawn by lot.
      this.dealer = this.dealer ? this.after(this.dealer, seats) : seats[Math.floor(this.rand() * seats.length)];
      const deck = Array.from({ length: 32 }, (_, i) => i);
      for (let i = deck.length - 1; i > 0; i--) {
        const j = Math.floor(this.rand() * (i + 1));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      // Deal from the dealer's left, then turn up the next card.
      const order = [];
      let s = this.dealer;
      for (let k = 0; k < seats.length; k++) { s = this.after(s, seats); order.push(s); }
      const hands = {};
      order.forEach((id, i) => { hands[id] = deck.slice(i * HAND, i * HAND + HAND); });
      const face = deck[order.length * HAND];
      const stock = deck.slice(order.length * HAND + 1).concat(face); // the face-up card is drawn last
      this.game = {
        seats, order, hands, face, trump: suit(face), stock, phase: 'decide',
        decided: {}, swapped: {}, took7: null, turn: order[0], turnStart: now,
        table: [], lastTrick: null, tricks: Object.fromEntries(order.map((id) => [id, 0])), trickNo: 0, leader: null, done: false,
      };
      this.fx({ e: 'deal', round: this.round, dealer: this.dealer, face });
    }

    inPlayers() { const g = this.game; return g.order.filter((id) => g.decided[id] === true && !this.gone.has(id)); }

    // One action from a player: { in: true|false } | { swap: [cards], take7: bool } | { card }.
    act(id, a, now = Date.now()) {
      const g = this.game;
      if (!g || g.done || this.over || g.turn !== id) return { error: 'Not your turn' };
      if (g.phase === 'decide') {
        g.decided[id] = !!a.in;
        this.fx({ e: a.in ? 'in' : 'out', id });
        const next = g.order.find((s) => !(s in g.decided) && !this.gone.has(s));
        if (next) return this.turnTo(next, now);
        const ins = this.inPlayers();
        if (ins.length < 2) {
          this.fx({ e: 'redeal' });
          g.done = true;
          g.redeal = true;
          return { ok: true };
        }
        g.phase = 'exchange';
        return this.turnTo(ins[0], now);
      }
      if (g.phase === 'exchange') {
        const hand = g.hands[id];
        const swap = Array.isArray(a.swap) ? [...new Set(a.swap.map(Number))] : [];
        let took7 = false;
        if (a.take7) {
          const seven = g.trump; // rank 0 (the 7) of the trump suit is card 0 * 4 + trump
          if (!hand.includes(seven)) return { error: 'You do not have the 7 of trumps' };
          if (g.stock[g.stock.length - 1] !== g.face || g.face === seven) return { error: 'The face-up card is no longer there' };
          if (swap.includes(seven)) return { error: 'You do not have those cards' };
          took7 = true;
        }
        if (swap.length > HAND || !swap.every((c) => hand.includes(c))) return { error: 'You do not have those cards' };
        if (swap.length > g.stock.length) return { error: 'Not enough cards left in the stock' };
        if (took7) {
          g.hands[id] = hand.map((c) => (c === g.trump ? g.face : c));
          g.stock[g.stock.length - 1] = g.trump;
          g.face = g.trump;
          g.took7 = id;
        }
        const n = swap.length;
        const drawn = g.stock.splice(0, n);
        g.hands[id] = g.hands[id].filter((c) => !swap.includes(c)).concat(drawn);
        g.swapped[id] = n;
        this.fx({ e: 'swap', id, n, took7 });
        const ins = this.inPlayers();
        const next = ins.find((s) => !(s in g.swapped));
        if (next) return this.turnTo(next, now);
        g.phase = 'play';
        g.leader = ins[0];
        this.fx({ e: 'play' });
        return this.turnTo(ins[0], now);
      }
      // Tricks.
      const c = Number(a.card);
      if (!g.hands[id].includes(c)) return { error: 'You do not have those cards' };
      if (!legal(g.hands[id], g.table, g.trump).includes(c)) return { error: 'You must follow the rules of the trick' };
      g.hands[id] = g.hands[id].filter((x) => x !== c);
      g.table.push({ id, card: c });
      this.fx({ e: 'card', id, card: c });
      const ins = this.inPlayers();
      if (g.table.length < ins.length) return this.turnTo(this.after(id, ins), now);
      return this.closeTrick(now);
    }

    turnTo(id, now) {
      this.game.turn = id;
      this.game.turnStart = now;
      return { ok: true };
    }

    closeTrick(now) {
      const g = this.game;
      const win = trickWinner(g.table, g.trump);
      g.tricks[win]++;
      g.trickNo++;
      g.lastTrick = { cards: g.table, winner: win };
      g.table = [];
      this.fx({ e: 'trick', id: win, n: g.trickNo });
      const ins = this.inPlayers();
      if (g.trickNo >= HAND || ins.some((s) => !g.hands[s].length)) return this.endRound(now);
      return this.turnTo(win, now);
    }

    endRound(now) {
      const g = this.game;
      g.done = true;
      g.turn = null;
      const points = {};
      for (const id of g.order) {
        if (g.decided[id] !== true || this.gone.has(id)) continue;
        points[id] = roundPoints(g.tricks[id]);
        this.scores[id] += points[id];
        if (g.tricks[id] === 0) this.muushigs[id]++;
      }
      this.history.push({ round: this.round, trump: g.trump, in: Object.keys(points), tricks: { ...g.tricks }, points });
      this.fx({ e: 'roundOver', points, tricks: { ...g.tricks } });
      void now;
      const done = this.here().filter((id) => this.scores[id] <= 0);
      if (done.length) {
        // Lowest score wins; then more tricks this round; still tied: they share the win.
        const best = Math.min(...done.map((id) => this.scores[id]));
        let w = done.filter((id) => this.scores[id] === best);
        const most = Math.max(...w.map((id) => g.tricks[id] || 0));
        w = w.filter((id) => (g.tricks[id] || 0) === most);
        this.finish(w, 'zero');
      }
      return { ok: true };
    }

    finish(winners, reason) {
      if (this.over) return;
      this.over = { winners, reason, settle: settle(Object.fromEntries(this.players.map((p) => [p.id, this.scores[p.id]])), this.rate) };
      this.fx({ e: 'matchOver', winners, reason });
    }

    // Called regularly by the host: when the turn time runs out, sit out /
    // keep the cards / play the lowest card allowed.
    tick(now = Date.now()) {
      const g = this.game;
      if (!g || g.done || this.over || !this.turnTime || !g.turn) return;
      if (now - g.turnStart < this.turnTime * 1000) return;
      const id = g.turn;
      if (g.phase === 'decide') this.act(id, { in: false }, now);
      else if (g.phase === 'exchange') this.act(id, { swap: [] }, now);
      else {
        const ok = legal(g.hands[id], g.table, g.trump).sort((a, b) => rank(a) - rank(b));
        this.act(id, { card: ok[0] }, now);
      }
      this.fx({ e: 'timeout', id });
    }

    leave(id, now = Date.now()) {
      if (this.gone.has(id)) return;
      this.gone.add(id);
      this.fx({ e: 'left', id });
      const g = this.game;
      if (g && !g.done && g.order.includes(id)) {
        if (g.phase === 'decide') {
          if (g.turn === id) {
            const next = g.order.find((s) => !(s in g.decided) && !this.gone.has(s));
            if (next) this.turnTo(next, now);
            else this.act(id, { in: false }, now); // closes the decisions as if they sat out
          }
        } else if (g.decided[id] === true) {
          g.table = g.table.filter((p) => p.id !== id);
          const ins = this.inPlayers();
          if (ins.length < 2) this.endRound(now);
          else if (g.phase === 'exchange' && g.turn === id) {
            const next = ins.find((s) => !(s in g.swapped));
            if (next) this.turnTo(next, now);
            else { g.phase = 'play'; g.leader = ins[0]; this.fx({ e: 'play' }); this.turnTo(ins[0], now); }
          } else if (g.phase === 'play') {
            if (g.table.length && g.table.length >= ins.length) this.closeTrick(now);
            else if (g.turn === id) this.turnTo(g.table.length ? this.after(id, ins) : (ins.includes(g.leader) ? g.leader : ins[0]), now);
          }
        }
      }
      const left = this.here();
      if (left.length < 2 && !this.over) this.finish(left, 'left');
    }

    // What one player may see: their own cards and what is on the table.
    view(forId, now = Date.now()) {
      const g = this.game;
      const v = {
        round: this.round, start: this.start, rate: this.rate, turnTime: this.turnTime, now,
        scores: this.scores, muushigs: this.muushigs, gone: [...this.gone], dealer: this.dealer,
        history: this.history.slice(-30), over: this.over, players: this.players,
      };
      if (g) {
        const ins = g.phase === 'decide' ? [] : this.inPlayers();
        v.game = {
          phase: g.phase, order: g.order, turn: g.turn, turnStart: g.turnStart, done: g.done, redeal: !!g.redeal,
          trump: g.trump, face: g.stock.length && g.stock[g.stock.length - 1] === g.face ? g.face : null, stock: g.stock.length,
          decided: g.decided, swapped: g.swapped, took7: g.took7, ins,
          table: g.table, lastTrick: g.lastTrick, tricks: g.tricks, trickNo: g.trickNo,
          counts: Object.fromEntries(g.order.map((id) => [id, g.hands[id].length])),
          hand: g.hands[forId] ? [...g.hands[forId]] : null,
          legal: g.phase === 'play' && g.turn === forId && !g.done ? legal(g.hands[forId], g.table, g.trump) : null,
        };
      }
      return v;
    }

    takeEvents() {
      const e = this.events;
      this.events = [];
      return e;
    }
  }

  const Muushig = { Match, legal, trickWinner, roundPoints, settle, rank, suit, name, RANKS, SUITS, HAND, MUUSHIG };
  if (typeof module !== 'undefined' && module.exports) module.exports = Muushig;
  else root.Muushig = Muushig;
}(typeof window !== 'undefined' ? window : globalThis));
