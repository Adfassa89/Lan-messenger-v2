'use strict';
// The shared high-score ranking of the solo games.
// Every PC keeps the same small list: each person's best score per game and
// month. PCs send new records to each other and compare a short checksum now
// and then, so a PC that was off catches up later. No server is needed.
(function (root) {
  const GAMES = ['lock', 'climb', 'drone', 'blast', 'night'];
  const MAX_SCORE = 100000000;
  const MAX_LIST = 5000;
  const DAY = 86400000;

  const monthOf = (ts) => {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const prevMonth = (m) => {
    const [y, mm] = m.split('-').map(Number);
    return mm === 1 ? `${y - 1}-12` : `${y}-${String(mm - 1).padStart(2, '0')}`;
  };

  // A record from another PC, checked field by field; null if it makes no sense.
  function clean(r, now = Date.now()) {
    if (!r || typeof r !== 'object' || !GAMES.includes(r.g)) return null;
    if (typeof r.p !== 'string' || !/^[\w-]{1,64}$/.test(r.p)) return null;
    if (!Number.isInteger(r.s) || r.s <= 0 || r.s > MAX_SCORE) return null;
    if (!Number.isFinite(r.t) || r.t < 1.7e12 || r.t > now + DAY) return null;
    if (typeof r.m !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(r.m)) return null;
    // The month is the player's own local month: within a day of the time.
    if (![monthOf(r.t - DAY), monthOf(r.t), monthOf(r.t + DAY)].includes(r.m)) return null;
    return { g: r.g, p: r.p, n: String(r.n || '').slice(0, 60), s: r.s, t: Math.floor(r.t), m: r.m };
  }

  const keyOf = (r) => `${r.g}|${r.p}|${r.m}`;
  // Higher score first; the one who reached it earlier wins a tie.
  const better = (a, b) => a.s > b.s || (a.s === b.s && a.t < b.t);
  const order = (a, b) => b.s - a.s || a.t - b.t || (a.p < b.p ? -1 : 1);

  class Scores {
    constructor(list = []) {
      this.map = new Map();
      this.merge(list);
    }

    // Adds records; returns the ones that were new or better.
    merge(list, now = Date.now()) {
      const added = [];
      for (const raw of (Array.isArray(list) ? list : []).slice(0, MAX_LIST)) {
        const r = clean(raw, now);
        if (!r) continue;
        const old = this.map.get(keyOf(r));
        if (old && !better(r, old)) continue;
        this.map.set(keyOf(r), r);
        added.push(r);
      }
      if (added.length) { this._prune(now); this._hash = null; }
      return added.filter((r) => this.map.get(keyOf(r)) === r);
    }

    // Keeps this month, last month (for its champion) and everyone's best ever.
    _prune(now) {
      const month = monthOf(now);
      const keep = [prevMonth(month), month, monthOf(now + DAY)];
      const best = this._best();
      for (const [k, r] of this.map) if (!keep.includes(r.m) && best.get(`${r.g}|${r.p}`) !== r) this.map.delete(k);
    }

    _best() {
      const best = new Map();
      for (const r of this.map.values()) {
        const k = `${r.g}|${r.p}`;
        const b = best.get(k);
        if (!b || better(r, b)) best.set(k, r);
      }
      return best;
    }

    add(g, p, n, s, now = Date.now()) {
      const [r] = this.merge([{ g, p, n, s, t: now, m: monthOf(now) }], now);
      return r || null;
    }

    // The ranking of one game: a month ('YYYY-MM'), or all time.
    ranking(g, month = null) {
      const rows = month ? [...this.map.values()].filter((r) => r.g === g && r.m === month) : [...this._best().values()].filter((r) => r.g === g);
      return rows.sort(order);
    }

    list() { return [...this.map.values()]; }

    // A short checksum: the same on every PC that has the same records.
    hash() {
      if (this._hash == null) {
        let h = 2166136261;
        for (const s of this.list().map((r) => `${keyOf(r)}|${r.s}|${r.t}`).sort()) {
          for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
        }
        this._hash = this.map.size ? (h >>> 0).toString(36) : '';
      }
      return this._hash;
    }
  }

  const api = { Scores, GAMES, clean, monthOf, prevMonth, MAX_SCORE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ScoresLib = api;
}(typeof window !== 'undefined' ? window : globalThis));
