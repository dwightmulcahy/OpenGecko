import { CLASS_COMBOS } from '../engine/cards';
import type { EquityResult } from '../engine/equity';
import { clear, field, h, pct, toast } from './dom';
import { RangeGrid, heat } from './grid';
import { RangeEditor } from './rangeEditor';
import { CardsInput } from './cardsUi';
import { equityClient } from './client';

const COLORS = ['#5b9cf6', '#f0a33a', '#30a46c', '#e5484d', '#a78bfa', '#2dd4bf'];

export function equityView(): HTMLElement {
  const players: RangeEditor[] = [];
  const playersEl = h('div', { class: 'eq-players' });
  const board = new CardsInput('', 0, 5, 'Board (optional), e.g. Ah7d2c', undefined);
  const dead = new CardsInput('', 0, 10, 'Dead cards (optional)', undefined);
  const results = h('div', { class: 'eq-results' });
  const heatGrid = new RangeGrid();
  const btn = h('button', { class: 'primary', onclick: () => run() }, 'Calculate');

  const addPlayer = (txt: string) => {
    if (players.length >= 6) return;
    players.push(new RangeEditor(`Player ${players.length + 1}`, txt, undefined, COLORS[players.length]));
    renderPlayers();
  };
  const renderPlayers = () => clear(playersEl, ...players.map((p, i) => h('div', { class: 'eq-player' }, p.el,
    players.length > 2 ? h('button', { class: 'ghost sm', onclick: () => { players.splice(i, 1); renderPlayers(); } }, 'Remove') : null)));
  addPlayer('AsKs');
  addPlayer('QQ+,AKo,AQs+,JJ:0.5');

  async function run() {
    if (!board.valid || !dead.valid) { toast('Fix the board/dead cards', 'error'); return; }
    if (players.some((p) => !p.valid)) { toast('Fix the range text', 'error'); return; }
    btn.disabled = true;
    clear(results, h('p', { class: 'muted' }, 'Calculating…'));
    try {
      const t0 = performance.now();
      const res = await equityClient.request<EquityResult>({ type: 'equity', ranges: players.map((p) => p.value), board: board.cards, dead: dead.cards });
      const ms = performance.now() - t0;
      clear(results,
        h('div', { class: 'eq-bars' }, ...res.equity.map((e, i) => h('div', { class: 'eq-row' },
          h('span', { class: 'eq-name', style: `color:${COLORS[i]}` }, `Player ${i + 1}`),
          h('div', { class: 'eq-bar' }, h('i', { style: `width:${e * 100}%;background:${COLORS[i]}` })),
          h('b', null, pct(e, 2)), h('span', { class: 'muted' }, `win ${pct(res.win[i], 2)} · tie ${pct(res.tie[i], 2)}`)))),
        h('p', { class: 'muted' }, res.exact ? `Exact enumeration with card removal · ${ms.toFixed(0)} ms` : `Monte Carlo · ${res.samples!.toLocaleString()} samples · ±~0.3% · ${ms.toFixed(0)} ms`),
        res.perHand ? h('div', null, h('h3', null, 'Player 1 equity by hand vs Player 2'), h('div', { class: 'grid-wrap small' }, heatGrid.el)) : null);
      if (res.perHand) {
        const per = res.perHand[0], w = players[0].value;
        heatGrid.render((r, c) => {
          let s = 0, t = 0;
          for (const k of CLASS_COMBOS[r * 13 + c]) if (w[k] > 0 && Number.isFinite(per[k])) { s += w[k] * per[k]; t += w[k]; }
          if (!t) return { fill: 0, dim: true };
          const e = s / t;
          return { bars: [{ color: heat(e), frac: 1 }], fill: 1, sub: Math.round(e * 100) + '' };
        });
      }
    } catch (e) {
      clear(results, h('p', { class: 'err' }, (e as Error).message));
    } finally { btn.disabled = false; }
  }

  return h('section', { class: 'view equity' },
    h('div', { class: 'panel' },
      h('div', { class: 'row wrap' }, field('Board', board.el), field('Dead cards', dead.el)),
      playersEl,
      h('div', { class: 'row' }, h('button', { class: 'ghost', onclick: () => addPlayer('') }, '+ Add player'), btn),
      h('p', { class: 'note' }, 'Enter a hand (AsKs) or a range (QQ+,AKs). Two players with a flop or later board are enumerated exactly; preflop or multiway uses Monte Carlo.')),
    h('div', { class: 'panel' }, results));
}
