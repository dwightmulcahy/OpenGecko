import { CLASS_COMBOS, COMBO_C1, COMBO_C2, NUM_COMBOS, classOfCombo, className } from '../engine/cards';
import type { NodeView } from '../engine/worker';
import { ACTION_COLORS, resolveSpot, type ChartSpot } from '../data/charts';
import { clear, fmt, h, pct, toast } from './dom';
import { RangeGrid } from './grid';
import { solverClient } from './client';
import { PLAYER, STREET, actionColor, session } from './session';
import { addStat, clearStats, getCharts, getStats, type Grade } from './store';
import { preflopTable, renderTable, SEATS, type Seat, type TableState } from './table';
import { SPOT_PRESETS, presetConfig } from '../data/spots';
import { cardsToString } from '../engine/cards';

const GRADE_TEXT: Record<Grade, string> = { perfect: 'Perfect', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake' };

function gradeOf(freq: number, maxFreq: number, evLossPct: number | null): Grade {
  if (freq >= 0.5 || freq >= maxFreq - 1e-6) return 'perfect';
  if (evLossPct === null) return freq >= 0.15 ? 'good' : freq > 0.001 ? 'inaccuracy' : 'mistake';
  if (evLossPct <= 1 || freq >= 0.15) return 'good';
  return evLossPct <= 5 ? 'inaccuracy' : 'mistake';
}

const weightedPick = (weights: ArrayLike<number>) => {
  let tot = 0;
  for (let i = 0; i < weights.length; i++) tot += weights[i];
  let x = Math.random() * tot;
  for (let i = 0; i < weights.length; i++) { x -= weights[i]; if (x <= 0 && weights[i] > 0) return i; }
  return -1;
};

export function trainerView(): HTMLElement {
  let mode: 'preflop' | 'postflop' = 'preflop';
  const stage = h('div', { class: 'drill' });
  const statsEl = h('div', { class: 'panel stats' });
  const modeSeg = h('div', { class: 'seg' });
  const spotFilter = h('select', { onchange: () => nextPreflop() });
  const newSpotBtn = h('button', { class: 'ghost sm', onclick: () => loadSpot('river') }, 'New random river');
  let keyHandler: ((e: KeyboardEvent) => void) | null = null;

  function renderMode() {
    clear(modeSeg, ...(['preflop', 'postflop'] as const).map((m) => h('button', { class: mode === m ? 'on' : '', onclick: () => { mode = m; renderMode(); next(); } }, m === 'preflop' ? 'Preflop drills' : 'Postflop drills')));
    spotFilter.style.display = mode === 'preflop' ? '' : 'none';
    newSpotBtn.style.display = mode === 'postflop' ? '' : 'none';
    clear(spotFilter, h('option', { value: '' }, 'All spots'), ...getCharts().map((s, i) => h('option', { value: String(i) }, s.name)));
  }
  const next = () => (mode === 'preflop' ? nextPreflop() : nextPostflop());

  // ------------------------------------------------------------ preflop
  function nextPreflop() {
    const charts = getCharts();
    const spot: ChartSpot = spotFilter.value ? charts[Number(spotFilter.value)] : charts[Math.floor(Math.random() * charts.length)];
    const res = resolveSpot(spot);
    const playable = new Float32Array(NUM_COMBOS).map((_, k) => (res.fold[k] < 0.999 ? 1 : 0));
    const combo = Math.random() < 0.75 ? weightedPick(playable) : Math.floor(Math.random() * NUM_COMBOS);
    const options = [...spot.actions.map((a, i) => ({ label: a.label, color: a.color, freq: res.actions[i][combo] })), { label: 'Fold', color: ACTION_COLORS.fold, freq: res.fold[combo] }];
    const scenario = spot.villain ? `${spot.villain} opens. Action is on you in the ${spot.hero}.` : `Folded to you in the ${spot.hero}.`;
    const answer = (i: number) => {
      const maxF = Math.max(...options.map((o) => o.freq));
      const grade = gradeOf(options[i].freq, maxF, null);
      addStat({ t: Date.now(), mode: 'preflop', category: spot.name, grade, evLoss: NaN });
      const [r, c] = classOfCombo(combo);
      const g = new RangeGrid();
      g.render((rr, cc) => {
        const ks = CLASS_COMBOS[rr * 13 + cc];
        const avg = (arr: Float32Array) => ks.reduce((s, k) => s + arr[k], 0) / ks.length;
        return { bars: [...spot.actions.map((a, ai) => ({ color: a.color, frac: avg(res.actions[ai]) })), { color: ACTION_COLORS.fold, frac: avg(res.fold) }] };
      });
      g.select(r, c);
      showResult(grade, options.map((o) => ({ ...o, ev: NaN })), i, h('div', { class: 'grid-wrap small' }, g.el), `${className(r, c)} in ${spot.name}`);
    };
    const hand = [COMBO_C1[combo], COMBO_C2[combo]];
    const table = preflopTable(spot.hero as Seat, hand, spot.villain as Seat | undefined, spot.villain === 'SB' ? 3 : 2.5);
    renderQuestion('6-max · 100bb · ' + spot.name, scenario, table, options, answer);
  }

  // ----------------------------------------------------------- postflop
  async function nextPostflop() {
    if (!session.solved) {
      clear(stage, h('div', { class: 'empty' }, h('h3', null, 'Pick a postflop spot'),
        h('p', { class: 'muted' }, 'Drills deal you random hands from a solved spot and grade you on GTO frequency and EV loss. A random river solves in about a second.'),
        h('div', { class: 'row center' },
          h('button', { class: 'primary', onclick: () => loadSpot('river') }, 'Random river · BTN vs BB'),
          ...SPOT_PRESETS().slice(1).map((p, i) => h('button', { class: 'ghost', onclick: () => loadSpot(i + 1) }, p.name))),
        h('p', { class: 'note' }, 'Or set up any spot in the Solver tab; the trainer uses whatever is loaded there.')));
      return;
    }
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    for (let tries = 0; tries < 40; tries++) {
      const hero = Math.random() < 0.5 ? 0 : 1;
      const path: number[] = [], line: string[] = [];
      let v: NodeView | null = null;
      for (let step = 0; step < 30; step++) {
        v = await solverClient.request<NodeView>({ type: 'node', path });
        if (v.kind === 'action') {
          const n = v.hands[v.player].length, reach = v.reach[v.player];
          if (v.player === hero && Math.random() < 0.5) break;
          const freq = v.actions.map((_, a) => { let s = 0; for (let i = 0; i < n; i++) s += reach[i] * v!.strategy![a * n + i]; return s; });
          const a = weightedPick(freq);
          if (a < 0) { v = null; break; }
          line.push(`${PLAYER(v.player)} ${v.actions[a].label}`);
          path.push(a);
        } else if (v.kind === 'chance') {
          const c = v.cards[Math.floor(Math.random() * v.cards.length)];
          line.push(`${STREET(v.board.length + 1)} dealt`);
          path.push(c);
        } else { v = null; break; }
      }
      if (!v || v.kind !== 'action' || v.player !== hero) continue;
      const hi = weightedPick(v.reach[hero]);
      if (hi < 0) continue;
      const nodeView = v;
      const n = nodeView.hands[hero].length, k = nodeView.hands[hero][hi];
      const evs = await solverClient.request<Float32Array[]>({ type: 'actionEVs', path });
      const options = nodeView.actions.map((a, ai) => ({ label: a.label, color: actionColor(a.kind, ai, nodeView.actions), freq: nodeView.strategy![ai * n + hi], ev: evs[ai][hi] }));
      const facing = nodeView.actions.some((a) => a.kind === 'fold');
      const category = `${STREET(nodeView.board.length)} · ${PLAYER(hero)} · ${facing ? 'facing a bet' : 'checked to / first in'}`;
      const answer = (i: number) => {
        const maxEV = Math.max(...options.map((o) => o.ev));
        const lossPct = Math.max(0, (100 * (maxEV - options[i].ev)) / nodeView.pot);
        const grade = gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), lossPct);
        addStat({ t: Date.now(), mode: 'postflop', category, grade, evLoss: lossPct });
        showResult(grade, options, i, null, `EV loss: ${fmt(maxEV - options[i].ev, 2)} (${fmt(lossPct, 2)}% of pot)`);
      };
      const seats = session.positions;
      const named = line.map((l) => l.replace(/^OOP/, seats[0]).replace(/^IP/, seats[1]));
      renderQuestion(`${STREET(nodeView.board.length)} · you are ${seats[hero]} (${PLAYER(hero)}) · pot ${fmt(nodeView.pot, 2)} bb`,
        named.length ? named.join(' → ') : `Start of the ${STREET(nodeView.board.length).toLowerCase()}.`,
        postflopTable(nodeView, hero, [COMBO_C1[k], COMBO_C2[k]], named), options, answer);
      return;
    }
    clear(stage, h('p', { class: 'err' }, 'Could not find a decision for you in this tree. Try a tree with more betting.'));
  }

  async function loadSpot(which: 'river' | number) {
    const preset = SPOT_PRESETS()[which === 'river' ? 0 : which];
    let board = preset.board;
    if (which === 'river') {
      const deck = [...Array(52).keys()];
      for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
      board = cardsToString(deck.slice(0, 5));
    }
    const cfg = presetConfig(preset, board);
    clear(stage, h('div', { class: 'empty' }, h('h3', null, `Solving ${preset.name.split(' · ')[0].toLowerCase()} spot…`), h('p', { class: 'muted solve-progress' }, 'Building tree')));
    session.set(false, null, NaN, undefined, 'trainer');
    try {
      await solverClient.request({ type: 'build', config: cfg, maxBytes: 1.5e9 });
      const res = await solverClient.request({ type: 'solve', maxIter: 300, targetPct: 0.5 }, (pr) => {
        const el = stage.querySelector('.solve-progress');
        if (el) el.textContent = `Iteration ${pr.iteration} · exploitability ${pr.exploitabilityPct.toFixed(2)}% of pot`;
      });
      session.set(true, cfg, res.exploitabilityPct, preset.positions, 'trainer');
      nextPostflop();
    } catch (e) {
      toast((e as Error).message, 'error');
      session.set(false, null, NaN, undefined, 'trainer');
    }
  }

  function postflopTable(v: NodeView, hero: number, heroCards: number[], line: string[]): TableState {
    const cfg = session.config!, [oopSeat, ipSeat] = session.positions;
    const heroSeat = hero === 0 ? oopSeat : ipSeat, villSeat = hero === 0 ? ipSeat : oopSeat;
    const base = Math.min(v.invested[0], v.invested[1]);
    const stackOf = (p: number) => cfg.effectiveStack - (v.invested[p] - cfg.startingPot / 2);
    const lastBy = (seat: Seat) => [...line].reverse().find((l) => l.startsWith(seat + ' '))?.slice(seat.length + 1);
    const seats: TableState['seats'] = {};
    for (const s of SEATS) seats[s] = { status: 'folded', stack: 100 };
    seats[heroSeat] = { status: 'hero', stack: stackOf(hero), bet: v.invested[hero] - base || undefined };
    seats[villSeat] = { status: 'villain', stack: stackOf(1 - hero), bet: v.invested[1 - hero] - base || undefined, action: lastBy(villSeat) };
    return { hero: heroSeat, seats, pot: 2 * base, board: v.board, heroCards, toAct: heroSeat };
  }

  // ------------------------------------------------------------- shared
  function renderQuestion(title: string, scenario: string, table: TableState,
    options: { label: string; color: string }[], answer: (i: number) => void) {
    const buttons = h('div', { class: 'actions big' }, ...options.map((o, i) => h('button', { class: 'act', style: `--c:${o.color}`, onclick: () => answer(i) },
      h('span', null, o.label), h('kbd', null, String(i + 1)))));
    const tableWrap = h('div', { class: 'table-wrap' });
    tableWrap.append(renderTable(table));
    clear(stage, h('div', { class: 'q-title' }, title), h('div', { class: 'q-scenario' }, scenario),
      tableWrap, buttons, h('div', { class: 'q-result' }));
    keyHandler = (e) => { const i = Number(e.key) - 1; if (i >= 0 && i < options.length) answer(i); };
  }

  function showResult(grade: Grade, options: { label: string; color: string; freq: number; ev: number }[], chosen: number, extra: HTMLElement | null, note: string) {
    const res = stage.querySelector('.q-result') as HTMLElement;
    stage.querySelectorAll<HTMLButtonElement>('.actions .act').forEach((b, i) => { b.disabled = true; if (i === chosen) b.classList.add('chosen'); });
    clear(res, h('div', { class: `verdict v-${grade}` }, GRADE_TEXT[grade]), h('div', { class: 'muted' }, note),
      h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'GTO freq'), h('th', null, 'EV')),
        ...options.map((o, i) => h('tr', { class: i === chosen ? 'chosen' : '' }, h('td', null, h('i', { class: 'dot', style: `background:${o.color}` }), o.label),
          h('td', null, pct(o.freq, 0)), h('td', null, fmt(o.ev, 2))))),
      extra, h('button', { class: 'primary', onclick: next }, 'Next hand ⏎'));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } };
    renderStats();
  }

  function renderStats() {
    const s = getStats();
    const ok = (g: Grade) => g === 'perfect' || g === 'good';
    const cats = new Map<string, { n: number; ok: number; loss: number; nl: number }>();
    for (const r of s) {
      const c = cats.get(r.category) ?? { n: 0, ok: 0, loss: 0, nl: 0 };
      c.n++; if (ok(r.grade)) c.ok++;
      if (Number.isFinite(r.evLoss)) { c.loss += r.evLoss; c.nl++; }
      cats.set(r.category, c);
    }
    const leaks = [...cats.entries()].filter(([, c]) => c.n >= 3).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 8);
    const post = s.filter((r) => Number.isFinite(r.evLoss));
    clear(statsEl, h('h3', null, 'Your stats'),
      h('div', { class: 'stat-tiles' },
        tile('Hands', String(s.length)),
        tile('Accuracy', s.length ? pct(s.filter((r) => ok(r.grade)).length / s.length, 0) : '–'),
        tile('Avg EV loss', post.length ? fmt(post.reduce((a, r) => a + r.evLoss, 0) / post.length, 2) + '% pot' : '–')),
      h('h4', null, 'Leak finder'),
      leaks.length ? h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Spot'), h('th', null, 'Hands'), h('th', null, 'Accuracy'), h('th', null, 'EV loss')),
        ...leaks.map(([name, c]) => h('tr', null, h('td', null, name), h('td', null, String(c.n)), h('td', null, pct(c.ok / c.n, 0)), h('td', null, c.nl ? fmt(c.loss / c.nl, 2) + '%' : '–'))))
        : h('p', { class: 'muted' }, 'Play at least 3 hands in a spot to see your weakest areas.'),
      s.length ? h('button', { class: 'ghost sm', onclick: () => { clearStats(); renderStats(); } }, 'Reset stats') : null);
  }

  document.addEventListener('keydown', (e) => {
    if (!stage.isConnected || stage.closest('.view')?.classList.contains('hidden')) return;
    if ((e.target as HTMLElement).matches('input,textarea,select')) return;
    keyHandler?.(e);
  });
  session.listeners.add(() => { if (mode === 'postflop' && session.source !== 'trainer') nextPostflop(); });

  renderMode(); nextPreflop(); renderStats();
  return h('section', { class: 'view trainer' },
    h('div', { class: 'panel' }, h('div', { class: 'row' }, modeSeg, spotFilter, newSpotBtn), stage),
    statsEl);
}

function tile(label: string, value: string) { return h('div', { class: 'tile' }, h('span', null, label), h('b', null, value)); }
