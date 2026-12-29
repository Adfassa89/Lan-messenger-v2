'use strict';
/* global Solo */
// Draws the solo games on a 960 × 640 canvas. All pictures are drawn here with
// shapes: a mine at night, lit by lamps.
const SoloDraw = (() => {
  const { VIEW, CLIMB, FOE, NIGHT } = Solo;
  const TAU = Math.PI * 2;
  const W = VIEW.w;
  const H = VIEW.h;
  const AMBER = '#ffb02e';
  const TEAL = '#35d0ba';
  const RED = '#ff5b45';
  const FONT = '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif';

  const noise = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
  const fill = (g, c) => { g.fillStyle = c; g.fill(); };
  function circle(g, x, y, r, c) { g.beginPath(); g.arc(x, y, r, 0, TAU); fill(g, c); }
  function box(g, x, y, w, h, r, c) { g.beginPath(); g.roundRect(x, y, w, h, r); fill(g, c); }
  function poly(g, pts, c) { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); fill(g, c); }
  function glow(g, x, y, r, rgb, a) {
    const q = g.createRadialGradient(x, y, 0, x, y, r);
    q.addColorStop(0, `rgba(${rgb},${a})`);
    q.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = q;
    g.fillRect(x - r, y - r, r * 2, r * 2);
  }
  function text(g, s, x, y, size, color, align = 'center', weight = 700) {
    g.font = `${weight} ${size}px ${FONT}`;
    g.textAlign = align;
    g.textBaseline = 'middle';
    g.fillStyle = color;
    g.fillText(s, x, y);
  }
  function tag(g, s, x, y, color = '#fff', align = 'left') {
    g.font = `700 17px ${FONT}`;
    const w = g.measureText(s).width + 24;
    const x0 = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
    box(g, x0, y, w, 32, 10, 'rgba(12,9,7,.72)');
    text(g, s, x0 + w / 2, y + 17, 17, color);
  }
  const cache = new Map();
  function sheet(name, w, h, draw) {
    if (!cache.has(name)) {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      draw(c.getContext('2d'));
      cache.set(name, c);
    }
    return cache.get(name);
  }
  // A lump of rock with lighter upper faces.
  function lump(g, x, y, r, seed, dark, light) {
    const pts = Array.from({ length: 8 }, (_, i) => {
      const a = (i / 8) * TAU + 0.2;
      const q = r * (0.8 + noise(seed + i) * 0.3);
      return [x + Math.cos(a) * q, y + Math.sin(a) * q];
    });
    poly(g, pts, dark);
    poly(g, pts.map(([a, b]) => [x + (a - x) * 0.72 - r * 0.1, y + (b - y) * 0.62 - r * 0.16]), light);
  }
  function crystal(g, x, y, r, c = TEAL, light = '#b4fff2') {
    poly(g, [[x, y - r], [x + r * 0.7, y - r * 0.2], [x, y + r], [x - r * 0.7, y - r * 0.2]], c);
    poly(g, [[x, y - r], [x + r * 0.1, y - r * 0.2], [x, y + r], [x - r * 0.7, y - r * 0.2]], light);
  }
  function dynamite(g, x, y, s, lit) {
    for (const i of [-1, 0, 1]) box(g, x + i * 7 * s - 3.4 * s, y - 11 * s, 6.8 * s, 24 * s, 2 * s, i ? '#b93328' : '#e04a38');
    box(g, x - 12 * s, y - 2 * s, 24 * s, 5 * s, 1, '#3a2a1c');
    g.strokeStyle = '#d9c7a0';
    g.lineWidth = 1.8 * s;
    g.beginPath();
    g.moveTo(x, y - 11 * s);
    g.quadraticCurveTo(x + 2 * s, y - 19 * s, x + 8 * s, y - 19 * s);
    g.stroke();
    if (lit) { glow(g, x + 8 * s, y - 19 * s, 14 * s, '255,190,70', 0.9); circle(g, x + 8 * s, y - 19 * s, 2.6 * s, '#fff3c4'); }
  }

  // The miner of all the games: orange overalls, white helmet with a lamp.
  // (x, y) is between the feet; `step` swings the legs.
  function miner(g, x, y, { s = 1, face = 1, step = 0, air = false, alpha = 1 } = {}) {
    g.save();
    g.globalAlpha *= alpha;
    g.translate(x, y);
    g.scale(s * face, s);
    const k = Math.sin(step) * 5;
    g.lineCap = 'round';
    g.strokeStyle = '#2f3b4d';
    g.lineWidth = 7;
    g.beginPath();
    g.moveTo(-4, -14); g.lineTo(air ? -8 : -4 - k, air ? -5 : -4);
    g.moveTo(4, -14); g.lineTo(air ? 7 : 4 + k, air ? -8 : -4);
    g.stroke();
    box(g, -8 - (air ? 4 : k), air ? -5 : -5, 10, 5, 2, '#1b1511');
    box(g, 1 + (air ? 3 : k), air ? -8 : -5, 10, 5, 2, '#1b1511');
    box(g, -10, -31, 20, 19, 6, '#e8761f');
    box(g, -10, -24, 20, 3.4, 0, '#ffe08a');
    g.strokeStyle = '#c95f14';
    g.lineWidth = 6;
    g.beginPath();
    g.moveTo(-6, -27);
    if (air) g.lineTo(-14, -36); else g.lineTo(-11 + k * 0.7, -18);
    g.moveTo(6, -27);
    if (air) g.lineTo(15, -35); else g.lineTo(12 - k * 0.7, -18);
    g.stroke();
    circle(g, 1, -38, 8.5, '#e9b68c');
    circle(g, 5, -38, 1.4, '#2a1b12');
    g.beginPath();
    g.arc(0, -40, 10.5, Math.PI, TAU);
    fill(g, '#f7f3ea');
    box(g, -11, -41.5, 25, 3.6, 1.8, '#d8d1c2');
    circle(g, 9, -45, 3.6, '#fff6cf');
    g.restore();
  }
  const helmetIcon = (g, x, y, on = true) => {
    g.save();
    g.globalAlpha *= on ? 1 : 0.22;
    g.beginPath(); g.arc(x, y, 10, Math.PI, TAU); fill(g, '#f7f3ea');
    box(g, x - 13, y - 1, 26, 4, 2, '#d8d1c2');
    circle(g, x, y - 6, 3, AMBER);
    g.restore();
  };

  function rockWall(name, base, a, b, seed) {
    return sheet(name, W, H, (g) => {
      g.fillStyle = base;
      g.fillRect(0, 0, W, H);
      for (let i = 0; i < 90; i++) {
        const x = noise(seed + i) * W;
        const y = noise(seed + i + 300) * H;
        g.globalAlpha = 0.5;
        lump(g, x, y, 26 + noise(i + seed + 7) * 60, i * 9 + seed, a, b);
      }
    });
  }

  // ---------------------------------------------------------------- safe cracker
  function lock(g, s, t, vis) {
    g.drawImage(rockWall('vault', '#17120f', '#1f1814', '#261d17', 3), 0, 0);
    glow(g, W / 2, 40, 520, '255,176,46', 0.16);
    // The safe
    const cx = W / 2;
    const cy = H / 2 + 14;
    const open = s.opening > 0 ? Math.min(1, (0.9 - s.opening) * 3) : 0;
    box(g, cx - 296, cy - 278, 592, 556, 26, '#120d0a');
    box(g, cx - 288, cy - 270, 576, 536, 22, '#3b4650');
    box(g, cx - 270, cy - 252, 540, 500, 16, '#2b343c');
    if (open) glow(g, cx, cy, 330, '255,200,90', 0.5 * open);
    for (const [x, y] of [[-250, -232], [250, -232], [-250, 228], [250, 228]]) { circle(g, cx + x, cy + y, 9, '#56646f'); circle(g, cx + x - 2, cy + y - 2, 4, '#8b9aa5'); }
    for (const y of [-120, 120]) { box(g, cx + 279, cy + y - 34, 20, 68, 5, '#56646f'); }
    // The ring
    const R = 190;
    circle(g, cx, cy, R + 40, '#161b20');
    g.lineWidth = 42;
    g.strokeStyle = '#46535e';
    g.beginPath(); g.arc(cx, cy, R, 0, TAU); g.stroke();
    g.lineWidth = 2;
    g.strokeStyle = 'rgba(255,255,255,.22)';
    g.beginPath();
    for (let i = 0; i < 60; i++) {
      const a = (i / 60) * TAU;
      const r0 = i % 5 ? R + 13 : R + 6;
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (R + 20), cy + Math.sin(a) * (R + 20));
    }
    g.stroke();
    const COLOR = { gold: AMBER, blue: '#49b6ff', red: '#c23a2c' };
    if (!open) {
      for (const n of s.notches) {
        g.lineWidth = 38;
        g.strokeStyle = COLOR[n.kind];
        g.globalAlpha = 0.86 + Math.sin(t * 6) * 0.14;
        g.beginPath(); g.arc(cx, cy, R, n.a - n.w / 2, n.a + n.w / 2); g.stroke();
        g.globalAlpha = 1;
        if (n.kind === 'gold') {
          g.strokeStyle = '#fff1c9';
          g.beginPath(); g.arc(cx, cy, R, n.a - n.w * 0.18, n.a + n.w * 0.18); g.stroke();
        } else text(g, n.kind === 'blue' ? '+3' : '!', cx + Math.cos(n.a) * R, cy + Math.sin(n.a) * R, 17, '#fff', 'center', 800);
      }
    }
    // The knob and the pointer
    const px = Math.cos(s.angle);
    const py = Math.sin(s.angle);
    circle(g, cx, cy, 146, '#1b2126');
    circle(g, cx, cy, 138, '#59666f');
    g.save();
    g.translate(cx, cy);
    g.rotate(s.angle);
    for (let i = 0; i < 24; i++) { g.rotate(TAU / 24); box(g, 126, -4, 12, 8, 3, '#38434b'); }
    g.restore();
    circle(g, cx, cy, 112, '#353f47');
    g.strokeStyle = vis.miss > 0 ? RED : '#fff';
    g.lineCap = 'round';
    g.lineWidth = 7;
    g.beginPath(); g.moveTo(cx + px * 118, cy + py * 118); g.lineTo(cx + px * (R + 24), cy + py * (R + 24)); g.stroke();
    circle(g, cx + px * 118, cy + py * 118, 9, vis.miss > 0 ? RED : '#fff');
    text(g, String(Math.ceil(s.left)), cx, cy - 14, 76, s.left < 8 ? RED : '#fff', 'center', 800);
    // Pins to set
    const n = s.pins;
    for (let i = 0; i < n; i++) circle(g, cx + (i - (n - 1) / 2) * 20, cy + 52, 7, i < s.set ? AMBER : '#1b2126');
    tag(g, vis.t('Safe {n}', { n: s.safe }), 20, 70);
    if (s.combo > 1) tag(g, `× ${s.combo}`, 20, 110, AMBER);
  }

  // ---------------------------------------------------------------- pit climb
  function climb(g, s, t, vis) {
    const x0 = (W - CLIMB.w) / 2;
    const sy = (y) => H - (y - s.cam);
    const height = Math.min(1, s.cam / 26000);
    const sky = g.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, `rgb(${22 + height * 26},${24 + height * 44},${40 + height * 70})`);
    sky.addColorStop(1, `rgb(${44 + height * 60},${32 + height * 40},${30 + height * 30})`);
    g.fillStyle = sky;
    g.fillRect(0, 0, W, H);
    // Terraces of the far pit wall, moving slowly.
    for (let layer = 0; layer < 2; layer++) {
      const k = 0.18 + layer * 0.17;
      const gap = 150;
      const off = (s.cam * k) % gap;
      const first = Math.floor((s.cam * k) / gap);
      for (let i = -1; i < 6; i++) {
        const y = H - i * gap + off;
        const id = first + i + layer * 50;
        g.fillStyle = layer ? 'rgba(20,14,12,.55)' : 'rgba(30,22,20,.45)';
        g.beginPath();
        g.moveTo(0, y);
        for (let x = 0; x <= W; x += 60) g.lineTo(x, y - 34 - noise(id * 13 + x) * 26);
        g.lineTo(W, y + 62);
        g.lineTo(0, y + 62);
        fill(g, g.fillStyle);
      }
    }
    // The side walls
    for (const side of [0, 1]) {
      g.beginPath();
      const edge = side ? x0 + CLIMB.w : x0;
      g.moveTo(side ? W : 0, 0);
      const from = Math.floor(s.cam / 40) * 40;
      for (let y = from + H + 80; y >= from - 40; y -= 40) g.lineTo(edge + (side ? 1 : -1) * (4 + noise(y + side * 7) * 24), sy(y));
      g.lineTo(side ? W : 0, H);
      fill(g, '#1a1310');
    }
    g.save();
    g.beginPath(); g.rect(x0, 0, CLIMB.w, H); g.clip();
    g.translate(x0, 0);
    for (const b of s.benches) {
      const y = sy(b.y);
      const l = b.x - b.w / 2;
      if (b.kind === 'belt') {
        box(g, l, y, b.w, 15, 7, '#20262b');
        box(g, l + 2, y - 1, b.w - 4, 5, 2, '#59666f');
        for (let i = 0; i < 3; i++) circle(g, l + 9 + (i * (b.w - 18)) / 2, y + 8, 5, '#8b9aa5');
      } else if (b.kind === 'spring') {
        box(g, l, y + 5, b.w, 13, 4, '#6b4a2f');
        box(g, b.x - 17, y - 3, 34, 8, 3, TEAL);
        box(g, b.x - 6, y + 4, 12, 8, 1, '#d7fff8');
      } else {
        const loose = b.kind === 'loose';
        const pts = [[l, y], [l + b.w, y], [l + b.w - 7, y + 13], [l + b.w * 0.6, y + 20], [l + b.w * 0.25, y + 17], [l + 6, y + 11]];
        poly(g, pts, loose ? '#6d5a4b' : '#7a4f2e');
        box(g, l, y - 1, b.w, 6, 2, loose ? '#9a8570' : '#c98a4b');
        if (loose) {
          g.strokeStyle = '#2b211a';
          g.lineWidth = 2;
          g.beginPath(); g.moveTo(b.x - 12, y); g.lineTo(b.x - 3, y + 8); g.lineTo(b.x - 8, y + 16); g.moveTo(b.x + 15, y); g.lineTo(b.x + 9, y + 12); g.stroke();
        }
      }
    }
    for (const it of s.items) {
      const y = sy(it.y) + Math.sin(t * 4 + it.x) * 3;
      if (it.kind === 'ore') { crystal(g, it.x, y, 12, '#f0962a', '#ffe0a0'); } else if (it.kind === 'helmet') helmetIcon(g, it.x, y + 4);
      else { glow(g, it.x, y, 30, '53,208,186', 0.5); box(g, it.x - 8, y - 13, 16, 26, 6, TEAL); box(g, it.x - 4, y - 18, 8, 6, 2, '#d7fff8'); }
    }
    for (const r of s.rocks) { g.save(); g.translate(r.x, sy(r.y)); g.rotate(r.a); lump(g, 0, 0, r.r, 5, '#4b3f37', '#8a7766'); g.restore(); }
    const p = s.p;
    glow(g, p.x, sy(p.y) - 44, 150, '255,220,140', 0.22);
    if (p.jet > 0) { glow(g, p.x, sy(p.y) + 8, 40, '53,208,186', 0.8); poly(g, [[p.x - 8, sy(p.y) - 4], [p.x + 8, sy(p.y) - 4], [p.x, sy(p.y) + 26 + Math.sin(t * 40) * 8]], '#d7fff8'); }
    for (const dx of [-CLIMB.w, 0, CLIMB.w]) miner(g, p.x + dx, sy(p.y), { face: p.face, air: true, alpha: p.safe > 0 && Math.sin(t * 30) > 0 ? 0.35 : 1 });
    // The water
    const wy = sy(s.water);
    if (wy < H + 20) {
      g.beginPath();
      g.moveTo(0, H + 10);
      for (let x = 0; x <= CLIMB.w; x += 20) g.lineTo(x, wy + Math.sin(x / 38 + t * 3) * 5);
      g.lineTo(CLIMB.w, H + 10);
      fill(g, 'rgba(39,142,158,.82)');
    } else {
      const far = Math.round((s.p.y - s.water) / 10);
      text(g, `▼ ${far} ${vis.t('m')}`, CLIMB.w / 2, H - 16, 15, '#7fe0e8');
    }
    g.restore();
    tag(g, `${Math.floor(s.top / 10)} ${vis.t('m')}`, 20, 70);
    for (let i = 0; i < 3; i++) if (i < Math.max(2, s.helmets)) helmetIcon(g, 36 + i * 32, 126, i < s.helmets);
  }

  // ---------------------------------------------------------------- drone run
  function drone(g, s, t, vis) {
    const cam = s.d.x - 250;
    const sx = (x) => x - cam;
    g.fillStyle = '#241a14';
    g.fillRect(0, 0, W, H);
    for (let i = Math.floor((cam * 0.45) / 170); i < Math.floor((cam * 0.45) / 170) + 8; i++) {
      const x = i * 170 - cam * 0.45;
      g.globalAlpha = 0.6;
      lump(g, x + 60, 160 + noise(i) * 330, 70 + noise(i + 5) * 50, i, '#2c2019', '#35271e');
      g.globalAlpha = 1;
    }
    // Lamps hanging along the tunnel
    for (let i = Math.floor(cam / 420); i < Math.floor(cam / 420) + 4; i++) {
      const wx = i * 420 + 150;
      const y = s.tunnel(wx).top + 26;
      glow(g, sx(wx), y, 190, '255,176,46', 0.3);
      circle(g, sx(wx), y, 6, '#fff1c9');
    }
    for (const gate of s.gates) {
      const y = s.gateY(gate);
      const x = sx(gate.x) - gate.w / 2;
      for (const top of [true, false]) {
        const a = top ? -10 : y + gate.gap / 2;
        const b = top ? y - gate.gap / 2 : H + 10;
        box(g, x, a, gate.w, b - a, 5, gate.sway ? '#5c6b76' : '#8a5a30');
        g.fillStyle = 'rgba(255,255,255,.12)';
        g.fillRect(x + 6, a, 7, b - a);
        g.fillStyle = 'rgba(0,0,0,.25)';
        for (let q = top ? b - 60 : a + 60; top ? q > a : q < b; q += top ? -60 : 60) g.fillRect(x, q, gate.w, 5);
        const cap = top ? b - 16 : a;
        box(g, x - 7, cap, gate.w + 14, 16, 4, gate.sway ? '#a9bac6' : '#c98a4b');
        for (let q = 0; q < 4; q++) poly(g, [[x - 4 + q * 16, cap + 14], [x + 3 + q * 16, cap + 2], [x + 10 + q * 16, cap + 2], [x + 3 + q * 16, cap + 14]], 'rgba(20,14,10,.55)');
      }
    }
    for (const it of s.items) {
      const x = sx(it.x);
      const y = it.y + Math.sin(t * 4 + it.x) * 3;
      if (it.kind === 'gem') crystal(g, x, y, 12);
      else if (it.kind === 'cell') { glow(g, x, y, 34, '150,255,120', 0.45); box(g, x - 9, y - 14, 18, 28, 4, '#8ee05a'); box(g, x - 4, y - 18, 8, 5, 1, '#e9ffe0'); poly(g, [[x + 2, y - 9], [x - 6, y + 2], [x, y + 2], [x - 2, y + 10], [x + 6, y - 2], [x, y - 2]], '#17330a'); } else { glow(g, x, y, 34, '90,180,255', 0.5); circle(g, x, y, 14, '#49b6ff'); circle(g, x, y, 9, '#cfeaff'); }
    }
    // Roof and floor
    for (const top of [true, false]) {
      g.beginPath();
      g.moveTo(0, top ? 0 : H);
      for (let x = 0; x <= W + 20; x += 20) {
        const wx = Math.floor(cam / 20) * 20 + x;
        const q = s.tunnel(wx);
        const bump = noise(wx) * 13;
        g.lineTo(sx(wx), top ? q.top - bump : q.bottom + bump);
      }
      g.lineTo(W + 20, top ? 0 : H);
      fill(g, '#120d0a');
      g.strokeStyle = '#4a3423';
      g.lineWidth = 4;
      g.stroke();
    }
    // The drone
    const d = s.d;
    const x = sx(d.x);
    g.save();
    g.translate(x, d.y);
    g.rotate(Math.max(-0.35, Math.min(0.35, d.vy / 1100)));
    const beam = g.createLinearGradient(20, 0, 320, 0);
    beam.addColorStop(0, 'rgba(255,240,190,.42)');
    beam.addColorStop(1, 'rgba(255,240,190,0)');
    poly(g, [[18, -3], [320, -78], [320, 78], [18, 5]], beam);
    if (!(d.safe > 0 && Math.sin(t * 30) > 0)) {
      box(g, -24, -11, 48, 4, 2, '#2b343c');
      for (const q of [-22, 22]) { g.globalAlpha = 0.55; box(g, q - 17, -17, 34, 3, 2, '#dfe8ee'); g.globalAlpha = 1; box(g, q - 2, -17, 4, 8, 1, '#8b9aa5'); }
      box(g, -16, -9, 32, 19, 8, AMBER);
      box(g, -16, 1, 32, 5, 0, '#c97a12');
      circle(g, 13, 1, 6, '#fff6cf');
      circle(g, 13, 1, 3, '#2b343c');
    }
    if (s.shield) { g.strokeStyle = `rgba(110,195,255,${0.6 + Math.sin(t * 6) * 0.2})`; g.lineWidth = 2 + s.shield; g.beginPath(); g.arc(0, 0, 32, 0, TAU); g.stroke(); }
    g.restore();
    tag(g, `${Math.floor(d.x / 20)} ${vis.t('m')}`, 20, 70);
    box(g, 20, 112, 170, 22, 7, 'rgba(12,9,7,.72)');
    box(g, 24, 116, Math.max(2, 162 * (s.battery / 100)), 14, 4, s.battery < 25 ? (Math.sin(t * 12) > 0 ? RED : '#8c2a20') : '#8ee05a');
    if (s.battery <= 0) text(g, vis.t('Battery empty!'), W / 2, 90, 24, RED);
  }

  // ---------------------------------------------------------------- blast crew
  const T = 48;
  const BX = (W - 17 * T) / 2;
  const BY = 10;
  function pest(g, kind, x, y, s, t, hurt) {
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    const c = (a, b) => (hurt ? '#fff' : (a || b));
    if (kind === 'gas' || kind === 'ooze') {
      const w = Math.sin(t * 5 + x) * 2;
      circle(g, -7, 2 + w, 10, c('#5f9e3c'));
      circle(g, 8, 3 - w, 10, c('#5f9e3c'));
      circle(g, 0, -4, 13, c('#86c950'));
      circle(g, -5, -5, 3.6, '#fff'); circle(g, 5, -5, 3.6, '#fff');
      circle(g, -4, -4, 1.8, '#1a2a10'); circle(g, 6, -4, 1.8, '#1a2a10');
    } else if (kind === 'rat') {
      const w = Math.sin(t * 16 + x) * 2;
      g.strokeStyle = c('#c98a86');
      g.lineWidth = 2.4;
      g.beginPath(); g.moveTo(-11, 4); g.quadraticCurveTo(-20, 8 + w, -17, -4); g.stroke();
      g.beginPath(); g.ellipse(0, 2, 13, 9, 0, 0, TAU); fill(g, c('#8b7a86'));
      circle(g, 9, -1, 7.5, c('#a0909b')); circle(g, 5, -8, 4, c('#c98a86'));
      circle(g, 11, -3, 1.9, '#160f14'); circle(g, 16, 1, 1.9, '#e0928c');
    } else if (kind === 'crab' || kind === 'golem' || kind === 'boss') {
      const boss = kind === 'boss';
      const base = boss ? '#7c2f22' : '#6b5648';
      const top = boss ? '#c4553a' : '#a48a74';
      const w = Math.sin(t * 7 + x) * 2;
      lump(g, -15, 5 + w, 7, 2, c(base), c(top)); lump(g, 15, 5 - w, 7, 4, c(base), c(top));
      lump(g, 0, 0, 16, 1, c(base), c(top));
      box(g, -9, -5, 6, 5, 1, AMBER); box(g, 3, -5, 6, 5, 1, AMBER);
      if (boss) { poly(g, [[-12, -11], [-15, -23], [-5, -15]], '#e8dcc4'); poly(g, [[12, -11], [15, -23], [5, -15]], '#e8dcc4'); }
    } else {
      const w = Math.sin(t * 18 + x) * 8;
      poly(g, [[-3, 0], [-20, -8 + w], [-14, 5 + w * 0.3]], c('#5a4a6e')); poly(g, [[3, 0], [20, -8 + w], [14, 5 + w * 0.3]], c('#5a4a6e'));
      circle(g, 0, 0, 7.5, c('#7b6696'));
      poly(g, [[-6, -4], [-5, -12], [-1, -6]], c('#7b6696')); poly(g, [[6, -4], [5, -12], [1, -6]], c('#7b6696'));
      circle(g, -3, -1, 1.7, '#ffd35c'); circle(g, 3, -1, 1.7, '#ffd35c');
    }
    g.restore();
  }

  function lootIcon(g, k, x, y) {
    glow(g, x, y, 28, '255,176,46', 0.55);
    box(g, x - 17, y - 17, 34, 34, 8, '#3a2a1c');
    if (k === 'charge') dynamite(g, x, y + 3, 0.85);
    else if (k === 'range') { poly(g, Array.from({ length: 16 }, (_, i) => { const r = i % 2 ? 6 : 14; const a = (i / 16) * TAU; return [x + Math.cos(a) * r, y + Math.sin(a) * r]; }), '#ff8a2b'); circle(g, x, y, 5, '#fff1c9'); } else if (k === 'boots') { box(g, x - 8, y - 11, 9, 17, 2, TEAL); box(g, x - 8, y + 2, 18, 8, 3, TEAL); box(g, x - 8, y + 9, 18, 3, 1, '#d7fff8'); } else helmetIcon(g, x, y + 5);
  }

  function blast(g, s, t, vis) {
    g.drawImage(rockWall('blastbg', '#15100d', '#1c1511', '#221914', 40), 0, 0);
    g.save();
    g.translate(BX, BY);
    const tiles = sheet('blasttiles', T * 5, T, (q) => {
      // 0-1 floor, 2 wall, 3-4 rock
      for (const i of [0, 1]) { q.fillStyle = i ? '#4a382b' : '#443327'; q.fillRect(i * T, 0, T, T); for (let k = 0; k < 5; k++) circle(q, i * T + 6 + noise(k + i * 9) * 36, 6 + noise(k + 20 + i) * 36, 1.6, '#5a4636'); }
      q.fillStyle = '#23292e'; q.fillRect(2 * T, 0, T, T);
      box(q, 2 * T + 2, 1, T - 4, T - 7, 6, '#5c6b76'); box(q, 2 * T + 7, 6, T - 14, T - 18, 4, '#74858f');
      for (const [x, y] of [[7, 7], [41, 7], [7, 36], [41, 36]]) circle(q, 2 * T + x, y, 2.4, '#38434b');
      for (const i of [3, 4]) { q.fillStyle = '#2b2019'; q.fillRect(i * T, 0, T, T); lump(q, i * T + 15, 30, 17, i, '#7a4f2e', '#a9713f'); lump(q, i * T + 34, 32, 15, i + 5, '#6b4428', '#96633a'); lump(q, i * T + 25, 16, 18, i + 9, '#8a5a34', '#c08448'); }
    });
    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) {
      const c = s.grid[y][x];
      const k = c === 'wall' ? 2 : c === 'rock' ? 3 + ((x * 7 + y * 3) % 2) : (x + y) % 2;
      g.drawImage(tiles, k * T, 0, T, T, x * T, y * T, T, T);
    }
    const px = (v) => v * T + T / 2;
    if (s.lift) {
      const x = px(s.lift.x);
      const y = px(s.lift.y);
      const ready = !s.pests.length;
      if (ready) glow(g, x, y, 60 + Math.sin(t * 5) * 10, '142,224,90', 0.7);
      box(g, x - 20, y - 21, 40, 42, 4, '#20262b');
      g.strokeStyle = ready ? '#8ee05a' : '#59666f';
      g.lineWidth = 3;
      g.strokeRect(x - 16, y - 17, 32, 34);
      g.beginPath(); for (const q of [-8, 0, 8]) { g.moveTo(x + q, y - 17); g.lineTo(x + q, y + 17); } g.stroke();
      circle(g, x, y - 24, 4, ready ? '#8ee05a' : RED);
    }
    for (const [k, kind] of s.items) { const [x, y] = k.split(',').map(Number); lootIcon(g, kind, px(x), px(y) + Math.sin(t * 4) * 2); }
    for (const c of s.charges) { const q = 1.05 + Math.sin(t * 10) * 0.08; dynamite(g, px(c.x), px(c.y) + 4, q * 1.1, true); }
    for (const f of s.fire.values()) {
      const k = f.t / 0.42;
      glow(g, px(f.x), px(f.y), 44, '255,140,40', 0.9 * k);
      circle(g, px(f.x), px(f.y), 23 * k + 2, '#ffb02e');
      circle(g, px(f.x), px(f.y), 14 * k, '#fff3c4');
    }
    for (const e of s.pests) pest(g, e.kind, px(e.x), px(e.y), 1.15, t, e.hurt > 0.6);
    const p = s.p;
    glow(g, px(p.x), px(p.y) - 14, 90, '255,220,140', 0.25);
    if (vis.face == null || p.dir[0]) vis.face = p.dir[0] || 1;
    miner(g, px(p.x), px(p.y) + 19, { s: 0.92, face: vis.face, step: p.moving ? t * 16 : 0, alpha: p.safe > 0 && Math.sin(t * 24) > 0 ? 0.4 : 1 });
    g.restore();
    // Left and right margins
    text(g, vis.t('Level'), BX / 2, 84, 13, '#b8a48f');
    text(g, String(s.level), BX / 2, 112, 32, '#fff', 'center', 800);
    text(g, String(Math.ceil(s.left)), BX / 2, 160, 24, s.left < 20 ? RED : AMBER);
    for (let i = 0; i < s.lives; i++) helmetIcon(g, BX / 2, 206 + i * 28);
    const rx = W - BX / 2;
    dynamite(g, rx, 160, 1);
    text(g, String(s.kit.charges), rx, 194, 20, '#fff');
    lootIcon(g, 'range', rx, 244);
    text(g, String(s.kit.range), rx, 276, 20, '#fff');
    pest(g, 'gas', rx, 330, 1, t);
    text(g, String(s.pests.length), rx, 362, 20, s.pests.length ? '#fff' : '#8ee05a');
    if (s.pause > 0) { box(g, W / 2 - 170, H / 2 - 44, 340, 88, 18, 'rgba(12,9,7,.86)'); text(g, vis.t('Level {n}', { n: s.level }), W / 2, H / 2, 38, AMBER, 'center', 800); }
  }

  // ---------------------------------------------------------------- night shift
  function tool(g, k, x, y, s = 1) {
    g.save();
    g.translate(x, y);
    g.scale(s, s);
    if (k === 'pick') {
      g.lineCap = 'round';
      g.strokeStyle = '#a9713f'; g.lineWidth = 4; g.beginPath(); g.moveTo(-9, 10); g.lineTo(7, -7); g.stroke();
      g.strokeStyle = '#cfdbe3'; g.lineWidth = 5; g.beginPath(); g.arc(-2, 2, 14, -1.55, -0.02); g.stroke();
    } else if (k === 'drill') {
      poly(g, [[15, 0], [-3, -9], [-3, 9]], '#cfdbe3'); box(g, -13, -7, 11, 14, 3, AMBER);
      g.strokeStyle = '#59666f'; g.lineWidth = 2; g.beginPath(); g.moveTo(1, -7); g.lineTo(3, 6); g.moveTo(6, -4); g.lineTo(8, 3); g.stroke();
    } else if (k === 'dynamite') dynamite(g, 0, 2, 0.95, true);
    else if (k === 'cable') { g.strokeStyle = '#8fd8ff'; g.lineWidth = 3.5; g.lineJoin = 'round'; g.beginPath(); g.moveTo(5, -14); g.lineTo(-6, 1); g.lineTo(4, 1); g.lineTo(-5, 14); g.stroke(); } else if (k === 'fan') { circle(g, 0, 0, 14, '#2b343c'); for (let i = 0; i < 4; i++) { g.rotate(TAU / 4); g.beginPath(); g.ellipse(6, 2, 7, 4, 0.5, 0, TAU); fill(g, '#a9bac6'); } circle(g, 0, 0, 3.4, AMBER); } else if (k === 'boots') { box(g, -9, -12, 10, 19, 2, TEAL); box(g, -9, 3, 20, 9, 3, TEAL); } else if (k === 'helmet') { g.scale(1.25, 1.25); helmetIcon(g, 0, 4); } else if (k === 'magnet') { g.strokeStyle = RED; g.lineWidth = 7; g.beginPath(); g.arc(0, -1, 9, Math.PI, 0, true); g.stroke(); box(g, -12.5, -10, 7, 9, 0, '#e9eef1'); box(g, 5.5, -10, 7, 9, 0, '#e9eef1'); } else if (k === 'battery') { box(g, -8, -11, 16, 24, 4, '#8ee05a'); box(g, -4, -15, 8, 5, 1, '#e9ffe0'); } else if (k === 'gloves') { box(g, -9, -4, 18, 15, 6, '#ff8a2b'); for (let i = 0; i < 4; i++) box(g, -9 + i * 4.6, -12, 4, 11, 2, '#ff8a2b'); box(g, -8, 9, 16, 5, 1, '#fff1c9'); } else { box(g, -14, -4, 28, 15, 3, '#c98a4b'); g.beginPath(); g.arc(0, -3, 12, Math.PI, 0); fill(g, '#e8dcc4'); circle(g, -3, -9, 2, RED); }
    g.restore();
  }

  function night(g, s, t, vis) {
    const p = s.p;
    const half = NIGHT.size / 2;
    const cx = Math.max(-half - 60 + W / 2, Math.min(half + 60 - W / 2, p.x));
    const cy = Math.max(-half - 60 + H / 2, Math.min(half + 60 - H / 2, p.y));
    const ox = W / 2 - cx;
    const oy = H / 2 - cy;
    const ground = sheet('ground', 480, 480, (q) => {
      q.fillStyle = '#33271f';
      q.fillRect(0, 0, 480, 480);
      for (let i = 0; i < 130; i++) { const x = 20 + noise(i) * 440; const y = 20 + noise(i + 200) * 440; const r = 2 + noise(i + 400) * 11; q.globalAlpha = 0.55; lump(q, x, y, r, i, '#281e18', '#443429'); }
    });
    for (let x = Math.floor(-ox / 480) * 480 + ox; x < W; x += 480) for (let y = Math.floor(-oy / 480) * 480 + oy; y < H; y += 480) g.drawImage(ground, x, y);
    g.save();
    g.translate(ox, oy);
    // The end of the area
    g.lineWidth = 60;
    g.strokeStyle = '#120d0a';
    g.strokeRect(-half - 45, -half - 45, NIGHT.size + 90, NIGHT.size + 90);
    g.lineWidth = 6;
    g.strokeStyle = '#c98a4b';
    g.strokeRect(-half - 15, -half - 15, NIGHT.size + 30, NIGHT.size + 30);
    const on = (e, m = 60) => e.x > cx - W / 2 - m && e.x < cx + W / 2 + m && e.y > cy - H / 2 - m && e.y < cy + H / 2 + m;
    if (s.fanRadius) { glow(g, p.x, p.y, s.fanRadius, '150,220,255', 0.26); g.save(); g.translate(p.x, p.y); g.rotate(t * 4); g.strokeStyle = 'rgba(190,230,255,.35)'; g.lineWidth = 3; for (let i = 0; i < 5; i++) { g.rotate(TAU / 5); g.beginPath(); g.arc(0, 0, s.fanRadius * 0.86, 0, 0.7); g.stroke(); } g.restore(); }
    for (const q of s.gems) if (on(q)) crystal(g, q.x, q.y, q.xp > 5 ? 11 : q.xp > 1 ? 9 : 7, q.xp > 5 ? '#f0962a' : q.xp > 1 ? '#49b6ff' : TEAL, '#eafffb');
    for (const b of s.bombs) {
      const k = 1 - b.t / 0.65;
      g.strokeStyle = 'rgba(255,120,60,.5)'; g.lineWidth = 2; g.beginPath(); g.arc(b.x, b.y, b.r, 0, TAU); g.stroke();
      dynamite(g, b.x0 + (b.x - b.x0) * k, b.y0 + (b.y - b.y0) * k - Math.sin(k * Math.PI) * 70, 0.9, true);
    }
    for (const e of [...s.foes].sort((a, b) => a.y - b.y)) {
      if (!on(e)) continue;
      const f = FOE[e.kind];
      g.fillStyle = 'rgba(0,0,0,.28)';
      g.beginPath(); g.ellipse(e.x, e.y + f.r * 0.8, f.r, f.r * 0.4, 0, 0, TAU); g.fill();
      pest(g, e.kind, e.x, e.y, f.r / 14, t, e.hit > 0);
      if (e.kind === 'boss' || e.kind === 'golem') { box(g, e.x - 26, e.y - f.r - 18, 52, 6, 3, 'rgba(0,0,0,.6)'); box(g, e.x - 25, e.y - f.r - 17, Math.max(1, 50 * (e.hp / e.max)), 4, 2, RED); }
    }
    g.fillStyle = 'rgba(0,0,0,.3)';
    g.beginPath(); g.ellipse(p.x, p.y + 20, 15, 6, 0, 0, TAU); g.fill();
    if (vis.face == null || Math.abs(Math.cos(p.face)) > 0.2) vis.face = Math.cos(p.face) < 0 ? -1 : 1;
    miner(g, p.x, p.y + 20, { face: vis.face, step: p.moving ? t * 14 : 0, alpha: p.hurt > 0 && Math.sin(t * 40) > 0 ? 0.5 : 1 });
    for (const d of s.drills()) { g.save(); g.translate(d.x, d.y); g.rotate(d.a + Math.PI / 2); tool(g, 'drill', 0, 0, 1.1); g.restore(); }
    for (const q of s.shots) { g.save(); g.translate(q.x, q.y); g.rotate(t * 18); tool(g, 'pick', 0, 0, 0.95); g.restore(); }
    g.restore();
    // Darkness outside the lamp
    const dark = g.createRadialGradient(p.x + ox, p.y + oy, 170, p.x + ox, p.y + oy, 620);
    dark.addColorStop(0, 'rgba(8,5,12,0)');
    dark.addColorStop(1, 'rgba(8,5,12,.82)');
    g.fillStyle = dark;
    g.fillRect(0, 0, W, H);
    // Bars
    box(g, 0, 0, W, 8, 0, 'rgba(0,0,0,.5)');
    box(g, 0, 0, W * Math.min(1, s.xp / s.need), 8, 0, TEAL);
    box(g, 20, 70, 210, 24, 8, 'rgba(12,9,7,.72)');
    box(g, 24, 74, Math.max(1, 202 * (p.hp / p.max)), 16, 5, p.hp < p.max * 0.3 ? RED : '#8ee05a');
    text(g, String(Math.ceil(p.hp)), 125, 83, 13, '#fff');
    const m = Math.floor(s.time / 60);
    tag(g, `${m}:${String(Math.floor(s.time % 60)).padStart(2, '0')}`, W / 2, 20, '#fff', 'center');
    tag(g, vis.t('Level {n}', { n: s.level }), 20, 102, TEAL);
    Object.entries(s.have).forEach(([k, n], i) => {
      const x = 40 + (i % 5) * 44;
      const y = H - 36 - Math.floor(i / 5) * 50;
      box(g, x - 19, y - 19, 38, 38, 9, 'rgba(12,9,7,.72)');
      tool(g, k, x, y - 3, 0.8);
      for (let q = 0; q < n; q++) circle(g, x - 12 + q * 6, y + 14, 2, AMBER);
    });
  }

  // Sparks, floating numbers and rings, in screen coordinates.
  class Fx {
    constructor() { this.list = []; this.shake = 0; }
    burst(x, y, n, colors, power = 200) {
      for (let i = 0; i < n && this.list.length < 320; i++) {
        const a = Math.random() * TAU;
        const v = power * (0.3 + Math.random() * 0.7);
        const life = 0.35 + Math.random() * 0.4;
        this.list.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 2 + Math.random() * 4, c: colors[i % colors.length], t: life, life });
      }
    }
    label(x, y, s, c = '#fff', size = 22) { this.list.push({ x, y, vx: 0, vy: -60, s, c, size, t: 0.9, life: 0.9 }); }
    ring(x, y, r, c) { this.list.push({ x, y, vx: 0, vy: 0, ring: r, c, t: 0.35, life: 0.35 }); }
    line(pts, c) { this.list.push({ pts, vx: 0, vy: 0, c, t: 0.2, life: 0.2 }); }
    update(dt) {
      this.shake = Math.max(0, this.shake - dt * 30);
      for (const p of this.list) { p.t -= dt; p.x += p.vx * dt; p.y += p.vy * dt; if (p.r) p.vy += 420 * dt; }
      this.list = this.list.filter((p) => p.t > 0);
    }
    draw(g) {
      for (const p of this.list) {
        const k = p.t / p.life;
        g.globalAlpha = Math.min(1, k * 1.6);
        if (p.s) { g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,.6)'; g.font = `800 ${p.size}px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.strokeText(p.s, p.x, p.y); text(g, p.s, p.x, p.y, p.size, p.c, 'center', 800); } else if (p.ring) { g.strokeStyle = p.c; g.lineWidth = 8 * k; g.beginPath(); g.arc(p.x, p.y, p.ring * (1 - k * 0.6), 0, TAU); g.stroke(); } else if (p.pts) {
          g.strokeStyle = p.c; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
          p.pts.forEach((q, i) => {
            if (!i) { g.moveTo(q.x, q.y); return; }
            const o = p.pts[i - 1];
            for (let j = 1; j < 4; j++) g.lineTo(o.x + ((q.x - o.x) * j) / 4 + (Math.random() - 0.5) * 18, o.y + ((q.y - o.y) * j) / 4 + (Math.random() - 0.5) * 18);
            g.lineTo(q.x, q.y);
          });
          g.stroke();
        } else circle(g, p.x, p.y, p.r * k + 0.5, p.c);
      }
      g.globalAlpha = 1;
    }
  }

  // Where something of the game is on the screen.
  function place(kind, s, e) {
    if (kind === 'lock') return [W / 2 + Math.cos(e.a || 0) * 190, H / 2 + 14 + Math.sin(e.a || 0) * 190];
    if (kind === 'climb') return [(W - CLIMB.w) / 2 + e.x, H - (e.y - s.cam)];
    if (kind === 'drone') return [e.x - s.d.x + 250, e.y];
    if (kind === 'blast') return [BX + e.x * T + T / 2, BY + e.y * T + T / 2];
    const half = NIGHT.size / 2;
    const cx = Math.max(-half - 60 + W / 2, Math.min(half + 60 - W / 2, s.p.x));
    const cy = Math.max(-half - 60 + H / 2, Math.min(half + 60 - H / 2, s.p.y));
    return [e.x + W / 2 - cx, e.y + H / 2 - cy];
  }

  return { games: { lock, climb, drone, blast, night }, Fx, place, tool, AMBER, TEAL, RED };
})();
