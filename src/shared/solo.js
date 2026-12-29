'use strict';
// Rules of the five solo games (no drawing here, so tests can play them).
// Every game has: update(dt, input), score, over, and events (things that just
// happened, for sounds and sparks; the window empties the list).
// input: { left, right, up, down, action (just pressed), hold (kept pressed) }
(function (root) {
  const TAU = Math.PI * 2;
  const VIEW = { w: 960, h: 640 };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let x = Math.imul(a ^ (a >>> 15), 1 | a);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Base {
    constructor(seed) {
      this.rand = rng(seed ?? Math.floor(Math.random() * 2 ** 32));
      this.time = 0;
      this.score = 0;
      this.over = false;
      this.events = [];
    }

    emit(type, data) { if (this.events.length < 200) this.events.push({ type, ...data }); }
    range(a, b) { return a + this.rand() * (b - a); }
    int(a, b) { return Math.floor(this.range(a, b + 1)); }
    pick(list) { return list[Math.floor(this.rand() * list.length)]; }
    end(why) { if (!this.over) { this.over = true; this.why = why; this.emit('over'); } }
  }

  // ---------------------------------------------------------------- Safe cracker
  // A pointer sweeps round a safe dial. Stop it on the gold notch to set a
  // pin; all pins set opens the safe. The pointer turns back at every pin.
  const angDiff = (a, b) => { const d = (((a - b) % TAU) + TAU) % TAU; return d > Math.PI ? d - TAU : d; };
  class Lock extends Base {
    constructor(seed) {
      super(seed);
      this.left = 40;
      this.safe = 0;
      this.combo = 0;
      this.angle = -Math.PI / 2;
      this.dir = 1;
      this.nextSafe();
    }

    nextSafe() {
      this.safe++;
      this.pins = 3 + Math.min(5, Math.floor(this.safe / 2));
      this.set = 0;
      this.speed = Math.min(5.4, 1.8 + this.safe * 0.24);
      this.width = Math.max(0.17, 0.58 - this.safe * 0.036);
      this.opening = 0;
      this.placeNotches();
    }

    placeNotches() {
      const at = this.angle + this.dir * this.range(1.1, 4.6);
      this.notches = [{ kind: 'gold', a: at, w: this.width }];
      const free = (a) => this.notches.every((n) => Math.abs(angDiff(n.a, a)) > 0.75) && Math.abs(angDiff(a, this.angle)) > 0.5;
      const extra = (kind, w) => {
        for (let i = 0; i < 12; i++) {
          const a = this.range(0, TAU);
          if (free(a)) { this.notches.push({ kind, a, w }); return; }
        }
      };
      if (this.safe >= 2 && this.rand() < 0.28) extra('blue', this.width * 0.8);
      if (this.safe >= 4 && this.rand() < 0.55) extra('red', 0.4);
    }

    update(dt, input) {
      if (this.over) return;
      this.time += dt;
      if (this.opening > 0) {
        this.opening -= dt;
        if (this.opening <= 0) this.nextSafe();
        return;
      }
      this.left -= dt;
      if (this.left <= 0) { this.left = 0; this.end('time'); return; }
      this.angle += this.dir * this.speed * dt;
      if (input.action) this.press();
    }

    press() {
      const hit = this.notches.find((n) => Math.abs(angDiff(this.angle, n.a)) <= n.w / 2 + 0.02);
      if (hit && hit.kind === 'gold') {
        const perfect = Math.abs(angDiff(this.angle, hit.a)) < hit.w * 0.18;
        const pts = Math.round((perfect ? 100 : 50) * Math.min(3, 1 + this.combo * 0.1));
        this.combo++;
        this.score += pts;
        this.set++;
        this.emit('pin', { perfect, pts, a: this.angle });
        this.dir = -this.dir;
        if (this.set >= this.pins) {
          const bonus = 150 * this.safe;
          const extra = Math.max(3, 9 - this.safe * 0.5);
          this.score += bonus;
          this.left = Math.min(60, this.left + extra);
          this.opening = 0.9;
          this.emit('open', { bonus, extra });
        } else this.placeNotches();
      } else if (hit && hit.kind === 'blue') {
        this.left = Math.min(60, this.left + 3);
        this.notches = this.notches.filter((n) => n !== hit);
        this.emit('time', { a: this.angle });
      } else {
        const lost = hit ? 4 : 1.5;
        this.combo = 0;
        this.left = Math.max(0, this.left - lost);
        this.emit('miss', { lost, a: this.angle });
      }
    }
  }

  // ---------------------------------------------------------------- Pit climb
  // Jump from bench to bench out of a pit that is filling with water.
  // y grows upwards; the sides are joined (leave left, come in right).
  const CLIMB = { w: 520, jump: 840, gravity: 1550 };
  class Climb extends Base {
    constructor(seed) {
      super(seed);
      this.p = { x: CLIMB.w / 2, y: 40, vx: 0, vy: CLIMB.jump, face: 1, jet: 0, safe: 0 };
      this.cam = 0;
      this.top = 0;
      this.ore = 0;
      this.helmets = 2;
      this.water = -260;
      this.benches = [{ x: CLIMB.w / 2, y: 20, w: CLIMB.w, kind: 'rock' }];
      this.items = [];
      this.rocks = [];
      this.rockIn = 6;
      this.genY = 20;
      this.fill();
    }

    fill() {
      while (this.genY < this.cam + VIEW.h + 300) {
        const hard = Math.min(1, this.genY / 16000);
        this.genY += this.range(75 + hard * 45, 115 + hard * 75);
        const w = this.range(92 - hard * 30, 120 - hard * 38);
        const r = this.rand();
        const kind = r < 0.1 + hard * 0.2 ? 'loose' : r < 0.2 + hard * 0.42 ? 'belt' : r < 0.27 + hard * 0.42 ? 'spring' : 'rock';
        const b = { x: this.range(w / 2, CLIMB.w - w / 2), y: this.genY, w, kind, v: kind === 'belt' ? this.pick([-1, 1]) * this.range(50, 90 + hard * 80) : 0 };
        this.benches.push(b);
        const q = this.rand();
        if (q < 0.3) this.items.push({ kind: 'ore', x: b.x, y: b.y + 30, on: b });
        else if (q < 0.325) this.items.push({ kind: 'jet', x: b.x, y: b.y + 32, on: b });
        else if (q < 0.34) this.items.push({ kind: 'helmet', x: b.x, y: b.y + 30, on: b });
      }
    }

    update(dt, input) {
      if (this.over) return;
      this.time += dt;
      const p = this.p;
      const want = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      p.vx += clamp(want * 430 - p.vx, -2600 * dt, 2600 * dt);
      if (want) p.face = want;
      p.x = (p.x + p.vx * dt + CLIMB.w) % CLIMB.w;
      p.safe = Math.max(0, p.safe - dt);
      const y0 = p.y;
      if (p.jet > 0) { p.jet -= dt; p.vy = 1000; } else p.vy -= CLIMB.gravity * dt;
      p.y += p.vy * dt;
      for (const b of this.benches) {
        if (b.v) {
          b.x += b.v * dt;
          if ((b.x < b.w / 2 && b.v < 0) || (b.x > CLIMB.w - b.w / 2 && b.v > 0)) b.v = -b.v;
        }
        if (p.vy < 0 && !b.gone && y0 >= b.y && p.y <= b.y && Math.abs(p.x - b.x) < b.w / 2 + 11) {
          p.y = b.y;
          p.vy = b.kind === 'spring' ? 1330 : CLIMB.jump;
          if (b.kind === 'loose') b.gone = true;
          this.emit(b.kind === 'spring' ? 'spring' : b.kind === 'loose' ? 'crumble' : 'hop', { x: p.x, y: b.y });
        }
      }
      for (const it of this.items) {
        if (it.on) it.x = it.on.x;
        if (!it.taken && Math.abs(it.x - p.x) < 26 && Math.abs(it.y - (p.y + 20)) < 34) {
          it.taken = true;
          if (it.kind === 'ore') this.ore++;
          else if (it.kind === 'jet') p.jet = 1.5;
          else this.helmets = Math.min(3, this.helmets + 1);
          this.emit(it.kind, { x: it.x, y: it.y });
        }
      }
      // Loose rocks fall from the walls higher up.
      this.rockIn -= dt;
      if (this.rockIn <= 0 && this.top > 1500) {
        this.rockIn = Math.max(0.9, 3.6 - this.top / 9000) * this.range(0.7, 1.3);
        this.rocks.push({ x: this.range(20, CLIMB.w - 20), y: this.cam + VIEW.h + 60, vy: -this.range(180, 300), r: this.range(11, 18), a: 0 });
      }
      for (const r of this.rocks) {
        r.y += r.vy * dt;
        r.a += dt * 4;
        if (!p.safe && p.jet <= 0 && Math.hypot(r.x - p.x, r.y - (p.y + 20)) < r.r + 15) {
          r.y = -1e9;
          this.helmets--;
          p.safe = 1.2;
          p.vy = Math.min(p.vy, -120);
          this.emit('hit', { x: p.x, y: p.y });
          if (this.helmets <= 0) { this.end('rock'); return; }
        }
      }
      this.top = Math.max(this.top, p.y);
      this.cam = Math.max(this.cam, p.y - VIEW.h * 0.5);
      this.water = Math.max(this.water + Math.min(150, 26 + this.time * 0.95) * dt, this.cam - 150);
      this.score = Math.floor(this.top / 10) + this.ore * 20;
      this.benches = this.benches.filter((b) => !b.gone && b.y > this.cam - 80);
      this.items = this.items.filter((i) => !i.taken && i.y > this.cam - 80);
      this.rocks = this.rocks.filter((r) => r.y > this.cam - 60);
      this.fill();
      if (p.y < this.water - 6 || p.y < this.cam - 60) this.end('water');
    }
  }

  // ---------------------------------------------------------------- Drone run
  // Hold to climb, let go to sink. Props stand in the tunnel; the battery runs
  // down, so the drone has to pick up cells on the way.
  class Drone extends Base {
    constructor(seed) {
      super(seed);
      this.d = { x: 0, y: VIEW.h / 2, vy: 0, safe: 0 };
      this.speed = 235;
      this.battery = 100;
      this.shield = 0;
      this.gems = 0;
      this.phase = [this.range(0, TAU), this.range(0, TAU), this.range(0, TAU)];
      this.gates = [];
      this.items = [];
      this.nextGate = 700;
      this.lastY = VIEW.h / 2;
      this.fill();
    }

    // The tunnel's middle and half height at a distance.
    tunnel(x) {
      const grow = clamp((x - 300) / 9000, 0, 1);
      const mid = VIEW.h / 2 + (Math.sin(x / 510 + this.phase[0]) * 46 + Math.sin(x / 233 + this.phase[1]) * 20) * clamp(x / 1500, 0, 1);
      const half = 235 - grow * 45 + Math.sin(x / 147 + this.phase[2]) * 9;
      return { top: mid - half, bottom: mid + half };
    }

    fill() {
      while (this.nextGate < this.d.x + 1500) {
        const x = this.nextGate;
        const hard = clamp(x / 26000, 0, 1);
        const t = this.tunnel(x);
        const gap = 215 - hard * 78;
        const y = clamp(this.lastY + this.range(-150, 150), t.top + gap / 2 + 14, t.bottom - gap / 2 - 14);
        const sway = x > 7000 && this.rand() < 0.35 ? this.range(18, 34) : 0;
        this.gates.push({ x, y, gap, sway, ph: this.range(0, TAU), w: 46 });
        const step = this.range(330, 400) + this.speed * 0.25;
        this.lastY = y;
        const r = this.rand();
        const ix = x + step / 2;
        const it = this.tunnel(ix);
        const iy = clamp(y + this.range(-110, 110), it.top + 40, it.bottom - 40);
        this.count = (this.count || 0) + 1;
        if (this.count % 3 === 0) this.items.push({ kind: 'cell', x: ix, y: iy });
        else if (r < 0.06) this.items.push({ kind: 'shield', x: ix, y: iy });
        else if (r < 0.8) for (let i = -1; i <= 1; i++) this.items.push({ kind: 'gem', x: ix + i * 34, y: iy + Math.abs(i) * 10 });
        this.nextGate += step;
      }
    }

    gateY(g) { return g.y + (g.sway ? Math.sin(this.time * 1.7 + g.ph) * g.sway : 0); }

    crash(why) {
      if (this.d.safe > 0) return;
      if (this.shield > 0) {
        this.shield--;
        this.d.safe = 1.6;
        this.emit('shieldhit', { x: this.d.x, y: this.d.y });
      } else {
        this.emit('crash', { x: this.d.x, y: this.d.y });
        this.end(why);
      }
    }

    update(dt, input) {
      if (this.over) return;
      this.time += dt;
      const d = this.d;
      const up = input.hold && this.battery > 0;
      d.vy = clamp(d.vy + (up ? -1500 : 1150) * dt, -360, 400);
      d.y += d.vy * dt;
      this.speed = Math.min(470, 235 + d.x / 150);
      d.x += this.speed * dt;
      d.safe = Math.max(0, d.safe - dt);
      this.battery = Math.max(0, this.battery - (up ? 5.2 : 3.4) * dt);
      const t = this.tunnel(d.x);
      if (d.y < t.top + 13 || d.y > t.bottom - 13) {
        this.crash('wall');
        d.y = clamp(d.y, t.top + 14, t.bottom - 14);
        d.vy = 0;
      }
      for (const g of this.gates) {
        const y = this.gateY(g);
        if (Math.abs(g.x - d.x) < g.w / 2 + 17 && (d.y < y - g.gap / 2 + 10 || d.y > y + g.gap / 2 - 10)) this.crash('prop');
        if (!g.done && g.x < d.x - 40) { g.done = true; this.emit('gate'); }
      }
      for (const it of this.items) {
        if (it.taken || Math.hypot(it.x - d.x, it.y - d.y) > 32) continue;
        it.taken = true;
        if (it.kind === 'gem') this.gems++;
        else if (it.kind === 'cell') this.battery = Math.min(100, this.battery + 32);
        else this.shield = Math.min(2, this.shield + 1);
        this.emit(it.kind, { x: it.x, y: it.y });
      }
      this.score = Math.floor(d.x / 20) + this.gems * 10;
      this.gates = this.gates.filter((g) => g.x > d.x - 420);
      this.items = this.items.filter((i) => !i.taken && i.x > d.x - 420);
      this.fill();
    }
  }

  // ---------------------------------------------------------------- Blast crew
  // Break rock with timed charges, clear the level of pests, then find the lift.
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const PEST = { gas: { speed: 1.25, pts: 100 }, rat: { speed: 2.3, pts: 200 }, crab: { speed: 1.6, pts: 300, hp: 2 } };
  class Blast extends Base {
    constructor(seed) {
      super(seed);
      this.w = 17;
      this.h = 13;
      this.level = 0;
      this.lives = 3;
      this.kit = { charges: 1, range: 2, speed: 3.6 };
      this.nextLevel();
    }

    nextLevel() {
      this.level++;
      const { w, h } = this;
      this.grid = Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => (
        x === 0 || y === 0 || x === w - 1 || y === h - 1 || (x % 2 === 0 && y % 2 === 0) ? 'wall' : '')));
      const free = [];
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (!this.grid[y][x] && x + y > 4) free.push([x, y]);
      for (let i = free.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [free[i], free[j]] = [free[j], free[i]]; }
      const rocks = Math.min(80, 48 + this.level * 3);
      const rockCells = free.splice(0, rocks);
      for (const [x, y] of rockCells) this.grid[y][x] = 'rock';
      // What lies under the rocks: the lift, and a few useful things.
      this.hidden = new Map();
      this.hidden.set(rockCells[0].join(), 'lift');
      const loot = ['charge', 'range', this.pick(['boots', 'charge', 'range'])];
      if (this.level % 4 === 0) loot.push('life');
      loot.forEach((k, i) => this.hidden.set(rockCells[i + 1].join(), k));
      this.items = new Map();
      this.lift = null;
      this.pests = [];
      const far = free.filter(([x, y]) => x + y > 8);
      const n = Math.min(10, 2 + this.level);
      for (let i = 0; i < n; i++) {
        const [x, y] = far[i % far.length];
        const r = this.rand();
        this.addPest(this.level > 4 && r < 0.25 ? 'crab' : this.level > 1 && r < 0.55 ? 'rat' : 'gas', x, y);
      }
      this.charges = [];
      this.fire = new Map();
      this.left = 150;
      this.lateIn = 0;
      this.p = { x: 1, y: 1, dir: [0, 1], safe: 2, moving: false };
      this.pause = 1.2;
      this.emit('level', { level: this.level });
    }

    addPest(kind, x, y) {
      this.pests.push({ kind, x, y, dir: this.pick(DIRS), hp: PEST[kind].hp || 1, hurt: 0 });
    }

    chargeAt(x, y) { return this.charges.find((c) => c.x === x && c.y === y); }
    open(x, y, who) {
      if (this.grid[y][x]) return false;
      const c = this.chargeAt(x, y);
      return !c || (who === this.p && c.under);
    }

    // Moves along one axis; slides to the middle of the lane at corners.
    walk(who, [dx, dy], dist) {
      const main = dx ? 'x' : 'y';
      const side = dx ? 'y' : 'x';
      const s = dx || dy;
      const lane = Math.round(who[side]);
      const off = lane - who[side];
      const cell = Math.round(who[main]);
      const ok = dx ? this.open(cell + s, lane, who) : this.open(lane, cell + s, who);
      const room = (ok ? cell + s : cell) - who[main];
      if (room * s <= 1e-6) return false;
      if (Math.abs(off) > 1e-6) {
        const m = Math.min(Math.abs(off), dist);
        who[side] += Math.sign(off) * m;
        dist -= m;
      }
      who[main] += s * Math.min(dist, Math.abs(room));
      return true;
    }

    update(dt, input) {
      if (this.over) return;
      if (this.pause > 0) { this.pause -= dt; return; }
      this.time += dt;
      const p = this.p;
      p.safe = Math.max(0, p.safe - dt);
      const dir = input.left ? DIRS[1] : input.right ? DIRS[0] : input.up ? DIRS[3] : input.down ? DIRS[2] : null;
      p.moving = !!dir;
      if (dir) {
        p.dir = dir;
        const alt = (input.left || input.right) && (input.up || input.down) ? (input.up ? DIRS[3] : DIRS[2]) : null;
        if (!this.walk(p, dir, this.kit.speed * dt) && alt) { p.dir = alt; this.walk(p, alt, this.kit.speed * dt); }
      }
      const cx = Math.round(p.x);
      const cy = Math.round(p.y);
      if (input.action && this.charges.length < this.kit.charges && !this.chargeAt(cx, cy) && !this.grid[cy][cx]) {
        this.charges.push({ x: cx, y: cy, t: 2.2, under: true });
        this.emit('place', { x: cx, y: cy });
      }
      for (const c of this.charges) {
        c.t -= dt;
        if (c.under && (Math.abs(p.x - c.x) >= 0.8 || Math.abs(p.y - c.y) >= 0.8)) c.under = false;
      }
      while (this.charges.some((c) => c.t <= 0)) this.explode(this.charges.find((c) => c.t <= 0));
      for (const [k, f] of this.fire) { f.t -= dt; if (f.t <= 0) this.fire.delete(k); }
      this.movePests(dt);
      if (this.pests.length || !this.lift) {
        this.left -= dt;
        // Too slow: more gas seeps in.
        if (this.left <= 0) {
          this.left = 0;
          this.lateIn -= dt;
          if (this.lateIn <= 0 && this.pests.length < 14) { this.lateIn = 9; this.addPest('gas', this.w - 2, this.h - 2); this.emit('late'); }
        }
      }
      const key = `${cx},${cy}`;
      const item = this.items.get(key);
      if (item) {
        this.items.delete(key);
        this.score += 50;
        if (item === 'charge') this.kit.charges = Math.min(8, this.kit.charges + 1);
        else if (item === 'range') this.kit.range = Math.min(9, this.kit.range + 1);
        else if (item === 'boots') this.kit.speed = Math.min(6, this.kit.speed + 0.5);
        else this.lives = Math.min(5, this.lives + 1);
        this.emit('item', { kind: item, x: cx, y: cy });
      }
      const near = this.pests.some((e) => Math.hypot(e.x - p.x, e.y - p.y) < 0.62);
      if (!p.safe && (near || this.fire.has(key))) { this.die(); return; }
      if (this.lift && !this.pests.length && Math.hypot(this.lift.x - p.x, this.lift.y - p.y) < 0.35) {
        this.score += 300 + this.level * 50 + Math.floor(this.left) * 2;
        this.emit('lift');
        this.nextLevel();
      }
    }

    die() {
      this.lives--;
      this.emit('die', { x: this.p.x, y: this.p.y });
      if (this.lives <= 0) { this.end('dead'); return; }
      this.p = { x: 1, y: 1, dir: [0, 1], safe: 2.5, moving: false };
    }

    explode(c) {
      this.charges = this.charges.filter((o) => o !== c);
      const cells = [[c.x, c.y]];
      for (const [dx, dy] of DIRS) {
        for (let i = 1; i <= this.kit.range; i++) {
          const x = c.x + dx * i;
          const y = c.y + dy * i;
          if (this.grid[y][x] === 'wall') break;
          cells.push([x, y]);
          if (this.grid[y][x] === 'rock') {
            this.grid[y][x] = '';
            this.score += 10;
            this.emit('rock', { x, y });
            const what = this.hidden.get(`${x},${y}`);
            if (what === 'lift') this.lift = { x, y };
            else if (what) this.items.set(`${x},${y}`, what);
            break;
          }
          const other = this.chargeAt(x, y);
          if (other) { other.t = Math.min(other.t, 0.04); break; }
        }
      }
      let kills = 0;
      for (const [x, y] of cells) this.fire.set(`${x},${y}`, { x, y, t: 0.42 });
      for (const e of [...this.pests]) {
        if (e.hurt > 0 || !cells.some(([x, y]) => Math.abs(e.x - x) < 0.7 && Math.abs(e.y - y) < 0.7)) continue;
        e.hp--;
        e.hurt = 0.8;
        if (e.hp > 0) continue;
        kills++;
        this.score += PEST[e.kind].pts * kills;
        this.pests = this.pests.filter((o) => o !== e);
        this.emit('kill', { x: e.x, y: e.y, pts: PEST[e.kind].pts * kills, kind: e.kind });
      }
      this.emit('boom', { x: c.x, y: c.y });
    }

    movePests(dt) {
      for (const e of this.pests) {
        e.hurt = Math.max(0, e.hurt - dt);
        let dist = PEST[e.kind].speed * (1 + Math.min(0.5, this.level * 0.03)) * dt;
        for (let guard = 0; guard < 4 && dist > 1e-6; guard++) {
          // At the middle of a cell: choose where to go next.
          if (Math.abs(e.x - Math.round(e.x)) < 1e-6 && Math.abs(e.y - Math.round(e.y)) < 1e-6) {
            e.x = Math.round(e.x);
            e.y = Math.round(e.y);
            const ways = DIRS.filter(([dx, dy]) => this.open(e.x + dx, e.y + dy, e));
            if (!ways.length) break;
            const ahead = ways.find((d) => d === e.dir);
            if (e.kind === 'rat' && this.rand() < 0.55) {
              ways.sort((a, b) => Math.hypot(e.x + a[0] - this.p.x, e.y + a[1] - this.p.y) - Math.hypot(e.x + b[0] - this.p.x, e.y + b[1] - this.p.y));
              [e.dir] = ways;
            } else if (!ahead || this.rand() < 0.3) e.dir = this.pick(ways);
          }
          const [dx, dy] = e.dir;
          const main = dx ? 'x' : 'y';
          const s = dx || dy;
          const goal = s > 0 ? Math.floor(e[main] + 1e-6) + 1 : Math.ceil(e[main] - 1e-6) - 1;
          // A charge was put in its way: turn round.
          const [gx, gy] = dx ? [goal, Math.round(e.y)] : [Math.round(e.x), goal];
          if (!this.open(gx, gy, e)) { e.dir = DIRS.find(([a, b]) => a === -dx && b === -dy); if (Math.abs(e[main] - Math.round(e[main])) < 1e-6) break; continue; }
          const m = Math.min(dist, Math.abs(goal - e[main]));
          e[main] += s * m;
          if (Math.abs(goal - e[main]) < 1e-6) e[main] = goal;
          dist -= m;
        }
      }
    }
  }

  // ---------------------------------------------------------------- Night shift
  // Stay alive in the dark: the tools work by themselves, you only move and
  // choose an upgrade at every new level.
  const FOE = {
    rat: { hp: 10, speed: 92, dmg: 6, r: 12, xp: 1, pts: 10 },
    bat: { hp: 8, speed: 145, dmg: 5, r: 11, xp: 1, pts: 15 },
    ooze: { hp: 34, speed: 56, dmg: 9, r: 17, xp: 2, pts: 25 },
    golem: { hp: 130, speed: 46, dmg: 17, r: 24, xp: 6, pts: 80 },
    boss: { hp: 900, speed: 62, dmg: 26, r: 42, xp: 40, pts: 1000 },
  };
  const TOOLS = ['pick', 'drill', 'dynamite', 'cable', 'fan'];
  const GEAR = ['boots', 'helmet', 'magnet', 'battery', 'gloves'];
  const NIGHT = { size: 2600, max: 5 };
  class Night extends Base {
    constructor(seed) {
      super(seed);
      this.p = { x: 0, y: 0, hp: 100, max: 100, face: 0, hurt: 0, moving: false };
      this.level = 1;
      this.xp = 0;
      this.need = 6;
      this.kills = 0;
      this.points = 0;
      this.have = { pick: 1 };
      this.cd = { pick: 0.5, dynamite: 1, cable: 1 };
      this.foes = [];
      this.shots = [];
      this.bombs = [];
      this.gems = [];
      this.spawnIn = 0.6;
      this.bossAt = 100;
      this.choices = null;
      this.nextId = 1;
    }

    lv(k) { return this.have[k] || 0; }
    get power() { return 1 + this.lv('gloves') * 0.16; }
    get haste() { return 1 - this.lv('battery') * 0.09; }

    spawn(kind) {
      const f = FOE[kind];
      const a = this.range(0, TAU);
      const d = 620;
      const half = NIGHT.size / 2;
      const grow = (1 + this.time / 75) * 1.35 ** Math.max(0, (this.time - 240) / 60);
      this.foes.push({
        id: this.nextId++, kind, x: clamp(this.p.x + Math.cos(a) * d, -half, half), y: clamp(this.p.y + Math.sin(a) * d, -half, half),
        hp: f.hp * grow, max: f.hp * grow, hit: 0, drill: 0, kx: 0, ky: 0,
      });
    }

    harm(e, dmg, from) {
      if (e.hp <= 0) return;
      e.hp -= dmg * this.power;
      e.hit = 0.12;
      if (from) {
        const d = Math.hypot(e.x - from.x, e.y - from.y) || 1;
        const k = e.kind === 'boss' ? 15 : e.kind === 'golem' ? 40 : 130;
        e.kx = ((e.x - from.x) / d) * k;
        e.ky = ((e.y - from.y) / d) * k;
      }
      if (e.hp > 0) return;
      const f = FOE[e.kind];
      this.kills++;
      this.points += f.pts;
      this.gems.push({ x: e.x, y: e.y, xp: f.xp });
      this.emit('kill', { x: e.x, y: e.y, kind: e.kind });
    }

    nearest(n, max, from = this.p) {
      return this.foes.filter((e) => e.hp > 0).map((e) => [Math.hypot(e.x - from.x, e.y - from.y), e])
        .filter(([d]) => d < max).sort((a, b) => a[0] - b[0]).slice(0, n).map(([, e]) => e);
    }

    drills() {
      const n = this.lv('drill') ? 1 + this.lv('drill') : 0;
      const r = 78 + this.lv('drill') * 6;
      return Array.from({ length: n }, (_, i) => {
        const a = this.time * 3.1 + (i * TAU) / n;
        return { x: this.p.x + Math.cos(a) * r, y: this.p.y + Math.sin(a) * r, a };
      });
    }

    get fanRadius() { return this.lv('fan') ? 74 + this.lv('fan') * 15 : 0; }

    update(dt, input) {
      if (this.over || this.choices) return;
      this.time += dt;
      const p = this.p;
      const half = NIGHT.size / 2;
      let mx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      let my = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      p.moving = !!(mx || my);
      if (p.moving) {
        const l = Math.hypot(mx, my);
        mx /= l;
        my /= l;
        const v = 172 * (1 + this.lv('boots') * 0.1);
        p.x = clamp(p.x + mx * v * dt, -half, half);
        p.y = clamp(p.y + my * v * dt, -half, half);
        p.face = Math.atan2(my, mx);
      }
      p.hurt = Math.max(0, p.hurt - dt);
      this.spawning(dt);
      this.tools(dt);
      this.moveFoes(dt);
      this.collect(dt);
      this.foes = this.foes.filter((e) => e.hp > 0);
      this.score = this.points + Math.floor(this.time) * 5;
      if (p.hp <= 0) { p.hp = 0; this.end('dead'); }
    }

    spawning(dt) {
      this.spawnIn -= dt;
      if (this.spawnIn <= 0) {
        this.spawnIn = Math.max(0.16, 0.95 - this.time / 260);
        const n = 1 + Math.floor(this.time / 70);
        for (let i = 0; i < n && this.foes.length < 220; i++) {
          const r = this.rand();
          const m = this.time / 60;
          this.spawn(m > 2.5 && r < 0.12 ? 'golem' : m > 1.2 && r < 0.36 ? 'ooze' : m > 0.6 && r < 0.62 ? 'bat' : 'rat');
        }
      }
      if (this.time >= this.bossAt) { this.bossAt += 100; this.spawn('boss'); this.emit('boss'); }
    }

    tools(dt) {
      const p = this.p;
      for (const k of Object.keys(this.cd)) this.cd[k] -= dt;
      const pick = this.lv('pick');
      if (pick && this.cd.pick <= 0) {
        const aims = this.nearest(1 + Math.floor(pick / 2), 480);
        if (aims.length) {
          this.cd.pick = (0.95 - pick * 0.09) * this.haste;
          for (const e of aims) {
            const a = Math.atan2(e.y - p.y, e.x - p.x);
            this.shots.push({ x: p.x, y: p.y, vx: Math.cos(a) * 480, vy: Math.sin(a) * 480, t: 1.1, dmg: 11 + pick * 4, pierce: 1 + Math.floor(pick / 2), seen: new Set() });
          }
          this.emit('throw');
        }
      }
      const dyn = this.lv('dynamite');
      if (dyn && this.cd.dynamite <= 0) {
        const near = this.nearest(12, 330);
        if (near.length) {
          this.cd.dynamite = (3 - dyn * 0.28) * this.haste;
          const e = this.pick(near);
          this.bombs.push({ x0: p.x, y0: p.y, x: e.x, y: e.y, t: 0.65, r: 70 + dyn * 13, dmg: 24 + dyn * 13 });
        }
      }
      const cable = this.lv('cable');
      if (cable && this.cd.cable <= 0) {
        const path = [{ x: p.x, y: p.y }];
        const hit = new Set();
        let from = p;
        for (let i = 0; i < 2 + cable; i++) {
          const e = this.nearest(hit.size + 1, i ? 170 : 300, from).find((q) => !hit.has(q));
          if (!e) break;
          hit.add(e);
          path.push({ x: e.x, y: e.y });
          from = e;
        }
        if (hit.size) {
          this.cd.cable = (2 - cable * 0.16) * this.haste;
          for (const e of hit) this.harm(e, 13 + cable * 6);
          this.emit('zap', { path });
        }
      }
      for (const s of this.shots) {
        s.x += s.vx * dt;
        s.y += s.vy * dt;
        s.t -= dt;
        for (const e of this.foes) {
          if (s.t <= 0) break;
          if (e.hp <= 0 || s.seen.has(e.id) || Math.hypot(e.x - s.x, e.y - s.y) > FOE[e.kind].r + 10) continue;
          s.seen.add(e.id);
          this.harm(e, s.dmg, s);
          this.emit('hit', { x: e.x, y: e.y });
          if (s.seen.size >= s.pierce) s.t = 0;
        }
      }
      this.shots = this.shots.filter((s) => s.t > 0);
      for (const b of this.bombs) {
        b.t -= dt;
        if (b.t > 0) continue;
        for (const e of this.foes) if (Math.hypot(e.x - b.x, e.y - b.y) < b.r + FOE[e.kind].r) this.harm(e, b.dmg, b);
        this.emit('boom', { x: b.x, y: b.y, r: b.r });
      }
      this.bombs = this.bombs.filter((b) => b.t > 0);
      const drills = this.drills();
      const fan = this.fanRadius;
      for (const e of this.foes) {
        e.drill -= dt;
        if (e.drill > 0) continue;
        const r = FOE[e.kind].r;
        if (drills.some((d) => Math.hypot(e.x - d.x, e.y - d.y) < r + 14)) { e.drill = 0.35; this.harm(e, 9 + this.lv('drill') * 4, p); } else if (fan && Math.hypot(e.x - p.x, e.y - p.y) < fan + r) { e.drill = 0.35; this.harm(e, 2 + this.lv('fan') * 2); }
      }
    }

    moveFoes(dt) {
      const p = this.p;
      // Neighbours are looked up on a coarse grid, so big crowds stay cheap.
      const grid = new Map();
      for (const e of this.foes) {
        const k = `${Math.floor(e.x / 50)},${Math.floor(e.y / 50)}`;
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(e);
      }
      for (const e of this.foes) {
        if (e.hp <= 0) continue;
        const f = FOE[e.kind];
        const dx = p.x - e.x;
        const dy = p.y - e.y;
        const d = Math.hypot(dx, dy) || 1;
        let vx = (dx / d) * f.speed;
        let vy = (dy / d) * f.speed;
        const gx = Math.floor(e.x / 50);
        const gy = Math.floor(e.y / 50);
        for (let i = -1; i <= 1; i++) {
          for (let j = -1; j <= 1; j++) {
            for (const o of grid.get(`${gx + i},${gy + j}`) || []) {
              if (o === e) continue;
              const ox = e.x - o.x;
              const oy = e.y - o.y;
              const od = Math.hypot(ox, oy) || 1;
              const min = (f.r + FOE[o.kind].r) * 0.85;
              if (od < min) { vx += (ox / od) * (min - od) * 5; vy += (oy / od) * (min - od) * 5; }
            }
          }
        }
        e.x += (vx + e.kx) * dt;
        e.y += (vy + e.ky) * dt;
        e.kx *= Math.max(0, 1 - dt * 7);
        e.ky *= Math.max(0, 1 - dt * 7);
        e.hit = Math.max(0, e.hit - dt);
        if (d < f.r + 13 && p.hurt <= 0) {
          p.hp -= f.dmg * (1 + this.time / 300) * (1 - this.lv('helmet') * 0.07);
          p.hurt = 0.45;
          this.emit('hurt', { x: p.x, y: p.y });
        }
        // Left far behind: comes back in from another side.
        if (d > 950 && e.kind !== 'boss') { const a = this.range(0, TAU); e.x = p.x + Math.cos(a) * 640; e.y = p.y + Math.sin(a) * 640; }
      }
    }

    collect(dt) {
      const p = this.p;
      const reach = 62 + this.lv('magnet') * 34;
      for (const g of this.gems) {
        const d = Math.hypot(p.x - g.x, p.y - g.y) || 1;
        if (d < reach) g.pull = true;
        if (g.pull) { g.x += ((p.x - g.x) / d) * 430 * dt; g.y += ((p.y - g.y) / d) * 430 * dt; }
        if (d < 20) { g.taken = true; this.xp += g.xp; this.emit('xp'); }
      }
      this.gems = this.gems.filter((g) => !g.taken);
      if (this.gems.length > 400) this.gems.splice(0, this.gems.length - 400);
      if (this.xp >= this.need) {
        this.xp -= this.need;
        this.level++;
        this.need = Math.round(6 + this.level * 4.2 + this.level ** 1.55);
        this.offer();
      }
    }

    offer() {
      const pool = [...TOOLS, ...GEAR].filter((k) => this.lv(k) < NIGHT.max);
      const out = [];
      while (pool.length && out.length < 3) out.push(...pool.splice(Math.floor(this.rand() * pool.length), 1));
      if (out.length < 3 || this.p.hp < this.p.max * 0.4) out[Math.min(2, out.length)] = 'food';
      this.choices = out;
      this.emit('levelup');
    }

    choose(i) {
      const k = this.choices && this.choices[i];
      if (!k) return;
      this.choices = null;
      if (k === 'food') { this.p.hp = Math.min(this.p.max, this.p.hp + 45); return; }
      this.have[k] = this.lv(k) + 1;
      if (k === 'helmet') { this.p.max += 15; this.p.hp += 15; }
    }
  }

  const GAMES = { lock: Lock, climb: Climb, drone: Drone, blast: Blast, night: Night };
  const Solo = { GAMES, VIEW, CLIMB, FOE, PEST, NIGHT, TOOLS, GEAR, angDiff, rng };
  if (typeof module !== 'undefined' && module.exports) module.exports = Solo;
  else root.Solo = Solo;
}(typeof window !== 'undefined' ? window : globalThis));
