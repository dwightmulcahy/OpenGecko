import { CLASS_COMBOS, COMBO_C1, COMBO_C2, NUM_COMBOS, cardToString, cardsToString, classOfCombo, className } from '../engine/cards';
import { evaluate } from '../engine/evaluator';
import { emptyRange } from '../engine/range';
import type { NodeView } from '../engine/worker';
import type { EquityResult } from '../engine/equity';
import { ACTION_COLORS, resolveSpot, type ChartSpot } from '../data/charts';
import { SPOT_PRESETS, presetConfig } from '../data/spots';
import { clear, fmt, h, pct, toast } from './dom';
import { RangeGrid, heat } from './grid';
import { equityClient, solverClient } from './client';
import { PLAYER, STREET, actionColor, session } from './session';
import { addStat, clearStats, getCharts, getStats, onProgressChange, type DrillRecord, type Grade } from './store';
import { progressNote } from './account';
import { preflopFrames, preflopTable, renderTable, SEATS, type Seat, type TableState } from './table';
import { explainPostflop, explainPreflop, getRating, rate, resetRating } from './coach';
import { newHandId, saveHand, type HandRecord, type ReplayStep } from './history';
import { historyView } from './replayView';
import { PF_NODE_INFO, type PFResult } from '../engine/pushfold';
import { GRADE_LABEL } from '../learning/grading';
import { buildDecision, comboVsClass, configHash, familyKey, nutShare, postflopFamily, pushfoldFamily } from '../learning/capture';
import type { ActionRecord } from '../learning/types';
import { riskPremium } from '../learning/features';
import { clearSchedule, combosOfClass, dueReviews, encountersOf, patchRecordedDecision, recordDecision, scheduledCount, sessionId } from './learningStore';
import { PF_PRESETS, PF_SEATS, explainPushFold, pfFrames, pickClass, randomScenario, scenarioForFamily } from './pushfold';

const GRADE_TEXT: Record<Grade, string> = { perfect: 'Perfect', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake' };
const STREETS = ['Preflop', 'Flop', 'Turn', 'River'] as const;

function gradeOf(freq: number, maxFreq: number, evLossPct: number | null): Grade {
  if (freq >= 0.5 || freq >= maxFreq - 1e-6) return 'perfect';
  if (evLossPct === null) return freq >= 0.15 ? 'good' : freq > 0.001 ? 'inaccuracy' : 'mistake';
  if (evLossPct <= 1 || freq >= 0.15) return 'good';
  return evLossPct <= 5 ? 'inaccuracy' : 'mistake';
}
/** Shover and caller seats for the two-way push/fold calling nodes. */
const CALL_PAIRS: Partial<Record<string, [number, number]>> = { sbCallVsBtn: [0, 1], bbCallVsBtn: [0, 2], bbCallVsSb: [1, 2] };

const weightedPick = (weights: ArrayLike<number>) => {
  let tot = 0;
  for (let i = 0; i < weights.length; i++) tot += weights[i];
  let x = Math.random() * tot;
  for (let i = 0; i < weights.length; i++) { x -= weights[i]; if (x <= 0 && weights[i] > 0) return i; }
  return -1;
};

const comboCards = (k: number) => [COMBO_C1[k], COMBO_C2[k]];
const streetOf = (board: number[]) => STREET(board.length) as DrillRecord['street'];

interface Option { label: string; kind: string; color: string; freq: number; ev: number }
interface ResultArgs {
  grade: Grade; options: Option[]; chosen: number; note: string;
  /** Six-level grade label from the learning engine; falls back to the four-level text. */
  label?: string;
  explain: Promise<string[]>; extra?: HTMLElement | null; review: boolean;
  next: { label: string; run: () => void };
  street: string; position: string;
  /** Header for the EV column (default "EV (bb)"). */
  evLabel?: string;
}
interface HandState {
  path: number[]; hero: number; hi: number; vi: number; heroCards: number[]; villCards: number[];
  line: string[]; decisions: { grade: Grade; loss: number }[]; lastActor: number;
  record: HandRecord;
}

export function trainerView(): HTMLElement {
  let mode: 'preflop' | 'postflop' | 'pushfold' | 'history' = 'preflop';
  let pendingQ: { title: string; scenario: string; table: TableState } | null = null;
  let questionSeq = 0;
  const ANIM_KEY = 'opengecko.animate.v1';
  const animateOn = () => { try { return localStorage.getItem(ANIM_KEY) !== '0'; } catch { return true; } };
  const animToggle = h('label', { class: 'toggle', title: 'Replay the folds and bets before each decision' },
    h('input', { type: 'checkbox', checked: animateOn(), onchange: (e: Event) => { try { localStorage.setItem(ANIM_KEY, (e.target as HTMLInputElement).checked ? '1' : '0'); } catch { /* ignore */ } } }),
    ' Animate action');
  let fullHand = false;
  let hand: HandState | null = null;
  let lastDelta = 0;
  let readyAt = 0; // when the current question's buttons unlocked (decision time excludes animation)
  const decisionMs = () => (readyAt ? Math.round(performance.now() - readyAt) : null);
  const actionsOf = (opts: Option[]): ActionRecord[] => opts.map((o) => ({ label: o.label, kind: o.kind, freq: Number.isFinite(o.freq) ? o.freq : null, ev: Number.isFinite(o.ev) ? o.ev : null }));
  /** Records a learning-engine decision; never lets a capture bug break the drill. */
  const capture = (build: () => Parameters<typeof buildDecision>[0]) => {
    try { const d = buildDecision(build()); recordDecision(d); return d; } catch (e) { console.warn('learning capture failed', e); return null; }
  };
  const stage = h('div', { class: 'drill' });
  const statsEl = h('div', { class: 'panel stats' });
  const modeSeg = h('div', { class: 'seg' });
  const spotFilter = h('select', { onchange: () => nextPreflop() });
  const pfPresetSel = h('select', { onchange: () => nextPushFold() }, h('option', { value: '' }, 'All tournament spots'),
    ...PF_PRESETS.map((p) => h('option', { value: p.id }, p.name)));
  const newSpotBtn = h('button', { class: 'ghost sm', onclick: () => loadSpot('river') }, 'New random river');
  const fullToggle = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', onchange: (e: Event) => { fullHand = (e.target as HTMLInputElement).checked; nextPostflop(); } }), ' Play full hands');
  let keyHandler: ((e: KeyboardEvent) => void) | null = null;

  const treeKey = () => (session.config ? `${cardsToString(session.config.board)}|${session.config.startingPot}|${session.config.effectiveStack}` : '');

  function renderMode() {
    const labels = { preflop: 'Preflop drills', postflop: 'Postflop drills', pushfold: 'Push/fold (ICM)', history: 'History' } as const;
    pfPresetSel.style.display = mode === 'pushfold' ? '' : 'none';
    clear(modeSeg, ...(['preflop', 'postflop', 'pushfold', 'history'] as const).map((m) => h('button', { class: mode === m ? 'on' : '', onclick: () => { mode = m; renderMode(); next(); } }, labels[m])));
    spotFilter.style.display = mode === 'preflop' ? '' : 'none';
    newSpotBtn.style.display = fullToggle.style.display = mode === 'postflop' ? '' : 'none';
    clear(spotFilter, h('option', { value: '' }, 'All spots'), ...getCharts().map((s, i) => h('option', { value: String(i) }, s.name)));
  }
  const next = () => (mode === 'preflop' ? nextPreflop() : mode === 'postflop' ? nextPostflop() : mode === 'pushfold' ? nextPushFold() : showHistory());
  function showHistory() {
    hand = null;
    keyHandler = null;
    clear(stage, historyView((f) => { keyHandler = f; }));
  }

  // ------------------------------------------------------------ preflop
  function nextPreflop() {
    const charts = getCharts();
    const filtered = spotFilter.value ? charts[Number(spotFilter.value)] : null;
    // a due concept review in this spot family: same spot and hand class, fresh suits
    const dueFam = dueReviews((it) => it.kind === 'preflop').map((it) => it.familyKey.split(':'))
      .find(([, id]) => charts.some((s) => s.id === id) && (!filtered || filtered.id === id));
    const due = !!dueFam;
    let spot: ChartSpot, combo: number;
    const classCombos = dueFam ? combosOfClass(dueFam[2]) : [];
    if (dueFam && classCombos.length) { spot = charts.find((s) => s.id === dueFam[1])!; combo = classCombos[Math.floor(Math.random() * classCombos.length)]; }
    else {
      spot = filtered ?? charts[Math.floor(Math.random() * charts.length)];
      const res0 = resolveSpot(spot);
      const playable = new Float32Array(NUM_COMBOS).map((_, k) => (res0.fold[k] < 0.999 ? 1 : 0));
      combo = Math.random() < 0.75 ? weightedPick(playable) : Math.floor(Math.random() * NUM_COMBOS);
    }
    const res = resolveSpot(spot);
    const options: Option[] = [...spot.actions.map((a, i) => ({ label: a.label, kind: i === 0 ? 'raise' : 'call', color: a.color, freq: res.actions[i][combo], ev: NaN })),
      { label: 'Fold', kind: 'fold', color: ACTION_COLORS.fold, freq: res.fold[combo], ev: NaN }];
    const scenario = spot.villain ? `${spot.villain} opens. Action is on you in the ${spot.hero}.` : `Folded to you in the ${spot.hero}.`;
    const heroCards = comboCards(combo);
    const [r, c] = classOfCombo(combo);

    const answer = (i: number) => {
      const cls = className(r, c), fam = [spot.id, cls];
      const clsIdx = new Int16Array(NUM_COMBOS).map((_, k) => { const [a, b] = classOfCombo(k); return a * 13 + b; });
      const d = capture(() => ({
        kind: 'preflop', sessionId, key: `${spot.id}:${combo}`, family: fam, actions: actionsOf(options), chosen: i,
        spot: { street: 'preflop', heroPos: spot.hero, villainPos: spot.villain ?? null, players: spot.villain ? 2 : 6, effStackBb: 100,
          potBb: spot.villain ? 1.5 + open : 1.5, facingBb: spot.villain ? open - (spot.hero === 'BB' ? 1 : spot.hero === 'SB' ? 0.5 : 0) : 0,
          line: spot.villain ? [`${spot.villain} Raise ${open}`] : [], heroCards, handClass: cls, spotId: spot.id, spotGroup: spot.group,
          comboVsClass: comboVsClass([...res.actions, res.fold], new Float32Array(NUM_COMBOS).fill(1), clsIdx, combo) },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`preflop:${fam.join(':')}`),
        solver: { engine: 'chart', version: '1', configHash: configHash(spot.id) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), null);
      record({ t: Date.now(), mode: 'preflop', category: spot.name, grade, evLoss: NaN, street: 'Preflop', position: spot.hero, potType: spot.group, review: due }, d?.grade === 'unscorable');
      const g = new RangeGrid();
      g.render((rr, cc) => {
        const ks = CLASS_COMBOS[rr * 13 + cc];
        const avg = (arr: Float32Array) => ks.reduce((s, k) => s + arr[k], 0) / ks.length;
        return { bars: [...spot.actions.map((a, ai) => ({ color: a.color, frac: avg(res.actions[ai]) })), { color: ACTION_COLORS.fold, frac: avg(res.fold) }] };
      });
      g.select(r, c);
      const share = [...res.actions, res.fold].map((a) => a.reduce((s, v) => s + v, 0) / NUM_COMBOS);
      const explain = (async () => {
        let eq: number | null = null;
        const opener = spot.villain ? charts.find((s) => s.id === `rfi-${spot.villain!.toLowerCase()}`) : undefined;
        if (opener) {
          const heroR = emptyRange(); heroR[combo] = 1;
          try {
            const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, resolveSpot(opener).actions[0]], board: [], dead: [], samples: 30_000 });
            eq = e.equity[0];
          } catch { /* explanation works without equity */ }
        }
        return explainPreflop(className(r, c), spot.hero, spot.villain, options, share, eq);
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, options, chosen: i, note: `${className(r, c)} in ${spot.name}`, explain, review: due, street: 'Preflop', position: spot.hero,
        extra: h('div', null, h('h4', null, 'Whole range'), h('div', { class: 'grid-wrap small' }, g.el)),
        next: { label: 'Next hand', run: next } });
    };
    const open = spot.villain === 'SB' ? 3 : 2.5;
    const table = preflopTable(spot.hero as Seat, heroCards, spot.villain as Seat | undefined, open);
    const prompt = spot.villain
      ? [seatTag(spot.villain, 'villain'), ` opens ${open} bb `, h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(spot.hero, 'hero')]
      : ['Folded to you ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(spot.hero, 'hero')];
    renderQuestion('6-max · 100bb · ' + spot.name, scenario, table, options, answer, false, prompt,
      preflopFrames(spot.hero as Seat, heroCards, spot.villain as Seat | undefined, open));
  }

  // ---------------------------------------------------------- push/fold
  async function nextPushFold() {
    hand = null;
    clear(stage, h('p', { class: 'muted' }, 'Solving the push/fold equilibrium…'));
    const dueFam = dueReviews((it) => it.kind === 'pushfold' && (!pfPresetSel.value || it.familyKey.split(':')[1] === pfPresetSel.value))[0]?.familyKey;
    const sc = (dueFam && scenarioForFamily(dueFam)) || randomScenario(pfPresetSel.value);
    const cfg = { stacks: sc.stacks, payouts: sc.preset.payouts };
    let icmR: PFResult, chipR: PFResult;
    try {
      [icmR, chipR] = await Promise.all([
        equityClient.request<PFResult>({ type: 'pushfold', config: { ...cfg, mode: 'icm' } }),
        solverClient.request<PFResult>({ type: 'pushfold', config: { ...cfg, mode: 'chip' } }),
      ]);
    } catch (e) { clear(stage, h('p', { class: 'err' }, (e as Error).message)); return; }
    const info = PF_NODE_INFO[sc.node], heroSeat = PF_SEATS[info.hero];
    const ci = pickClass(icmR.strategy[sc.node], chipR.strategy[sc.node]);
    const combos = CLASS_COMBOS[ci], combo = combos[Math.floor(Math.random() * combos.length)];
    const heroCards = comboCards(combo);
    const [r, c] = [Math.floor(ci / 13), ci % 13];
    const name = className(r, c);
    const pushFreq = icmR.strategy[sc.node][ci];
    const [evFold, evAct] = [icmR.ev[sc.node][0][ci], icmR.ev[sc.node][1][ci]];
    const options: Option[] = [
      { label: 'Fold', kind: 'fold', color: ACTION_COLORS.fold, freq: 1 - pushFreq, ev: evFold * 100 },
      { label: info.act === 'Push' ? 'All-in' : 'Call', kind: info.act === 'Push' ? 'allin' : 'call', color: info.act === 'Push' ? ACTION_COLORS.allin : ACTION_COLORS.call, freq: pushFreq, ev: evAct * 100 },
    ];
    const answer = (i: number) => {
      const lossPool = Math.max(0, Math.max(options[0].ev, options[1].ev) - options[i].ev); // % of the prize pool
      // 0.2% of the pool ≈ "good", 1% ≈ "inaccuracy" (scaled onto the shared grading thresholds)
      const eff = Math.min(...sc.stacks), fam = pushfoldFamily(sc.preset.id, sc.node, sc.stacks[info.hero]);
      const d = capture(() => ({
        kind: 'pushfold', sessionId, key: `${sc.preset.id}:${sc.node}:${sc.stacks.join('-')}:${name}`, family: fam, actions: actionsOf(options), chosen: i,
        spot: { street: 'preflop', heroPos: heroSeat, players: 3, effStackBb: eff, potBb: 1.5, heroCards, handClass: name, spotGroup: sc.preset.id,
          icm: { payouts: [...sc.preset.payouts], stacks: [...sc.stacks], node: sc.node, chipFreq: chipR.strategy[sc.node][ci], icmFreq: pushFreq,
            riskPremium: CALL_PAIRS[sc.node] ? riskPremium(sc.stacks, sc.preset.payouts, ...CALL_PAIRS[sc.node]!) : null } },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`pushfold:${fam.join(':')}`),
        solver: { engine: 'pushfold-fp', version: '1', configHash: configHash(cfg) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(options[0].freq, options[1].freq), lossPool * 5);
      record({ t: Date.now(), mode: 'preflop', category: `Push/fold · ${info.label}`, grade, evLoss: NaN, street: 'Preflop', position: heroSeat, potType: `Push/fold · ${sc.preset.short}`, review: false }, d?.grade === 'unscorable');
      const villainIdx = sc.node === 'sbCallVsBtn' || sc.node === 'bbCallVsBtn' || sc.node === 'bbOvercall' ? 'btnPush' : sc.node === 'bbCallVsSb' ? 'sbPush' : null;
      const explain = (async () => {
        let eq: number | null = null;
        if (villainIdx) {
          const s = icmR.strategy[villainIdx];
          const vill = emptyRange();
          for (let k = 0; k < 169; k++) for (const kk of CLASS_COMBOS[k]) vill[kk] = s[k];
          const heroR = emptyRange(); heroR[combo] = 1;
          try { eq = (await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, vill], board: [], dead: [], samples: 30_000 })).equity[0]; } catch { /* optional */ }
        }
        return explainPushFold(sc, name, icmR, chipR, ci, eq);
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, options, chosen: i, review: false, explain, street: 'Preflop', position: heroSeat,
        note: `Prize-pool equity lost: ${fmt(lossPool, 2)}% of the pool`, evLabel: 'Equity (% of pool)',
        extra: compareGrids(icmR.strategy[sc.node], chipR.strategy[sc.node], ci, info.act),
        next: { label: 'Next hand', run: next } });
    };
    const { frames, final } = pfFrames(sc, heroCards);
    const prior = sc.node === 'sbCallVsBtn' || sc.node === 'bbCallVsBtn' ? ['BTN', sc.stacks[0]] as const : sc.node === 'bbCallVsSb' ? ['SB', sc.stacks[1]] as const : null;
    const prompt = sc.node === 'bbOvercall'
      ? [seatTag('BTN', 'villain'), ` shoves ${sc.stacks[0]} bb, `, seatTag('SB', 'villain'), ' calls ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')]
      : prior
      ? [seatTag(prior[0], 'villain'), ` shoves ${prior[1]} bb `, h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')]
      : [sc.node === 'sbPush' ? 'BTN folds ' : 'First to act ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')];
    renderQuestion(`${sc.preset.name} · stacks ${sc.stacks.join(' / ')} bb`, `${info.label}, ${sc.preset.short}`, final, options, answer, false, prompt, frames);
  }

  function compareGrids(icmS: Float32Array, chipS: Float32Array, ci: number, act: string): HTMLElement {
    const make = (s: Float32Array, title: string) => {
      const g = new RangeGrid();
      g.render((r, c) => ({ bars: [{ color: act === 'Push' ? ACTION_COLORS.allin : ACTION_COLORS.call, frac: s[r * 13 + c] }, { color: ACTION_COLORS.fold, frac: 1 - s[r * 13 + c] }] }));
      g.select(Math.floor(ci / 13), ci % 13);
      return h('div', null, h('h4', null, title), h('div', { class: 'grid-wrap small' }, g.el));
    };
    return h('div', { class: 'pf-compare' }, make(icmS, `ICM ${act.toLowerCase()} range`), make(chipS, `Chip EV ${act.toLowerCase()} range`));
  }

  // ----------------------------------------------------------- postflop
  async function nextPostflop() {
    hand = null;
    if (!session.solved) {
      clear(stage, h('div', { class: 'empty' }, h('h3', null, 'Pick a postflop spot'),
        h('p', { class: 'muted' }, 'Drills deal you random hands from a solved spot and grade you on GTO frequency and EV loss. A random river solves in about a second.'),
        h('div', { class: 'row center' },
          h('button', { class: 'primary', onclick: () => loadSpot('river') }, 'Random river · BTN vs BB'),
          ...SPOT_PRESETS().slice(1).map((p, i) => h('button', { class: 'ghost', onclick: () => loadSpot(i + 1) }, p.name))),
        h('p', { class: 'note' }, 'Or set up any spot in the Solver tab; the trainer uses whatever is loaded there.')));
      return;
    }
    if (fullHand) return startFullHand();
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    // due concept reviews: prefer a decision from one of their families (the exact hand never repeats)
    const dueFams = new Set(dueReviews((it) => it.kind === 'postflop').map((it) => it.familyKey));
    let fallback: Parameters<typeof presentDecision> | null = null;
    for (let tries = 0, found = 0; tries < 40; tries++) {
      const hero = Math.random() < 0.5 ? 0 : 1;
      const path: number[] = [], line: string[] = [];
      let v: NodeView | null = null;
      for (let step = 0; step < 30; step++) {
        v = await node(path);
        if (v.kind === 'action') {
          if (v.player === hero && Math.random() < 0.5) break;
          const a = weightedPick(rangeFreqs(v));
          if (a < 0) { v = null; break; }
          line.push(`${seatOf(v.player)} ${v.actions[a].label}`);
          path.push(a);
        } else if (v.kind === 'chance') {
          const c = v.cards[Math.floor(Math.random() * v.cards.length)];
          line.push(`${STREET(v.board.length + 1)} ${cardToString(c)}`);
          path.push(c);
        } else { v = null; break; }
      }
      if (!v || v.kind !== 'action' || v.player !== hero) continue;
      const hi = weightedPick(v.reach[hero]);
      if (hi < 0) continue;
      const fam = familyKey('postflop', postflopFamily(streetOf(v.board)!.toLowerCase(), seatOf(hero), line, v.board));
      if (dueFams.has(fam)) return presentDecision(v, path, line, hero, hi, true);
      fallback ??= [v, path, line, hero, hi, false];
      if (!dueFams.size || ++found >= 12) break;
    }
    if (fallback) return presentDecision(...fallback);
    clear(stage, h('p', { class: 'err' }, 'Could not find a decision for you in this tree. Try a tree with more betting.'));
  }

  /** One graded decision. In full-hand mode `full.onDone` continues the hand with the chosen action. */
  async function presentDecision(v: NodeView, path: number[], line: string[], hero: number, hi: number, review: boolean,
    full?: { onDone: (chosen: number) => void }) {
    const n = v.hands[hero].length, k = v.hands[hero][hi], heroCards = comboCards(k);
    const evs = await solverClient.request<Float32Array[]>({ type: 'actionEVs', path });
    const options: Option[] = v.actions.map((a, ai) => ({ label: a.label, kind: a.kind, color: actionColor(a.kind, ai, v.actions), freq: v.strategy![ai * n + hi], ev: evs[ai][hi] }));
    const facing = Math.max(0, v.invested[1 - hero] - v.invested[hero]);
    const street = streetOf(v.board)!;
    const category = `${street} · ${PLAYER(hero)} · ${facing ? 'facing a bet' : 'checked to / first in'}`;
    const cfg = session.config!;
    const spr = cfg.effectiveStack / cfg.startingPot;
    const potType = spr > 8 ? 'Single-raised pot' : spr > 2.5 ? '3-bet pot' : '4-bet+ pot';

    const answer = (i: number) => {
      const valid = options.filter((o) => Number.isFinite(o.ev));
      const maxEV = valid.length ? Math.max(...valid.map((o) => o.ev)) : NaN;
      const loss = Number.isFinite(maxEV) && Number.isFinite(options[i].ev) ? Math.max(0, maxEV - options[i].ev) : 0;
      const lossPct = (100 * loss) / v.pot;
      const posH = seatOf(hero), fam = postflopFamily(street.toLowerCase(), posH, line, v.board);
      const heroClass = (() => { const [a, b] = classOfCombo(k); return className(a, b); })();
      const clsOf = v.hands[hero].map((kk) => { const [a, b] = classOfCombo(kk); return a * 13 + b; });
      const d = capture(() => ({
        kind: 'postflop', sessionId, key: `${treeKey()}:${path.join('.')}:${hero}:${k}`, family: fam, actions: actionsOf(options), chosen: i,
        normPot: v.pot,
        spot: { heroPos: posH, villainPos: seatOf(1 - hero), effStackBb: cfg.effectiveStack, potBb: v.pot, spr: spr, board: [...v.board], line: [...line],
          facingBb: facing, heroCards, handClass: heroClass, spotGroup: potType,
          comboVsClass: comboVsClass(v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n)), v.reach[hero], clsOf, hi) },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`postflop:${fam.join(':')}`),
        solver: { engine: 'dcfr', version: '1', configHash: configHash(cfg), ...(Number.isFinite(session.exploitabilityPct) ? { exploitabilityPct: session.exploitabilityPct } : {}) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), lossPct);
      record({ t: Date.now(), mode: 'postflop', category, grade, evLoss: lossPct, street, position: seatOf(hero), potType, review }, d?.grade === 'unscorable');
      if (hand) hand.decisions.push({ grade, loss });
      if (d) void (async () => { // range-vs-range features, filled in after the answer
        try {
          const heroRange = emptyRange(), villRange = emptyRange();
          v.hands[hero].forEach((kk, j) => { heroRange[kk] = v.reach[hero][j]; });
          v.hands[1 - hero].forEach((kk, j) => { villRange[kk] = v.reach[1 - hero][j]; });
          const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroRange, villRange], board: v.board, dead: [] });
          const nh = e.perHand ? nutShare(e.perHand[0], heroRange) : null, nv = e.perHand ? nutShare(e.perHand[1], villRange) : null;
          patchRecordedDecision(d.id, { spot: { rangeEquity: [e.equity[0], e.equity[1]], nutShare: nh !== null && nv !== null ? [nh, nv] : null } });
        } catch { /* features stay null */ }
      })();
      const freqs = rangeFreqs(v), tot = freqs.reduce((a, b) => a + b, 0);
      const explain = (async () => {
        let equity: number | null = null;
        try {
          const heroR = emptyRange(); heroR[k] = 1;
          const vill = emptyRange();
          v.hands[1 - hero].forEach((kk, j) => { vill[kk] = v.reach[1 - hero][j]; });
          const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, vill], board: v.board, dead: [] });
          equity = Number.isFinite(e.equity[0]) ? e.equity[0] : null;
          if (d && equity !== null) patchRecordedDecision(d.id, { spot: { heroEquity: equity } });
        } catch { /* no equity line */ }
        return explainPostflop({ heroCards, board: v.board, villain: seatOf(1 - hero), options, chosen: i, equity, facing, pot: v.pot,
          rangeFreqs: tot ? v.actions.map((a, ai) => ({ label: a.label, freq: freqs[ai] / tot })) : undefined });
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, options, chosen: i, review, explain, street, position: seatOf(hero),
        note: `EV loss: ${fmt(loss, 2)} bb (${fmt(lossPct, 2)}% of pot)`,
        extra: rangeGrid(v, hero, k),
        next: full ? { label: 'Continue hand', run: () => full.onDone(i) } : { label: 'Next hand', run: next } });
    };
    // Actions on the current street (line and path entries line up one to one)
    let streetStart = 0;
    line.forEach((l, j) => { if (/^(Flop|Turn|River) /.test(l)) streetStart = j + 1; });
    const villSeat = seatOf(1 - hero);
    const lastVill = line.slice(streetStart).reverse().find((l) => l.startsWith(villSeat + ' '));
    const prompt = [
      ...(lastVill ? [seatTag(villSeat, 'villain'), ' ' + verb(lastVill.slice(villSeat.length + 1)) + ' ']
        : [`${street === 'Flop' ? 'Flop' : street} dealt `]),
      h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(seatOf(hero), 'hero'),
    ];
    const frames: TableState[] = [];
    if (animateOn() && path.length > streetStart) {
      const first = await node(path.slice(0, streetStart));
      frames.push(postflopTable(first, hero, heroCards, line.slice(0, streetStart), { toAct: seatOf(first.player) }));
      for (let j = streetStart; j < path.length; j++) {
        const after = await node(path.slice(0, j + 1));
        const actor = line[j].split(' ')[0] as Seat;
        frames.push(postflopTable(after, hero, heroCards, line.slice(0, j + 1), { justActed: actor, toAct: after.kind === 'action' ? seatOf(after.player) : undefined }));
      }
    }
    renderQuestion(`${street} · you are ${seatOf(hero)} (${PLAYER(hero)}) · pot ${fmt(v.pot, 2)} bb`,
      line.length ? line.join(' → ') : `Start of the ${street.toLowerCase()}.`,
      postflopTable(v, hero, heroCards, line, {}), options, answer, false, prompt, frames);
  }

  // ------------------------------------------------------- full hands
  async function startFullHand() {
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    const root = await node([]);
    const hero = Math.random() < 0.5 ? 0 : 1, vill = 1 - hero;
    const hi = weightedPick(root.reach[hero]);
    if (hi < 0) { clear(stage, h('p', { class: 'err' }, 'Could not deal a hand from this spot.')); return; }
    const heroCards = comboCards(root.hands[hero][hi]);
    const vw = Float32Array.from(root.reach[vill], (w, j) => (comboCards(root.hands[vill][j]).some((c) => heroCards.includes(c)) ? 0 : w));
    const vi = weightedPick(vw);
    if (vi < 0) { clear(stage, h('p', { class: 'err' }, 'Could not deal a hand from this spot.')); return; }
    hand = { path: [], hero, hi, vi, heroCards, villCards: comboCards(root.hands[vill][vi]), line: [], decisions: [], lastActor: -1,
      record: { id: newHandId(), t: Date.now(), kind: 'full', title: `Full hand · ${seatOf(hero)} vs ${seatOf(vill)} · ${cardsToString(heroCards)}`, steps: [] } };
    advance();
  }

  async function advance() {
    const st = hand!;
    for (let guard = 0; guard < 60; guard++) {
      const v = await node(st.path);
      if (v.kind === 'action' && v.player === st.hero) {
        return presentDecision(v, st.path, st.line, st.hero, st.hi, false, {
          onDone: (chosen) => { st.line.push(`${seatOf(st.hero)} ${v.actions[chosen].label}`); st.path.push(chosen); st.lastActor = st.hero; advance(); },
        });
      }
      if (v.kind === 'action') {
        const n = v.hands[v.player].length;
        const a = Math.max(0, weightedPick(v.actions.map((_, ai) => v.strategy![ai * n + st.vi])));
        st.line.push(`${seatOf(v.player)} ${v.actions[a].label}`);
        st.path.push(a); st.lastActor = v.player;
        continue;
      }
      if (v.kind === 'chance') {
        const dead = [...st.heroCards, ...st.villCards];
        const live = v.cards.filter((c) => !dead.includes(c));
        const c = live[Math.floor(Math.random() * live.length)];
        st.line.push(`${STREET(v.board.length + 1)} ${cardToString(c)}`);
        st.path.push(c);
        continue;
      }
      return finishHand(v);
    }
  }

  function finishHand(v: NodeView) {
    const st = hand!;
    const vill = 1 - st.hero;
    let banner: string, reveal = false;
    if (v.kind === 'fold') {
      banner = `${seatOf(1 - st.lastActor)} wins ${fmt(v.invested[0] + v.invested[1], 1)} bb`;
    } else {
      reveal = true;
      const hs = evaluate([...st.heroCards, ...v.board]), vs = evaluate([...st.villCards, ...v.board]);
      banner = hs === vs ? `Split pot ${fmt(v.pot, 1)} bb` : `${seatOf(hs > vs ? st.hero : vill)} wins ${fmt(v.pot, 1)} bb`;
    }
    const table = postflopTable(v, st.hero, st.heroCards, st.line, { villainCards: reveal ? st.villCards : undefined, banner, toAct: undefined });
    const tw = h('div', { class: 'table-wrap' }); tw.append(renderTable(table));
    st.record.end = { table, banner, line: st.line.join(' → ') };
    saveHand(st.record);
    const loss = st.decisions.reduce((a, d) => a + d.loss, 0);
    const count = (g: Grade) => st.decisions.filter((d) => d.grade === g).length;
    clear(stage, h('div', { class: 'q-title' }, 'Hand complete'), h('div', { class: 'q-scenario' }, st.line.join(' → ')), tw,
      h('div', { class: 'hand-summary' },
        h('div', { class: 'stat-tiles' }, tile('Decisions', String(st.decisions.length)), tile('Total EV loss', `${fmt(loss, 2)} bb`),
          tile('Good / misses', `${count('perfect') + count('good')} / ${count('inaccuracy') + count('mistake')}`)),
        h('p', { class: 'muted' }, 'The result comes from one random runout; judge your decisions by EV loss, not by who won the pot.'),
        h('button', { class: 'primary', onclick: next }, 'Next hand ⏎')));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } };
  }

  // --------------------------------------------------------- helpers
  const node = (path: number[]) => solverClient.request<NodeView>({ type: 'node', path });
  const seatOf = (p: number) => session.positions[p];

  /** Reach-weighted action frequencies of the acting player's whole range. */
  function rangeFreqs(v: NodeView): number[] {
    const n = v.hands[v.player].length, reach = v.reach[v.player];
    return v.actions.map((_, a) => { let s = 0; for (let i = 0; i < n; i++) s += reach[i] * v.strategy![a * n + i]; return s; });
  }

  async function describePath(path: number[]): Promise<string[]> {
    const line: string[] = [];
    for (let i = 0; i < path.length; i++) {
      const v = await node(path.slice(0, i));
      line.push(v.kind === 'chance' ? `${STREET(v.board.length + 1)} ${cardToString(path[i])}` : `${seatOf(v.player)} ${v.actions[path[i]].label}`);
    }
    return line;
  }

  function rangeGrid(v: NodeView, hero: number, k: number): HTMLElement {
    const n = v.hands[hero].length;
    const cellOf = Int32Array.from(v.hands[hero], (kk) => { const [r, c] = classOfCombo(kk); return r * 13 + c; });
    const g = new RangeGrid();
    g.render((r, c) => {
      const cell = r * 13 + c;
      let reach = 0;
      const by = v.actions.map(() => 0);
      cellOf.forEach((x, i) => {
        if (x !== cell || v.reach[hero][i] <= 0) return;
        reach += v.reach[hero][i];
        v.actions.forEach((_, a) => { by[a] += v.reach[hero][i] * v.strategy![a * n + i]; });
      });
      if (!reach) return { fill: 0, dim: true };
      return { fill: reach / CLASS_COMBOS[cell].length, bars: v.actions.map((a, ai) => ({ color: actionColor(a.kind, ai, v.actions), frac: by[ai] / reach })) };
    });
    const [r, c] = classOfCombo(k);
    g.select(r, c);
    return h('div', null, h('h4', null, 'Your whole range here'), h('div', { class: 'grid-wrap small' }, g.el));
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
    } catch (e) {
      toast((e as Error).message, 'error');
      session.set(false, null, NaN, undefined, 'trainer');
    }
    nextPostflop();
  }

  function postflopTable(v: NodeView, hero: number, heroCards: number[], line: string[], extra: Partial<TableState>): TableState {
    const cfg = session.config!, [oopSeat, ipSeat] = session.positions;
    const heroSeat = hero === 0 ? oopSeat : ipSeat, villSeat = hero === 0 ? ipSeat : oopSeat;
    const base = Math.min(v.invested[0], v.invested[1]);
    const stackOf = (p: number) => cfg.effectiveStack - (v.invested[p] - cfg.startingPot / 2);
    const lastBy = (seat: Seat) => [...line].reverse().find((l) => l.startsWith(seat + ' '))?.slice(seat.length + 1);
    const seats: TableState['seats'] = {};
    for (const s of SEATS) seats[s] = { status: 'folded', stack: 100 };
    seats[heroSeat] = { status: 'hero', stack: stackOf(hero), bet: v.invested[hero] - base || undefined };
    seats[villSeat] = { status: 'villain', stack: stackOf(1 - hero), bet: v.invested[1 - hero] - base || undefined, action: lastBy(villSeat) };
    return { hero: heroSeat, seats, pot: 2 * base, board: v.board, heroCards, toAct: heroSeat, ...extra };
  }

  // ------------------------------------------------------------- shared
  /** Stats + rating. Unscorable decisions (noisy or missing solver data) don't move the rating. */
  function record(r: DrillRecord, unscored = false) {
    addStat(r);
    lastDelta = unscored ? 0 : rate(r.grade).delta;
  }

  /**
   * Shows a decision. `prompt` is the highlighted "what happened, your move" line; `frames`
   * (optional) replay the action leading up to it on the table before the buttons unlock.
   */
  function renderQuestion(title: string, scenario: string, table: TableState,
    options: { label: string; color: string }[], answer: (i: number) => void, review: boolean,
    prompt?: (string | Node)[], frames: TableState[] = []) {
    const buttons = h('div', { class: 'actions big' }, ...options.map((o, i) => h('button', { class: 'act', style: `--c:${o.color}`, onclick: () => answer(i) },
      h('span', null, o.label), h('kbd', null, String(i + 1)))));
    const tableWrap = h('div', { class: 'table-wrap' });
    pendingQ = { title, scenario, table };
    const token = ++questionSeq;
    readyAt = 0;
    const ready = () => {
      if (token !== questionSeq) return;
      tableWrap.replaceChildren(renderTable(table));
      tableWrap.onclick = null;
      buttons.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      promptEl.classList.add('live');
      readyAt = performance.now();
      keyHandler = (e) => { const i = Number(e.key) - 1; if (i >= 0 && i < options.length) answer(i); };
    };
    const promptEl = h('div', { class: 'q-prompt' }, ...(prompt ?? [scenario]));
    // The review badge always takes its slot (hidden when unused) so the table never shifts.
    clear(stage, h('div', { class: 'q-head' },
      h('div', { class: 'review-badge' + (review ? '' : ' slot-hidden') }, 'Review: you missed this spot earlier'),
      h('div', { class: 'q-title' }, title)),
      promptEl, tableWrap, buttons, h('div', { class: 'q-result' }));
    const animate = animateOn() && frames.length > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!animate) { ready(); return; }
    buttons.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    keyHandler = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); skip(); } };
    tableWrap.title = 'Click to skip the animation';
    let i = 0, timer = 0;
    const skip = () => { clearTimeout(timer); ready(); };
    tableWrap.onclick = skip;
    const step = () => {
      if (token !== questionSeq) return;
      if (i >= frames.length) { ready(); return; }
      tableWrap.replaceChildren(renderTable(frames[i++]));
      timer = window.setTimeout(step, i === 1 ? 500 : 650);
    };
    step();
  }

  function showResult(a: ResultArgs) {
    const res = stage.querySelector('.q-result') as HTMLElement;
    stage.querySelectorAll<HTMLButtonElement>('.actions .act').forEach((b, i) => { b.disabled = true; if (i === a.chosen) b.classList.add('chosen'); });
    const hasEV = a.options.some((o) => Number.isFinite(o.ev));
    const why = h('ul', { class: 'explain' }, h('li', { class: 'muted' }, 'Working out why…'));
    // Save the decision for replay; single drills are one-step hands, full hands collect steps.
    const step: ReplayStep | null = pendingQ && {
      ...pendingQ, street: a.street, position: a.position, chosen: a.chosen, grade: a.grade, note: a.note, explain: [],
      options: a.options.map((o) => ({ label: o.label, color: o.color, freq: o.freq, ev: o.ev })),
    };
    const rec: HandRecord | null = !step ? null : hand ? hand.record
      : { id: newHandId(), t: Date.now(), kind: a.street === 'Preflop' ? 'preflop' : 'postflop', title: step.title, steps: [] };
    if (step && rec) { rec.steps.push(step); if (!hand) saveHand(rec); }
    a.explain.then((lines) => {
      clear(why, ...lines.map((l) => h('li', null, l)));
      if (step && rec) { step.explain = lines; if (!hand || rec.end) saveHand(rec); }
    }, () => clear(why));
    clear(res,
      h('div', { class: 'verdict-row' }, h('div', { class: `verdict v-${a.grade}` }, a.label ?? GRADE_TEXT[a.grade]),
        h('span', { class: `rating-delta ${lastDelta >= 0 ? 'up' : 'down'}` }, `${lastDelta >= 0 ? '+' : ''}${lastDelta} rating`)),
      h('div', { class: 'muted' }, a.note),
      h('div', { class: 'result-grid' },
        h('div', null,
          h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'GTO freq'), hasEV ? h('th', null, a.evLabel ?? 'EV (bb)') : null),
            ...a.options.map((o, i) => h('tr', { class: i === a.chosen ? 'chosen' : '' }, h('td', null, h('i', { class: 'dot', style: `background:${o.color}` }), o.label),
              h('td', null, pct(o.freq, 0)), hasEV ? h('td', null, fmt(o.ev, 2)) : null))),
          h('h4', null, 'Why'), why),
        a.extra ?? null),
      h('button', { class: 'primary', onclick: a.next.run }, `${a.next.label} ⏎`));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); a.next.run(); } };
    renderStats();
  }

  function renderStats() {
    const s = getStats();
    const ok = (g: Grade) => g === 'perfect' || g === 'good';
    const acc = (rs: DrillRecord[]) => (rs.length ? rs.filter((r) => ok(r.grade)).length / rs.length : NaN);
    const group = (key: (r: DrillRecord) => string | undefined) => {
      const m = new Map<string, DrillRecord[]>();
      for (const r of s) { const k = key(r); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
      return m;
    };
    const lossOf = (rs: DrillRecord[]) => { const l = rs.filter((r) => Number.isFinite(r.evLoss)); return l.length ? l.reduce((a, r) => a + r.evLoss, 0) / l.length : NaN; };
    const rating = getRating();
    const byStreet = group((r) => r.street), byPos = group((r) => r.position), byPot = group((r) => r.potType), byCat = group((r) => r.category);
    const leaks = [...byCat.entries()].filter(([, rs]) => rs.length >= 3).sort((a, b) => acc(a[1]) - acc(b[1])).slice(0, 6);
    const reviewDue = scheduledCount();
    const bar = (label: string, rs: DrillRecord[] | undefined) => h('div', { class: 'acc-row' }, h('span', null, label),
      h('div', { class: 'eq-bar' }, h('i', { style: `width:${rs?.length ? acc(rs) * 100 : 0}%;background:${heat(rs?.length ? acc(rs) : NaN, 1)}` })),
      h('b', null, rs?.length ? pct(acc(rs), 0) : '–'), h('span', { class: 'muted' }, rs?.length ? String(rs.length) : ''));
    clear(statsEl, h('h3', null, 'Your progress'), h('p', { class: 'note progress-note' }, progressNote()),
      h('div', { class: 'stat-tiles four' },
        tile('Rating', String(rating.value)),
        tile('Hands', String(s.length)),
        tile('Accuracy', s.length ? pct(acc(s), 0) : '–'),
        tile('Avg EV loss', Number.isFinite(lossOf(s)) ? fmt(lossOf(s), 2) + '%' : '–')),
      reviewDue ? h('p', { class: 'note' }, `${reviewDue} concept${reviewDue === 1 ? '' : 's'} on your review schedule: they come back in new hands, a few hands later at first and then days apart as you get them right.`) : null,
      h('h4', null, 'Accuracy by street'), ...STREETS.map((st) => bar(st, byStreet.get(st))),
      h('h4', null, 'Position matrix'),
      h('div', { class: 'pos-matrix' }, ...SEATS.map((seat) => {
        const rs = byPos.get(seat);
        const a = rs?.length ? acc(rs) : NaN;
        return h('div', { class: 'pos-cell', style: `background:${heat(a, 0.55)}` }, h('b', null, seat), h('span', null, rs?.length ? pct(a, 0) : '–'), h('small', null, rs?.length ? `${rs.length} hands` : ''));
      })),
      byPot.size ? h('div', null, h('h4', null, 'By pot type'), ...[...byPot.entries()].map(([k, rs]) => bar(k, rs))) : null,
      h('h4', null, 'Leak finder'),
      leaks.length ? h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Spot'), h('th', null, 'Hands'), h('th', null, 'Accuracy'), h('th', null, 'EV loss')),
        ...leaks.map(([name, rs]) => h('tr', null, h('td', null, name), h('td', null, String(rs.length)), h('td', null, pct(acc(rs), 0)), h('td', null, Number.isFinite(lossOf(rs)) ? fmt(lossOf(rs), 2) + '%' : '–'))))
        : h('p', { class: 'muted' }, 'Play at least 3 hands in a spot to see your weakest areas.'),
      s.length ? h('button', { class: 'ghost sm', onclick: () => { clearStats(); resetRating(); clearSchedule(); renderStats(); } }, 'Reset progress') : null);
  }

  document.addEventListener('keydown', (e) => {
    if (!stage.isConnected || stage.closest('.view')?.classList.contains('hidden')) return;
    if ((e.target as HTMLElement).matches('input,textarea,select')) return;
    keyHandler?.(e);
  });
  session.listeners.add(() => { if (mode === 'postflop' && session.source !== 'trainer') nextPostflop(); });

  onProgressChange(() => renderStats());
  renderMode(); nextPreflop(); renderStats();
  return h('section', { class: 'view trainer' },
    h('div', { class: 'panel' }, h('div', { class: 'row wrap' }, modeSeg, spotFilter, pfPresetSel, newSpotBtn, fullToggle, h('span', { class: 'spacer' }), animToggle), stage),
    statsEl);
}

function seatTag(seat: string, kind: 'hero' | 'villain') { return h('span', { class: `seat-tag ${kind}` }, seat); }

/** "Bet 4.13" -> "bets 4.13" for the prompt line. */
function verb(label: string): string {
  const [w, ...rest] = label.split(' ');
  const amt = rest.join(' ');
  switch (w) {
    case 'Check': return 'checks';
    case 'Call': return 'calls';
    case 'Fold': return 'folds';
    case 'Bet': return `bets ${amt}`;
    case 'Raise': return `raises to ${amt}`;
    case 'All-in': return `goes all-in for ${amt}`;
    default: return label.toLowerCase();
  }
}

function tile(label: string, value: string) { return h('div', { class: 'tile' }, h('span', null, label), h('b', null, value)); }
