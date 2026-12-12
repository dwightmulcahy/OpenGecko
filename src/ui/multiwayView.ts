// 3-way river setup and strategy browser for the Solver tab (issue #4).
import { CLASS_COMBOS, cardToString, classOfCombo, className, comboToString } from '../engine/cards';
import type { MultiNodeView } from '../engine/worker';
import { MULTIWAY_PRESETS, type MultiwayPreset } from '../data/spots';
import type { MultiwayConfig } from '../engine/multiway';
import { parseSizes } from '../engine/solver';
import { clear, cardChip, field, fmt, h, pct, toast } from './dom';
import { RangeGrid } from './grid';
import { RangeEditor } from './rangeEditor';
import { CardsInput, cardPicker } from './cardsUi';
import { solverClient } from './client';
import { actionColor, session } from './session';
import { SEATS, type Seat } from './table';

const popcount = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1);
const COLORS = ['#5b9cf6', '#8bd17c', '#f0a33a'];

export function multiwayPanel(): HTMLElement {
  const p0 = MULTIWAY_PRESETS()[0];
  const board = new CardsInput(p0.board, 3, 5, 'Board, 3–5 cards (flop, turn or river)', undefined, 5);
  const pot = h('input', { type: 'number', min: 0.1, step: 0.5, value: p0.pot });
  const stackIn = (v: number, i: number) => h('input', { type: 'number', min: 0.5, step: 0.5, value: v, 'aria-label': `Seat ${i + 1} stack` }) as HTMLInputElement;
  const stacks = (p0.stacks ?? [p0.stack, p0.stack, p0.stack]).map(stackIn);
  const ranges = [0, 1, 2].map((i) => new RangeEditor(['First to act', 'Second', 'Last to act'][i] + ' range', p0.ranges[i], undefined, COLORS[i]));
  const seatSel = (v: Seat) => h('select', null, ...SEATS.map((x) => h('option', { value: x, selected: x === v }, x))) as HTMLSelectElement;
  const seats = p0.positions.map(seatSel);
  const bet = h('input', { type: 'text', class: 'size-in', value: p0.sizes[0][0], 'aria-label': '3-way bet sizes' }) as HTMLInputElement;
  const raise = h('input', { type: 'text', class: 'size-in', value: p0.sizes[0][1], 'aria-label': '3-way raise sizes' }) as HTMLInputElement;
  const cap = h('input', { type: 'number', min: 0, max: 3, step: 1, value: p0.cap });
  const iters = h('input', { type: 'number', min: 10, step: 10, value: 200 });
  // tournament (ICM, issue #61): payouts and the stacks of players not in the hand
  const icmBox = h('input', { type: 'checkbox', checked: !!p0.tournament, 'aria-label': 'Tournament (ICM)' }) as HTMLInputElement;
  const payoutsIn = h('input', { type: 'text', class: 'size-in', value: (p0.tournament?.payouts ?? [0.5, 0.3, 0.2]).map((x) => Math.round(x * 100)).join(','), 'aria-label': 'Payouts' }) as HTMLInputElement;
  const othersIn = h('input', { type: 'text', class: 'size-in', value: (p0.tournament?.others ?? []).join(','), 'aria-label': 'Other stacks' }) as HTMLInputElement;
  const nums = (t: string) => t.split(/[\s,\/]+/).filter(Boolean).map(Number);
  const turnsIn = h('input', { type: 'number', min: 1, max: 49, step: 1, value: p0.runouts?.turns ?? 5, 'aria-label': 'Turn cards' }) as HTMLInputElement;
  const riversIn = h('input', { type: 'number', min: 1, max: 48, step: 1, value: p0.runouts?.rivers ?? 4, 'aria-label': 'River cards' }) as HTMLInputElement;
  const target = h('input', { type: 'number', min: 0.05, step: 0.05, value: 0.3 });
  const presetSel = h('select', { onchange: () => apply(MULTIWAY_PRESETS()[Number(presetSel.value)]) },
    ...MULTIWAY_PRESETS().map((e, i) => h('option', { value: String(i) }, e.name)));
  function apply(p: MultiwayPreset) {
    board.set(p.board); pot.value = String(p.pot); cap.value = String(p.cap);
    stacks.forEach((s, i) => { s.value = String((p.stacks ?? [p.stack, p.stack, p.stack])[i]); });
    ranges.forEach((r, i) => r.setText(p.ranges[i])); seats.forEach((s, i) => { s.value = p.positions[i]; });
    bet.value = p.sizes[0][0]; raise.value = p.sizes[0][1];
    if (p.runouts) { turnsIn.value = String(p.runouts.turns); riversIn.value = String(p.runouts.rivers); }
    icmBox.checked = !!p.tournament;
    if (p.tournament) { payoutsIn.value = p.tournament.payouts.map((x) => Math.round(x * 100)).join(','); othersIn.value = p.tournament.others.join(','); }
  }

  const status = h('div', { class: 'solve-status muted' }, 'Three players, flop, turn or river; stacks may differ (side pots). Flop spots deal only a sample of turn and river cards. A turn spot solves every river card: keep ranges narrow and sizes few (it can take a minute).');
  const solveBtn = h('button', { class: 'primary', onclick: () => run() }, 'Solve 3-way');
  const stopBtn = h('button', { class: 'ghost', disabled: true, onclick: () => solverClient.request({ type: 'stop' }) }, 'Stop');
  const browser = h('div', { class: 'browser' }, h('p', { class: 'muted' }, 'Solve a 3-way spot to browse its strategy.'));
  let names: string[] = ['P1', 'P2', 'P3'];

  async function run() {
    if (!board.valid || board.cards.length < 3) return toast('Enter 3–5 board cards', 'error');
    if (ranges.some((r) => !r.valid)) return toast('Fix the range text first', 'error');
    names = seats.map((s) => s.value);
    if (new Set(names).size < 3) return toast('Pick three different seats', 'error');
    let cfg: MultiwayConfig;
    try {
      const sz = { bet: parseSizes(bet.value, false), raise: parseSizes(raise.value, true) };
      cfg = { board: board.cards, ranges: ranges.map((r) => r.value) as MultiwayConfig['ranges'], startingPot: Number(pot.value), effectiveStack: Math.min(...stacks.map((s) => Number(s.value))), stacks: stacks.map((s) => Number(s.value)) as [number, number, number], sizes: [sz, sz, sz], raiseCap: Number(cap.value),
        ...(board.cards.length === 3 ? { runouts: { turns: Number(turnsIn.value), rivers: Number(riversIn.value) } } : {}) };
      if (icmBox.checked) {
        if (board.cards.length !== 5) throw new Error('ICM 3-way spots are river only: enter 5 board cards');
        const payouts = nums(payoutsIn.value), others = nums(othersIn.value);
        if (!payouts.length || payouts.some((x) => !(x > 0)) || others.some((x) => !(x > 0))) throw new Error('Payouts and other stacks must be positive numbers');
        cfg = { ...cfg, icm: { stacks: [...cfg.stacks!, ...others], payouts, players: [0, 1, 2] } };
      }
    } catch (e) { return toast((e as Error).message, 'error'); }
    solveBtn.disabled = true; stopBtn.disabled = false;
    session.set(false, null, NaN, undefined, 'solver3');
    session.setBusy(true);
    status.textContent = 'Building tree…';
    try {
      const built = await solverClient.request<{ actionNodes: number; triples: number; bytes: number }>({ type: 'build3', config: cfg, maxBytes: 1.5e9 });
      status.textContent = `Tree: ${built.actionNodes} decision nodes, ${built.triples.toLocaleString()} hand triples. Solving…`;
      const res = await solverClient.request<{ iteration: number; exploitabilityPct: number; perPlayer?: number[]; ms: number }>(
        { type: 'solve', maxIter: Number(iters.value), targetPct: Number(target.value) },
        (pr) => { status.textContent = `Iteration ${pr.iteration} · worst player's exploitability ${pr.exploitabilityPct.toFixed(2)}% of pot · ${(pr.ms / 1000).toFixed(1)}s`; });
      status.textContent = `Done: ${res.iteration} iterations, worst player's exploitability ${res.exploitabilityPct.toFixed(2)}% of pot${cfg.runouts ? ' on the sampled runouts' : ''}${cfg.icm ? ', values in $EV chip-equivalents (ICM)' : ''} (${(res.ms / 1000).toFixed(1)}s).`;
      rootStreet = ['Flop', 'Turn', 'River'][cfg.board.length - 3];
      await go([], []);
    } catch (e) {
      status.textContent = 'Error: ' + (e as Error).message;
      toast((e as Error).message, 'error');
    } finally { solveBtn.disabled = false; stopBtn.disabled = true; session.setBusy(false); }
  }

  // ------------------------------------------------------------ browser
  const grid = new RangeGrid({ onHover: (r, c) => detailOf(r, c), onClick: (r, c) => detailOf(r, c) });
  const detail = h('div', { class: 'cell-detail' });
  let v: MultiNodeView | null = null, path: number[] = [], crumbs: string[] = [], who = 0, rootStreet = 'River';

  async function go(np: number[], nc: string[]) {
    path = np; crumbs = nc;
    v = await solverClient.request<MultiNodeView>({ type: 'node', path });
    if (v.kind === 'action') who = v.player;
    render();
  }
  const cellIdx = (p: number, cell: number) => Array.from(v!.hands[p]).flatMap((k, j) => { const [r, c] = classOfCombo(k); return r * 13 + c === cell && v!.reach[p][j] > 0 ? [j] : []; });

  function render() {
    const nv = v!, live = (q: number) => !!(nv.live & (1 << q));
    const head = h('div', { class: 'node-head' }, h('div', { class: 'board' }, ...nv.board.map((c) => cardChip(c, 'lg'))),
      h('div', { class: 'pot' }, h('span', { class: 'muted' }, 'Pot '), h('b', null, fmt(nv.pot, 2))),
      ...[0, 1, 2].map((q) => h('div', { class: 'pstat' }, h('b', null, names[q]), live(q) ? ` in for ${fmt(nv.invested[q], 2)}` : ' folded')));
    let body: HTMLElement;
    if (nv.kind === 'action') {
      const n = nv.hands[nv.player].length;
      const freqs = nv.actions.map((_, a) => { let s = 0, t = 0; for (let j = 0; j < n; j++) { t += nv.reach[nv.player][j]; s += nv.reach[nv.player][j] * nv.strategy![a * n + j]; } return t ? s / t : 0; });
      body = h('div', null, h('div', { class: 'to-act' }, `${names[nv.player]} to act`),
        h('div', { class: 'actions' }, ...nv.actions.map((a, i) => h('button', { class: 'act', style: `--c:${actionColor(a.kind, i, nv.actions)}`, onclick: () => go([...path, i], [...crumbs, `${names[nv.player]} ${a.label}`]) },
          h('span', null, a.label), h('b', null, pct(freqs[i], 1))))));
    } else if (nv.kind === 'chance') {
      body = h('div', null, h('div', { class: 'to-act' }, nv.board.length === 3 ? `Deal the turn (${nv.cards.length} sampled cards)` : nv.cards.length < 48 - (nv.board.length - 4) ? `Deal the river (${nv.cards.length} sampled cards)` : 'Deal the river'), cardPicker(nv.cards, (c) => go([...path, c], [...crumbs, cardToString(c)])));
    } else body = h('div', { class: 'to-act' }, popcount(nv.live) === 1 ? 'Hand over: everyone else folded.' : 'Showdown.');
    const playerSel = h('div', { class: 'seg' }, ...[0, 1, 2].map((q) => h('button', { class: who === q ? 'on' : '', onclick: () => { who = q; render(); } }, names[q])));
    grid.render((r, c) => {
      const cell = r * 13 + c, idx = cellIdx(who, cell);
      if (!idx.length) return { fill: 0, dim: true };
      const reach = idx.reduce((s: number, j: number) => s + nv.reach[who][j], 0), fill = reach / CLASS_COMBOS[cell].length;
      if (nv.kind === 'action' && who === nv.player) {
        const n = nv.hands[who].length;
        return { fill, bars: nv.actions.map((a, ai) => ({ color: actionColor(a.kind, ai, nv.actions), frac: idx.reduce((s: number, j: number) => s + nv.reach[who][j] * nv.strategy![ai * n + j], 0) / reach })) };
      }
      return { fill, bars: [{ color: COLORS[who], frac: 1 }] };
    });
    clear(browser, h('div', { class: 'crumbs' }, h('button', { class: 'crumb', onclick: () => go([], []) }, `${rootStreet} root`),
      ...crumbs.map((c, i) => h('button', { class: 'crumb', onclick: () => go(path.slice(0, i + 1), crumbs.slice(0, i + 1)) }, c))),
    head, body, h('div', { class: 'grid-controls' }, playerSel, h('span', { class: 'muted' }, nv.kind === 'action' && who === nv.player ? 'Strategy' : 'Range')),
    h('div', { class: 'browse-grid' }, h('div', { class: 'grid-wrap' }, grid.el), detail));
    clear(detail, h('p', { class: 'muted' }, 'Hover or tap a hand for combo details.'));
  }

  function detailOf(r: number, c: number) {
    const nv = v;
    if (!nv) return;
    grid.select(r, c);
    const idx = cellIdx(who, r * 13 + c), actor = nv.kind === 'action' && who === nv.player, n = nv.hands[who].length;
    clear(detail, h('strong', null, `${className(r, c)} · ${names[who]}`), idx.length ? h('table', { class: 'combo-table' },
      h('tr', null, h('th', null, 'Combo'), h('th', null, 'Weight'), ...(actor ? nv.actions.map((a) => h('th', null, a.label)) : [])),
      ...idx.map((j) => h('tr', null, h('td', { class: 'mono' }, comboToString(nv.hands[who][j])), h('td', null, pct(nv.reach[who][j], 0)),
        ...(actor ? nv.actions.map((_, a) => h('td', null, pct(nv.strategy![a * n + j], 0))) : []))))
      : h('p', { class: 'muted' }, 'Not in range here.'));
  }

  // another tree replaced ours in the worker
  session.listeners.add(() => { if (session.source !== 'solver3' && v) { v = null; clear(browser, h('p', { class: 'muted' }, 'Another spot was loaded; solve again to browse 3-way.')); } });

  return h('div', { class: 'multiway' },
    h('div', { class: 'panel config' },
      h('div', { class: 'row wrap' }, field('Example', presetSel), field('Board', board.el), field('Pot', pot), ...seats.map((s, i) => field(`Seat ${i + 1}`, s)), ...stacks.map((s, i) => field(`Stack ${i + 1}`, s, 'bb behind'))),
      h('p', { class: 'note' }, 'Seats and ranges are in action order: first to act, second, last.'),
      h('div', { class: 'ranges3' }, ...ranges.map((r) => r.el)),
      h('div', { class: 'row wrap' }, field('Bet sizes', bet, '% of pot, all players'), field('Raise sizes', raise, '"3x" of the bet'), field('Raise cap', cap), h('label', { class: 'check' }, icmBox, ' Tournament (ICM)'), field('Payouts', payoutsIn, 'e.g. 50,30,20'), field('Other stacks', othersIn, 'players not in the hand'), field('Flop: turn cards', turnsIn, 'sampled'), field('Flop: river cards', riversIn, 'per turn'), field('Max iterations', iters), field('Target exploitability %', target)),
      h('div', { class: 'row' }, solveBtn, stopBtn), status),
    h('div', { class: 'panel' }, browser));
}
