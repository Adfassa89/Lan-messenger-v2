'use strict';
// Classic playing cards, drawn in HTML and SVG, shared by the card games
// (13 and Muushig). Cards.html(c, rankLabel, suitIndex, cls) draws one face;
// Cards.back(cls) a face-down card. Suits: 0 ♦, 1 ♣, 2 ♥, 3 ♠.
(function init(root) {
  // The suits drawn as shapes (♦ ♣ ♥ ♠), so they are big and clear whatever fonts the PC has.
  const SUIT_PATHS = [
    'M50 3 88 50 50 97 12 50z',
    'M50 4a21 21 0 0 0-20 28 21 21 0 1 0 14 34q-1 14-12 30h36Q57 80 56 66a21 21 0 1 0 14-34A21 21 0 0 0 50 4z',
    'M50 94C29 75 5 57 5 31 5 16 16 6 30 6c9 0 16 5 20 13 4-8 11-13 20-13 14 0 25 10 25 25 0 26-24 44-45 63z',
    'M50 3C38 22 7 38 7 62c0 14 11 24 25 24 7 0 12-3 15-7q-1 10-12 18h30q-11-8-12-18c3 4 8 7 15 7 14 0 25-10 25-24C93 38 62 22 50 3z',
  ];
  const suitSvg = (n) => `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="${SUIT_PATHS[n]}"/></svg>`;

  // Classic playing-card faces: the usual pip layouts (lower pips upside down),
  // and framed court pictures (J, Q, K) mirrored top and bottom.
  const L = 35, C = 50, R = 65;
  const PIPS = {
    2: [[C, 20], [C, 80]],
    3: [[C, 20], [C, 50], [C, 80]],
    4: [[L, 20], [R, 20], [L, 80], [R, 80]],
    5: [[L, 20], [R, 20], [C, 50], [L, 80], [R, 80]],
    6: [[L, 20], [R, 20], [L, 50], [R, 50], [L, 80], [R, 80]],
    7: [[L, 20], [R, 20], [C, 35], [L, 50], [R, 50], [L, 80], [R, 80]],
    8: [[L, 20], [R, 20], [C, 35], [L, 50], [R, 50], [C, 65], [L, 80], [R, 80]],
    9: [[L, 20], [R, 20], [L, 40], [R, 40], [C, 50], [L, 60], [R, 60], [L, 80], [R, 80]],
    10: [[L, 20], [R, 20], [C, 30], [L, 40], [R, 40], [L, 60], [R, 60], [C, 70], [L, 80], [R, 80]],
  };
  // Court cards (J, Q, K): a royal emblem on a crimson (♥ ♦) or navy (♠ ♣) panel
  // with gold trim, mirrored top and bottom like a real card: a jewelled crown
  // (the jack: crossed swords under a coronet), the suit in white medallions,
  // and a gold letter in a laurel wreath. Each half is drawn in a 100 x 90 box.
  const GOLD = 'url(#thGold)';
  const CROWNS = {
    K: `<path d="M50 2v10M45.5 6.5h9" stroke="${GOLD}" stroke-width="3"/>
      <path d="M30 34Q30 17 50 14Q70 17 70 34z" fill="#7a0d1a"/>
      <path d="M30 34Q31 16 50 14Q69 16 70 34M40 34Q40 21 50 14M60 34Q60 21 50 14M50 14v20" fill="none" stroke="${GOLD}" stroke-width="2.6"/>
      <circle cx="50" cy="14" r="3.6" fill="${GOLD}"/>
      <rect x="27" y="33" width="46" height="9" rx="2" fill="${GOLD}" stroke="#7a5200" stroke-width=".8"/>
      <circle cx="35" cy="37.5" r="2.4" fill="#d0101a"/><ellipse cx="50" cy="37.5" rx="3.4" ry="2.6" fill="#2456c8"/><circle cx="65" cy="37.5" r="2.4" fill="#16884a"/>`,
    Q: `<path d="M27 41 29 23 37.5 32 43.5 17 50 29 56.5 17 62.5 32 71 23 73 41z" fill="${GOLD}" stroke="#7a5200" stroke-width=".8"/>
      <circle cx="29" cy="21.5" r="2.8" fill="#fbf7ee" stroke="#b9ad90" stroke-width=".6"/><circle cx="43.5" cy="15.5" r="2.8" fill="#fbf7ee" stroke="#b9ad90" stroke-width=".6"/>
      <circle cx="56.5" cy="15.5" r="2.8" fill="#fbf7ee" stroke="#b9ad90" stroke-width=".6"/><circle cx="71" cy="21.5" r="2.8" fill="#fbf7ee" stroke="#b9ad90" stroke-width=".6"/>
      <path d="M50 18q-5 5 0 11q5-6 0-11z" fill="#d0101a"/>
      <rect x="26" y="37" width="48" height="7" rx="2" fill="${GOLD}" stroke="#7a5200" stroke-width=".8"/>
      <circle cx="38" cy="40.5" r="1.8" fill="#2456c8"/><circle cx="50" cy="40.5" r="2.2" fill="#d0101a"/><circle cx="62" cy="40.5" r="1.8" fill="#2456c8"/>`,
    J: `<path d="M27 41 69 5M73 41 31 5" stroke="#e6e9ee" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M27 41 69 5M73 41 31 5" stroke="#9aa3ad" stroke-width="1" stroke-linecap="round"/>
      <path d="M26 31 37 43M74 31 63 43" stroke="${GOLD}" stroke-width="3" stroke-linecap="round"/>
      <circle cx="25" cy="43" r="2.6" fill="${GOLD}"/><circle cx="75" cy="43" r="2.6" fill="${GOLD}"/>
      <path d="M39 30 41 18 46 24 50 15 54 24 59 18 61 30z" fill="${GOLD}" stroke="#7a5200" stroke-width=".8"/>
      <circle cx="50" cy="26" r="1.8" fill="#d0101a"/>`,
  };
  function laurel() {
    // Two branches from under the letter, up each side, leaves along the curve.
    let out = '';
    const branch = (from, to) => {
      for (let k = 0; k <= 5; k++) {
        const deg = from + (to - from) * k / 5;
        const t = deg * Math.PI / 180;
        const x = (50 + Math.cos(t) * 21).toFixed(1);
        const y = (66 + Math.sin(t) * 18).toFixed(1);
        out += `<ellipse cx="${x}" cy="${y}" rx="1.9" ry="4.4" transform="rotate(${deg.toFixed(0)} ${x} ${y})" fill="${GOLD}"/>`;
      }
    };
    branch(105, 215);
    branch(75, -35);
    return out;
  }
  function courtHalf(r, su) {
    const medal = (x) => `<circle cx="${x}" cy="24" r="8.5" fill="#fff" stroke="${GOLD}" stroke-width="1.6"/>
      <g transform="translate(${x - 5.5} 18.5) scale(.11)" fill="${su === 0 || su === 2 ? '#d0101a' : '#161616'}"><path d="${SUIT_PATHS[su]}"/></g>`;
    return `<g>${CROWNS[r]}${medal(13)}${medal(87)}${laurel()}
      <text x="50" y="80" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size="33" fill="${GOLD}" stroke="#4a3000" stroke-width=".7">${r}</text></g>`;
  }
  function courtSvg(r, su, red) {
    const half = courtHalf(r, su);
    const bg = red ? ['#b3162a', '#5e0812'] : ['#24478f', '#0c1c42'];
    return `<svg class="court" viewBox="0 0 100 180" aria-hidden="true"><defs>
      <linearGradient id="thGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3b0"/><stop offset=".45" stop-color="#e9be3c"/><stop offset="1" stop-color="#a8740c"/></linearGradient>
      <radialGradient id="thBg${red ? 'R' : 'B'}" cx=".5" cy=".5" r=".7"><stop offset="0" stop-color="${bg[0]}"/><stop offset="1" stop-color="${bg[1]}"/></radialGradient></defs>
      <rect x="1" y="1" width="98" height="178" rx="5" fill="url(#thBg${red ? 'R' : 'B'})"/>
      ${half}<g transform="rotate(180 50 90)">${half}</g>
      <path d="M10 90h32M58 90h32" stroke="${GOLD}" stroke-width="1"/><path d="M50 85 55 90 50 95 45 90z" fill="${GOLD}"/>
      <rect x="2.5" y="2.5" width="95" height="175" rx="4.5" fill="none" stroke="${GOLD}" stroke-width="3"/>
      <rect x="6.5" y="6.5" width="87" height="167" rx="3" fill="none" stroke="${GOLD}" stroke-width=".8" opacity=".8"/></svg>`;
  }


  const SUITS = ['♦', '♣', '♥', '♠'];
  function html(c, r, su, cls = '') {
    const sv = suitSvg(su);
    const red = su === 0 || su === 2;
    let middle;
    if (['J', 'Q', 'K'].includes(r)) middle = courtSvg(r, su, red);
    else if (r === 'A') middle = `<span class="pip ace">${sv}</span>`;
    else middle = PIPS[r === '10' ? 10 : Number(r)].map(([x, y]) => `<span class="pip${y > 50 ? ' flip' : ''}" style="left:${x}%;top:${y}%">${sv}</span>`).join('');
    return `<div class="card${red ? ' red' : ''} ${cls}" data-c="${c}" title="${r}${SUITS[su]}"><span class="tl"><b>${r}</b><i>${sv}</i></span>${middle}<span class="br"><b>${r}</b><i>${sv}</i></span></div>`;
  }
  const back = (cls = '') => `<div class="card back ${cls}"></div>`;
  root.Cards = { html, back, suitSvg };
}(window));
