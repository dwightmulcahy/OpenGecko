import { RANKS, SUIT_SYMBOLS, rankOf, suitOf } from '../engine/cards';

/** 6-max seats in clockwise seating order. */
export const SEATS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'] as const;
export type Seat = (typeof SEATS)[number];

export interface SeatState {
  status: 'hero' | 'villain' | 'folded' | 'waiting' | 'empty';
  stack: number;          // bb behind
  bet?: number;           // chips in front this street (bb)
  action?: string;        // short label shown under the seat, e.g. "Raise 2.5"
  /** This seat's cards face up (multiway showdowns); overrides `villainCards`. */
  cards?: number[];
}

export interface TableState {
  hero: Seat;
  seats: Partial<Record<Seat, SeatState>>;
  pot: number;            // bb in the middle (excluding bets in front)
  board: number[];
  heroCards: number[];
  /** Villain's cards: shown face up at showdown; omitted = card backs for live opponents. */
  villainCards?: number[];
  toAct?: Seat;
  /** Short result banner in the middle of the felt, e.g. "BTN wins 12.5 bb". */
  banner?: string;
  /** Seat whose action just happened: its fold/bet is animated. */
  justActed?: Seat;
}

const NS = 'http://www.w3.org/2000/svg';
const W = 800, H = 460, CX = 400, CY = 215, RX = 300, RY = 150;
const SUIT_FILL = ['#15803d', '#2563eb', '#dc2626', '#2b2f33'];

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (SVGElement | string)[]) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  for (const c of kids) n.append(c);
  return n;
}

const fmtBB = (x: number) => (Math.round(x * 10) / 10).toString();

function card(c: number, x: number, y: number, w: number) {
  const h = w * 1.36;
  return el('g', { class: 'tcard' },
    el('rect', { x, y, width: w, height: h, rx: w * 0.12, fill: SUIT_FILL[suitOf(c)], stroke: '#0006' }),
    el('text', { x: x + w / 2, y: y + h * 0.48, 'text-anchor': 'middle', 'font-size': w * 0.5, 'font-weight': 800, fill: '#fff' }, RANKS[rankOf(c)] === 'T' ? '10' : RANKS[rankOf(c)]),
    el('text', { x: x + w / 2, y: y + h * 0.86, 'text-anchor': 'middle', 'font-size': w * 0.42, fill: '#fff' }, SUIT_SYMBOLS[suitOf(c)]));
}

function chips(x: number, y: number, amount: number, from?: { x: number; y: number }) {
  const g = el('g', { class: from ? 'tchips chip-in' : 'tchips' },
    el('circle', { cx: x - 16, cy: y, r: 9, fill: '#e5484d', stroke: '#fff', 'stroke-width': 2, 'stroke-dasharray': '4 3' }),
    el('text', { x: x - 2, y: y + 5, 'font-size': 14, 'font-weight': 700, fill: '#f5f7f6' }, fmtBB(amount)));
  // Slide in from the seat (CSSOM custom properties are allowed under the CSP).
  if (from) { g.style.setProperty('--dx', `${from.x - x}px`); g.style.setProperty('--dy', `${from.y - y}px`); }
  return g;
}

/** SVG poker table, rotated so the hero sits at the bottom. */
export function renderTable(t: TableState): SVGSVGElement {
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'poker-table', role: 'img',
    'aria-label': `6-max table, you are ${t.hero}${t.toAct ? `, ${t.toAct} to act` : ''}` }) as SVGSVGElement;
  svg.append(
    el('ellipse', { cx: CX, cy: CY + 6, rx: RX + 26, ry: RY + 26, fill: '#3b2a1c' }),
    el('ellipse', { cx: CX, cy: CY, rx: RX + 20, ry: RY + 20, fill: '#5a3f29' }),
    el('ellipse', { cx: CX, cy: CY, rx: RX, ry: RY, fill: 'url(#felt)' }),
    el('ellipse', { cx: CX, cy: CY, rx: RX - 40, ry: RY - 38, fill: 'none', stroke: '#ffffff14', 'stroke-width': 2 }),
  );
  const defs = el('defs', {}, el('radialGradient', { id: 'felt', cx: '50%', cy: '45%', r: '65%' },
    el('stop', { offset: '0%', 'stop-color': '#1f7a4c' }), el('stop', { offset: '100%', 'stop-color': '#0f4a2d' })));
  svg.prepend(defs);

  const heroIdx = SEATS.indexOf(t.hero);
  const pos = (seat: Seat, scale = 1) => {
    const i = (SEATS.indexOf(seat) - heroIdx + 6) % 6;
    const a = ((90 + i * 60) * Math.PI) / 180;
    return { x: CX + Math.cos(a) * (RX + 34) * scale, y: CY + Math.sin(a) * (RY + 40) * scale };
  };

  // Pot + board
  const boardW = 46, gap = 8, bx = CX - (5 * boardW + 4 * gap) / 2, by = CY - 34;
  for (let i = 0; i < 5; i++) {
    const c = t.board[i];
    if (c === undefined) svg.append(el('rect', { x: bx + i * (boardW + gap), y: by, width: boardW, height: boardW * 1.36, rx: 6, fill: 'none', stroke: '#ffffff22', 'stroke-dasharray': '4 4' }));
    else svg.append(card(c, bx + i * (boardW + gap), by, boardW));
  }
  svg.append(el('text', { x: CX, y: by - 14, 'text-anchor': 'middle', 'font-size': 16, 'font-weight': 700, fill: '#e9f5ee' }, `Pot ${fmtBB(t.pot + Object.values(t.seats).reduce((a, x) => a + (x?.bet ?? 0), 0))} bb`));

  // Villain cards (backs unless revealed), toward the middle from each live villain seat
  for (const seat of SEATS) {
    const st = t.seats[seat]?.status;
    if (st !== 'villain' && st !== 'waiting') continue;
    const vp = pos(seat, 0.66), vw = 30;
    for (let i = 0; i < 2; i++) {
      const x = vp.x - vw - 2 + i * (vw + 4), y = vp.y - vw * 0.68;
      const c = (t.seats[seat]?.cards ?? t.villainCards)?.[i];
      svg.append(c === undefined
        ? el('rect', { x, y, width: vw, height: vw * 1.36, rx: 4, fill: '#7f1d1d', stroke: '#fca5a5', 'stroke-width': 1.5 })
        : card(c, x, y, vw));
    }
  }
  for (const seat of SEATS) {
    const s = t.seats[seat] ?? { status: 'waiting', stack: 100 };
    if (s.status === 'empty') continue;
    const p = pos(seat);
    const g = el('g', { class: `tseat s-${s.status}${t.toAct === seat ? ' to-act' : ''}${t.justActed === seat ? ' just-acted' : ''}` });
    const w = 120, h = 52;
    g.append(el('rect', { x: p.x - w / 2, y: p.y - h / 2, width: w, height: h, rx: 14, class: 'tseat-box' }));
    g.append(el('text', { x: p.x, y: p.y - 4, 'text-anchor': 'middle', class: 'tseat-pos' }, seat + (s.status === 'hero' ? ' (you)' : '')));
    g.append(el('text', { x: p.x, y: p.y + 16, 'text-anchor': 'middle', class: 'tseat-stack' }, s.status === 'folded' ? 'Folded' : `${fmtBB(s.stack)} bb`));
    if (s.action && s.status !== 'folded') {
      g.append(el('text', { x: p.x, y: p.y + h / 2 + 18, 'text-anchor': 'middle', class: 'tseat-action' }, s.action));
    }
    if (s.status === 'hero' && t.toAct === seat) {
      g.append(el('text', { x: p.x, y: p.y + h / 2 + 20, 'text-anchor': 'middle', class: 'your-action' }, '▲ YOUR ACTION'));
    }
    svg.append(g);
    if (s.bet && s.bet > 0) {
      // Hero's chips sit beside the hole cards rather than under them.
      const b = s.status === 'hero' ? { x: pos(seat).x + 120, y: pos(seat).y - 58 } : pos(seat, s.status === 'villain' || s.status === 'waiting' ? 0.45 : 0.6);
      svg.append(chips(b.x, b.y, s.bet, t.justActed === seat ? pos(seat) : undefined));
    }
    if (seat === 'BTN') {
      const sp = pos(seat), d = { x: sp.x, y: sp.y - 16 }, off = sp.x > CX + 20 ? -76 : 76; // beside the seat box, toward the middle
      svg.append(el('g', { class: 'tdealer' }, el('circle', { cx: d.x + off, cy: d.y, r: 12, fill: '#f5f5f0', stroke: '#0005' }),
        el('text', { x: d.x + off, y: d.y + 5, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 800, fill: '#111' }, 'D')));
    }
  }

  if (t.banner) {
    svg.append(el('rect', { x: CX - 150, y: CY - 112, width: 300, height: 34, rx: 17, fill: '#000c' }),
      el('text', { x: CX, y: CY - 89, 'text-anchor': 'middle', 'font-size': 16, 'font-weight': 700, fill: '#9be15d' }, t.banner));
  }

  // Hero hole cards just above the hero seat
  const hp = pos(t.hero);
  const cw = 54;
  t.heroCards.forEach((c, i) => svg.append(card(c, hp.x - cw - 4 + i * (cw + 8), hp.y - 26 - cw * 1.36 - 10, cw)));
  return svg;
}

/**
 * Animation frames for a preflop spot, starting from a full table with blinds posted:
 * each seat before the hero folds (or opens, for the villain) in turn.
 */
export function preflopFrames(hero: Seat, heroCards: number[], villain?: Seat, openSize = 2.5): TableState[] {
  const blind = (s: Seat) => (s === 'SB' ? 0.5 : s === 'BB' ? 1 : 0);
  const seats: TableState['seats'] = {};
  for (const s of SEATS) seats[s] = { status: s === hero ? 'hero' : s === villain ? 'villain' : 'waiting', stack: 100 - blind(s), bet: blind(s) || undefined };
  const frames: TableState[] = [];
  const snap = (toAct: Seat, justActed?: Seat) => frames.push({ hero, seats: structuredClone(seats), pot: 0, board: [], heroCards, toAct, justActed });
  snap('UTG');
  const heroI = SEATS.indexOf(hero);
  for (let i = 0; i < heroI; i++) {
    const s = SEATS[i];
    if (s === villain) seats[s] = { status: 'villain', stack: 100 - openSize, bet: openSize, action: `Raise ${openSize}` };
    else seats[s] = { ...seats[s]!, status: 'folded' };
    snap(SEATS[i + 1], s);
  }
  return frames;
}

/** Table for a preflop chart spot: folded to hero (RFI) or hero facing one open. */
export function preflopTable(hero: Seat, heroCards: number[], villain?: Seat, openSize = 2.5): TableState {
  const seats: TableState['seats'] = {};
  const heroI = SEATS.indexOf(hero), villI = villain ? SEATS.indexOf(villain) : -1;
  for (const s of SEATS) {
    const i = SEATS.indexOf(s);
    const blind = s === 'SB' ? 0.5 : s === 'BB' ? 1 : 0;
    if (s === hero) seats[s] = { status: 'hero', stack: 100 - blind, bet: blind || undefined };
    else if (s === villain) seats[s] = { status: 'villain', stack: 100 - openSize, bet: openSize, action: `Raise ${openSize}` };
    else {
      // Seats acting before hero (preflop order UTG..BB) have folded, except posted blinds stay in the pot.
      const acted = i < heroI && i !== villI;
      seats[s] = acted ? { status: 'folded', stack: 100 - blind, bet: blind || undefined } : { status: 'waiting', stack: 100 - blind, bet: blind || undefined };
    }
  }
  return { hero, seats, pot: 0, board: [], heroCards, toAct: hero };
}
