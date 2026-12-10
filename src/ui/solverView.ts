import { CLASS_COMBOS, cardToString, classOfCombo, className, comboToString } from '../engine/cards';
import { parseSizes, type SolverConfig, type Street, type StreetSizes } from '../engine/solver';
import type { NodeView } from '../engine/worker';
import { SPOT_PRESETS, type SpotPreset } from '../data/spots';
import { cardChip, clear, field, fmt, h, pct, toast } from './dom';
import { RangeGrid, heat } from './grid';
import { RangeEditor } from './rangeEditor';
import { CardsInput, cardPicker } from './cardsUi';
import { solverClient } from './client';
import { PLAYER, STREET, actionColor, session } from './session';
import { SEATS, type Seat } from './table';
import { multiwayPanel } from './multiwayView';

export function solverView(): HTMLElement {
  // ------------------------------------------------------------ config
  const ex0 = SPOT_PRESETS()[0];
  const board = new CardsInput(ex0.board, 3, 5, 'Board, 3–5 cards', undefined, 3);
  const pot = h('input', { type: 'number', min: 0.1, step: 0.5, value: ex0.pot });
  const stack = h('input', { type: 'number', min: 0, step: 0.5, value: ex0.stack });
  const oop = new RangeEditor('OOP range', ex0.oop, undefined, '#5b9cf6');
  const ip = new RangeEditor('IP range', ex0.ip, undefined, '#f0a33a');
  const sizeInputs = {} as Record<Street, HTMLInputElement[]>;
  const sizeTable = h('table', { class: 'sizes' }, h('tr', null, h('th'), h('th', null, 'OOP bet'), h('th', null, 'OOP raise'), h('th', null, 'IP bet'), h('th', null, 'IP raise')));
  for (const st of ['flop', 'turn', 'river'] as Street[]) {
    sizeInputs[st] = [0, 1, 2, 3].map(() => h('input', { type: 'text', class: 'size-in' }));
    sizeTable.append(h('tr', null, h('th', null, st[0].toUpperCase() + st.slice(1)), ...sizeInputs[st].map((i) => h('td', null, i))));
  }
  const seatSel = (v: Seat) => h('select', null, ...SEATS.map((x) => h('option', { value: x, selected: x === v }, x)));
  const oopSeat = seatSel(ex0.positions[0]), ipSeat = seatSel(ex0.positions[1]);
  const cap = h('input', { type: 'number', min: 0, max: 6, step: 1, value: ex0.cap });
  const allin = h('input', { type: 'number', min: 0, max: 1, step: 0.05, value: 0.15 });
  const iters = h('input', { type: 'number', min: 10, step: 10, value: 300 });
  const target = h('input', { type: 'number', min: 0.05, step: 0.05, value: 0.5 });
  const memLimit = h('input', { type: 'number', min: 100, step: 100, value: 1500 });
  // tournament (ICM) context: payouts and the other players' stacks; the two in the hand have the eff. stack
  const icmOn = h('input', { type: 'checkbox', 'aria-label': 'Tournament (ICM)', onchange: () => { icmBox.style.display = icmOn.checked ? '' : 'none'; } }) as HTMLInputElement;
  const payoutsIn = h('input', { type: 'text', value: '50,30,20', 'aria-label': 'Payouts' }) as HTMLInputElement;
  const othersIn = h('input', { type: 'text', value: '15', 'aria-label': 'Other stacks (bb)' }) as HTMLInputElement;
  const icmBox = h('div', { class: 'row wrap', style: 'display:none' },
    field('Payouts', payoutsIn, 'comma-separated, any units (e.g. 50,30,20)'), field('Other stacks (bb)', othersIn, 'players not in the hand'));
  const exampleSel = h('select', { onchange: () => applyExample(SPOT_PRESETS()[Number(exampleSel.value)]) },
    ...SPOT_PRESETS().map((e, i) => h('option', { value: String(i) }, e.name)));

  function applyExample(e: SpotPreset) {
    oopSeat.value = e.positions[0]; ipSeat.value = e.positions[1];
    board.set(e.board); pot.value = String(e.pot); stack.value = String(e.stack);
    oop.setText(e.oop); ip.setText(e.ip); cap.value = String(e.cap);
    for (const st of ['flop', 'turn', 'river'] as Street[]) sizeInputs[st].forEach((inp, i) => { inp.value = e.sizes[st][i]; });
    icmOn.checked = !!e.tournament; icmBox.style.display = e.tournament ? '' : 'none';
    if (e.tournament) { payoutsIn.value = e.tournament.payouts.map((x) => +(x * 100).toFixed(2)).join(','); othersIn.value = e.tournament.others.join(','); }
  }
  applyExample(ex0);

  const status = h('div', { class: 'solve-status muted' }, 'Set up a spot and press Solve.');
  const progressBar = h('div', { class: 'progress' }, h('i'));
  const solveBtn = h('button', { class: 'primary', onclick: () => runSolve() }, 'Solve');
  const stopBtn = h('button', { class: 'ghost', disabled: true, onclick: () => solverClient.request({ type: 'stop' }) }, 'Stop');

  function readConfig(): SolverConfig {
    if (!board.valid || !board.cards.length) throw new Error('Fix the board first');
    if (!oop.valid || !ip.valid) throw new Error('Fix the range text first');
    const sizes = {} as Record<Street, [StreetSizes, StreetSizes]>;
    for (const st of ['flop', 'turn', 'river'] as Street[]) {
      const [ob, or, ib, ir] = sizeInputs[st].map((i) => i.value);
      sizes[st] = [{ bet: parseSizes(ob, false), raise: parseSizes(or, true) }, { bet: parseSizes(ib, false), raise: parseSizes(ir, true) }];
    }
    const nums = (t: string) => t.split(/[,\s]+/).filter(Boolean).map(Number);
    let icm: SolverConfig['icm'];
    if (icmOn.checked) {
      const payouts = nums(payoutsIn.value), others = nums(othersIn.value);
      if (!payouts.length || payouts.some((x) => !(x >= 0)) || !payouts.some((x) => x > 0)) throw new Error('Payouts must be non-negative numbers');
      if (others.some((x) => !(x > 0))) throw new Error('Other stacks must be positive numbers');
      const st = Number(stack.value);
      icm = { stacks: [st, st, ...others], payouts, players: [0, 1] };
    }
    return {
      board: board.cards, ranges: [oop.value, ip.value], startingPot: Number(pot.value), effectiveStack: Number(stack.value),
      sizes, raiseCap: Number(cap.value), allInThreshold: Number(allin.value), ...(icm ? { icm } : {}),
    };
  }

  async function runSolve() {
    let cfg: SolverConfig;
    try { cfg = readConfig(); } catch (e) { toast((e as Error).message, 'error'); return; }
    solveBtn.disabled = true; stopBtn.disabled = false;
    session.set(false, null, NaN, undefined, 'solver');
    session.setBusy(true); // background variation solves pause
    status.textContent = 'Building tree…';
    try {
      const built = await solverClient.request({ type: 'build', config: cfg, maxBytes: Number(memLimit.value) * 1e6 });
      status.textContent = `Tree: ${built.actionNodes.toLocaleString()} decision nodes, ${(built.bytes / 1e6).toFixed(0)} MB, ${built.hands[0]} vs ${built.hands[1]} combos. Solving…`;
      const tgt = Number(target.value), max = Number(iters.value);
      const res = await solverClient.request({ type: 'solve', maxIter: max, targetPct: tgt }, (p) => {
        status.textContent = `Iteration ${p.iteration} · exploitability ${p.exploitabilityPct.toFixed(2)}% of pot · ${(p.ms / 1000).toFixed(1)}s`;
        const frac = Math.max(p.iteration / max, Math.min(1, Math.log(Math.max(p.exploitabilityPct, tgt) / 100) / Math.log(tgt / 100)));
        (progressBar.firstChild as HTMLElement).style.width = `${Math.min(100, frac * 100)}%`;
      });
      (progressBar.firstChild as HTMLElement).style.width = '100%';
      status.textContent = `Done: ${res.iteration} iterations, exploitability ${res.exploitabilityPct.toFixed(2)}% of pot (${(res.ms / 1000).toFixed(1)}s).`;
      session.set(true, cfg, res.exploitabilityPct, [oopSeat.value as Seat, ipSeat.value as Seat], 'solver');
      path = []; crumbs = [];
      await showNode();
      browser.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (e) {
      status.textContent = 'Error: ' + (e as Error).message;
      toast((e as Error).message, 'error');
    } finally { solveBtn.disabled = false; stopBtn.disabled = true; session.setBusy(false); }
  }

  // ----------------------------------------------------------- browser
  let path: number[] = [];
  let crumbs: string[] = [];
  let view: NodeView | null = null;
  let mode: 'strategy' | 'ev' | 'range' = 'strategy';
  let viewPlayer = 0;
  let classOf: Int32Array[] = [];

  const browser = h('div', { class: 'browser' }, h('p', { class: 'muted' }, 'Solve a spot to browse its strategy.'));
  const detail = h('div', { class: 'cell-detail' });
  const grid = new RangeGrid({ onHover: (r, c) => showDetail(r, c), onClick: (r, c) => showDetail(r, c) });

  async function go(newPath: number[], newCrumbs: string[]) {
    path = newPath; crumbs = newCrumbs;
    await showNode();
  }

  async function showNode() {
    view = await solverClient.request<NodeView>({ type: 'node', path });
    classOf = view.hands.map((hs) => Int32Array.from(hs, (k) => { const [r, c] = classOfCombo(k); return r * 13 + c; }));
    if (view.kind === 'action') viewPlayer = view.player;
    renderBrowser();
  }

  function cellAgg(p: number, cell: number) {
    const v = view!, idx: number[] = [];
    let reach = 0;
    classOf[p].forEach((c, h) => { if (c === cell && v.reach[p][h] > 0) { idx.push(h); reach += v.reach[p][h]; } });
    return { idx, reach };
  }

  function renderBrowser() {
    const v = view!;
    const crumbEls = [h('button', { class: 'crumb', onclick: () => go([], []) }, `${STREET(session.config!.board.length)} root`),
      ...crumbs.map((c, i) => h('button', { class: 'crumb', onclick: () => go(path.slice(0, i + 1), crumbs.slice(0, i + 1)) }, c))];
    const totals = [0, 1].map((p) => {
      let w = 0, e = 0;
      v.reach[p].forEach((r, h) => { if (r > 0 && Number.isFinite(v.ev[p][h])) { w += r; e += r * v.ev[p][h]; } });
      return { combos: w, ev: w ? e / w : NaN };
    });
    const head = h('div', { class: 'node-head' },
      h('div', { class: 'board' }, ...v.board.map((c) => cardChip(c, 'lg'))),
      h('div', { class: 'pot' }, h('span', { class: 'muted' }, 'Pot '), h('b', null, fmt(v.pot, 2))),
      ...[0, 1].map((p) => h('div', { class: 'pstat' }, h('b', null, PLAYER(p)), ` ${fmt(totals[p].combos, 1)} combos · ${session.config?.icm ? '$EV Δ' : 'EV'} ${fmt(totals[p].ev, 2)}`)));

    let body: HTMLElement;
    if (v.kind === 'action') {
      const n = v.hands[v.player].length;
      const freqs = v.actions.map((_, a) => {
        let s = 0, t = 0;
        for (let h2 = 0; h2 < n; h2++) { const r = v.reach[v.player][h2]; t += r; s += r * v.strategy![a * n + h2]; }
        return t ? s / t : 0;
      });
      body = h('div', null,
        h('div', { class: 'to-act' }, `${PLAYER(v.player)} to act`),
        h('div', { class: 'actions' }, ...v.actions.map((a, i) => h('button', {
          class: 'act', style: `--c:${actionColor(a.kind, i, v.actions)}`,
          onclick: () => go([...path, i], [...crumbs, `${PLAYER(v.player)} ${a.label}`]),
        }, h('span', null, a.label), h('b', null, pct(freqs[i], 1))))));
    } else if (v.kind === 'chance') {
      body = h('div', null, h('div', { class: 'to-act' }, `Deal the ${v.board.length === 3 ? 'turn' : 'river'}`),
        cardPicker(v.cards, (c) => go([...path, c], [...crumbs, cardToString(c)])));
    } else {
      body = h('div', { class: 'to-act' }, v.kind === 'fold' ? 'Hand over: fold.' : 'Showdown.');
    }

    const modeSel = h('div', { class: 'seg' },
      ...(['strategy', 'ev', 'range'] as const).map((m) => h('button', { class: mode === m ? 'on' : '', disabled: m === 'strategy' && v.kind !== 'action', onclick: () => { mode = m; renderBrowser(); } },
        m === 'strategy' ? 'Strategy' : m === 'ev' ? 'EV' : 'Range')));
    const playerSel = h('div', { class: 'seg' }, ...[0, 1].map((p) => h('button', { class: viewPlayer === p ? 'on' : '', onclick: () => { viewPlayer = p; renderBrowser(); } }, PLAYER(p))));
    if (mode === 'strategy' && v.kind !== 'action') mode = 'range';

    renderGrid();
    clear(browser, h('div', { class: 'crumbs' }, ...crumbEls), head, body,
      h('div', { class: 'grid-controls' }, modeSel, mode !== 'strategy' ? playerSel : null),
      h('div', { class: 'browse-grid' }, h('div', { class: 'grid-wrap' }, grid.el), detail));
    clear(detail, h('p', { class: 'muted' }, 'Hover or tap a hand for combo details.'));
  }

  function renderGrid() {
    const v = view!;
    const p = mode === 'strategy' ? v.player : viewPlayer;
    grid.render((r, c) => {
      const cell = r * 13 + c, { idx, reach } = cellAgg(p, cell);
      const fill = reach / CLASS_COMBOS[cell].length;
      if (!idx.length) return { fill: 0, dim: true };
      if (mode === 'strategy') {
        const n = v.hands[p].length;
        return { fill, bars: v.actions.map((a, ai) => ({ color: actionColor(a.kind, ai, v.actions), frac: idx.reduce((s, h2) => s + v.reach[p][h2] * v.strategy![ai * n + h2], 0) / reach })) };
      }
      if (mode === 'ev') {
        const ev = idx.reduce((s, h2) => s + v.reach[p][h2] * v.ev[p][h2], 0) / reach;
        return { fill, bars: [{ color: heat(ev / v.pot), frac: 1 }], sub: fmt(ev, 1) };
      }
      return { fill, bars: [{ color: p ? '#f0a33a' : '#5b9cf6', frac: 1 }] };
    });
  }

  function showDetail(r: number, c: number) {
    const v = view;
    if (!v) return;
    grid.select(r, c);
    const p = mode === 'strategy' ? v.player : viewPlayer;
    const { idx } = cellAgg(p, r * 13 + c);
    const isActor = v.kind === 'action' && p === v.player;
    const n = v.hands[p].length;
    const headers = ['Combo', 'Weight', ...(isActor ? v.actions.map((a) => a.label) : []), 'EV'];
    clear(detail, h('strong', null, `${className(r, c)} · ${PLAYER(p)}`),
      idx.length ? h('table', { class: 'combo-table' },
        h('tr', null, ...headers.map((x) => h('th', null, x))),
        ...idx.map((h2) => h('tr', null,
          h('td', { class: 'mono' }, comboToString(v.hands[p][h2])),
          h('td', null, pct(v.reach[p][h2], 0)),
          ...(isActor ? v.actions.map((_, a) => h('td', null, pct(v.strategy![a * n + h2], 0))) : []),
          h('td', null, fmt(v.ev[p][h2], 2))))) : h('p', { class: 'muted' }, 'Not in range here.'));
  }

  session.listeners.add(() => {
    if (session.source === 'solver' || session.source === 'solver3') return;
    if (session.source === 'trainer3') { clear(browser, h('p', { class: 'muted' }, 'The Trainer loaded a 3-way spot; switch to 3 players and solve to browse one here.')); return; }
    if (session.solved) {
      status.textContent = `Showing a spot loaded by the Trainer (exploitability ${session.exploitabilityPct.toFixed(2)}% of pot).`;
      path = []; crumbs = []; showNode();
    } else clear(browser, h('p', { class: 'muted' }, 'Solving…'));
  });

  // 2 or 3 players: the 3-way setup is river only (issue #4)
  let three: HTMLElement | null = null;
  const two = h('div', { class: 'heads-up' });
  const playersSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Players' }, ...[2, 3].map((n) => h('button', {
    class: n === 2 ? 'on' : '', onclick: (e: Event) => {
      playersSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b === e.currentTarget));
      if (n === 3 && !three) { three = multiwayPanel(); two.after(three); }
      two.style.display = n === 2 ? '' : 'none';
      if (three) three.style.display = n === 3 ? '' : 'none';
    },
  }, `${n} players`)));
  two.append(
    h('div', { class: 'panel config' },
      h('div', { class: 'row wrap' }, field('Example', exampleSel), field('Board', board.el), field('Pot', pot), field('Eff. stack', stack), field('OOP seat', oopSeat), field('IP seat', ipSeat)),
      h('div', { class: 'ranges2' }, oop.el, ip.el),
      h('details', { class: 'tree-opts', open: true }, h('summary', null, 'Bet sizes & solver settings'),
        h('p', { class: 'note' }, 'Sizes: % of pot (e.g. "33,75"), "a" for all-in. Raises: "3x" of the bet, or % of pot after calling. Empty = no option.'),
        sizeTable,
        h('div', { class: 'row wrap' }, field('Tournament (ICM)', icmOn, 'grade on prize equity instead of chips')), icmBox,
        h('div', { class: 'row wrap' }, field('Raise cap / street', cap), field('Add all-in below SPR', allin), field('Max iterations', iters), field('Target exploitability %', target), field('Memory limit MB', memLimit))),
      h('div', { class: 'row' }, solveBtn, stopBtn, progressBar), status),
    h('div', { class: 'panel' }, browser));
  return h('section', { class: 'view solver' }, h('div', { class: 'row' }, playersSeg), two);
}
