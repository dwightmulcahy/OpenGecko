/*
 * Postflop advice: solve the current street (with every later street) for the players still in, walk
 * the actions already taken on it, and read the hero's strategy and action EVs.
 * - Ranges entering the street: carried over from the previous street's solve when this advisor saw it
 *   (the reach at the end of that street's actions), otherwise built from preflop actions and the
 *   players' tracked VPIP/PFR.
 * - Two players: heads-up DCFR solver, with ICM for tournament payouts.
 * - Three players: the 3-way solver (ICM on the river only; turn and flop are chip EV, flops on
 *   sampled runouts). Four or more: no advice.
 */
import { comboIndex } from '../engine/cards';
import { MultiwaySolver, type MultiwayConfig } from '../engine/multiway';
import { emptyRange, type Range } from '../engine/range';
import { PostflopSolver as Solver, parseSizes, type SolverConfig, type StreetSizes } from '../engine/solver';
import type { Advice, AdviceAction } from './preflop';
import { classesToRange, topClasses } from './ranges';
import type { ActionEvent, Street, TableState } from './state';
import { activeOrder, streetOf } from './state';
import { estimate, type PlayerStats } from './tracker';

export interface PostflopOptions {
  /** Bet sizes (% pot) and raise sizes on the current street; later streets use the first bet size only. */
  bets: string; raises: string; raiseCap: number;
  maxIter: number; targetPct: number;
  /** Flops (heads-up and 3-way): sampled turn and river cards; a full flop tree is far too slow live. */
  runouts: { turns: number; rivers: number };
}
export const POSTFLOP_DEFAULTS: PostflopOptions = { bets: '33,75', raises: '3x', raiseCap: 1, maxIter: 300, targetPct: 0.5, runouts: { turns: 5, rivers: 4 } };

type TreeNode = { player?: number; actions?: { kind: string; amount: number; label: string }[] };

/** Preflop range of a seat from its preflop actions and tracked frequencies. */
export function preflopRange(t: TableState, seat: number, stats: (name: string) => PlayerStats | undefined, notes: string[]): Range {
  const name = t.seats.find((s) => s.seat === seat)!.name, st = seat === t.hero ? undefined : stats(name);
  const pre = t.actions.filter((a) => a.street === 'preflop' && a.kind !== 'post');
  const mine = pre.filter((a) => a.seat === seat);
  const raised = mine.some((a) => a.kind === 'raise' || a.kind === 'bet' || a.kind === 'allin');
  const lastAggr = [...pre].reverse().find((a) => a.kind === 'raise' || a.kind === 'bet' || a.kind === 'allin');
  const vpip = estimate(st, 'vpip'), pfr = estimate(st, 'pfr'), tb = estimate(st, 'threeBet');
  let w: Float32Array;
  if (raised && lastAggr?.seat === seat && pre.filter((a) => a.kind === 'raise' || a.kind === 'bet' || a.kind === 'allin').length > 1) w = topClasses(Math.max(0.03, tb.value * 0.6));
  else if (raised) w = topClasses(pfr.value);
  else if (mine.length === 0 || mine.every((a) => a.kind === 'check')) w = topClasses(1, pfr.value * 0.5); // BB checked the option
  else w = topClasses(Math.max(vpip.value, pfr.value + 0.02), pfr.value * 0.5); // called: a capped band
  if (st && (vpip.n > 0 || pfr.n > 0)) notes.push(`${name}: VPIP ${(vpip.value * 100).toFixed(0)}%, PFR ${(pfr.value * 100).toFixed(0)}% over ${vpip.n} hands → ${raised ? 'raising' : 'calling'} range`);
  return classesToRange(w);
}

/** A solver's per-hand reach as a 1326-combo range. */
function toRange(hands: Int32Array, reach: Float32Array): Range {
  const r = emptyRange();
  hands.forEach((k, i) => { r[k] = reach[i]; });
  return r;
}

/** Nearest tree action for an observed action. */
function mapAction(node: TreeNode, a: ActionEvent): number {
  const acts = node.actions ?? [];
  const want = a.kind === 'allin' ? ['allin', 'raise', 'bet'] : a.kind === 'bet' || a.kind === 'raise' ? ['bet', 'raise', 'allin'] : [a.kind];
  let best = -1, bestD = Infinity;
  acts.forEach((x, i) => {
    if (!want.includes(x.kind)) return;
    const d = a.kind === 'allin' && x.kind === 'allin' ? -1 : Math.abs(x.amount - a.to);
    if (d < bestD) { bestD = d; best = i; }
  });
  if (best < 0 && a.kind === 'check') best = acts.findIndex((x) => x.kind === 'call'); // shouldn't happen
  if (best < 0) throw new Error(`Action ${a.kind} ${a.to} not in the tree`);
  return best;
}

/** First-bet sizes (% of the pot at the start of the street) a player used on this street, so the tree contains them. */
function observedSizes(t: TableState, street: Street, seat: number): number[] {
  const first = t.actions.find((x) => x.street === street && (x.kind === 'bet' || x.kind === 'raise'));
  return first && first.seat === seat ? [Math.round((100 * first.to) / t.pot)] : [];
}

export class PostflopAdvisor {
  /** handId → street → ranges entering that street, by seat. */
  private carried = new Map<string, Map<Street, Map<number, Range>>>();
  private last: { handId: string; street: Street; seats: number[]; walk: (actions: ActionEvent[]) => Map<number, Range> } | null = null;

  constructor(private opt = POSTFLOP_DEFAULTS) {}

  advise(t: TableState, stats: (name: string) => PlayerStats | undefined): Advice {
    const street = streetOf(t.board), notes: string[] = [], exploit: string[] = [];
    const live = activeOrder(t).filter((s) => s.inHand);
    // postflop order: SB first … BTN last (activeOrder starts after the button)
    const seats = live.map((s) => s.seat);
    if (seats.length > 3) return { source: 'none', actions: [], best: '', notes: [`${seats.length} players in the pot: the solvers handle 2 or 3.`], exploit };
    if (!seats.includes(t.hero)) return { source: 'none', actions: [], best: '', notes: ['Hero is not in the hand.'], exploit };
    const ranges = this.rangesFor(t, street, seats, stats, notes, exploit);
    const streetActs = t.actions.filter((a) => a.street === street && a.kind !== 'post');
    const stacksAtStart = new Map(t.seats.map((s) => [s.seat, s.stack + s.bet]));
    const eff = Math.min(...seats.map((s) => stacksAtStart.get(s)!));
    const sizesFor = (seat: number): StreetSizes => {
      const obs = observedSizes(t, street, seat);
      return { bet: parseSizes([this.opt.bets, ...obs].join(','), false), raise: parseSizes(this.opt.raises, true) };
    };
    const later: StreetSizes = { bet: parseSizes(this.opt.bets.split(',')[0], false), raise: [] };
    const k = comboIndex(t.heroCards[0], t.heroCards[1]);
    const icmStacks = t.seats.map((s) => s.stack + s.bet);
    let out: { labels: string[]; freq: number[]; ev: number[] };
    if (seats.length === 2) {
      const sizes = { flop: [later, later], turn: [later, later], river: [later, later] } as SolverConfig['sizes'];
      sizes[street as 'flop' | 'turn' | 'river'] = [sizesFor(seats[0]), sizesFor(seats[1])];
      const cfg: SolverConfig = { board: t.board, ranges: [ranges.get(seats[0])!, ranges.get(seats[1])!], startingPot: t.pot, effectiveStack: eff, sizes, raiseCap: this.opt.raiseCap, allInThreshold: 0.6,
        ...(street === 'flop' ? { runouts: this.opt.runouts } : {}),
        ...(t.payouts.length ? { icm: { stacks: icmStacks, payouts: t.payouts, players: [t.seats.findIndex((s) => s.seat === seats[0]), t.seats.findIndex((s) => s.seat === seats[1])] as [number, number] } } : {}) };
      const s = new Solver(cfg);
      s.allocate();
      const r = s.solve(this.opt.maxIter, this.opt.targetPct);
      notes.push(`Heads-up ${street} solve: ${r.iteration} iterations, exploitability ${r.exploitabilityPct.toFixed(2)}% of pot${cfg.icm ? ', ICM' : ''}${street === 'flop' ? `, ${this.opt.runouts.turns} × ${this.opt.runouts.rivers} sampled runouts` : ''}.`);
      const path = this.walkHU(s, streetActs, seats);
      const info = s.nodeInfo(path), node = info.node as TreeNode;
      if (node.player === undefined || seats[node.player] !== t.hero) return { source: 'none', actions: [], best: '', notes: [...notes, 'Not the hero\'s turn in the solved tree.'], exploit };
      const hi = s.hands[node.player].indexOf(k), n = s.hands[node.player].length, evs = s.actionEVs(path);
      out = { labels: node.actions!.map((a) => a.label), freq: node.actions!.map((_, a) => info.strategy![a * n + hi]), ev: evs.map((e) => e[hi]) };
      this.last = { handId: t.handId, street, seats, walk: (acts) => { const p = this.walkHU(s, acts, seats); const re = s.nodeInfo(p).reach; return new Map(seats.map((x, i) => [x, toRange(s.hands[i], re[i])])); } };
    } else {
      const sizes = seats.map((x) => sizesFor(x)) as MultiwayConfig['sizes'];
      const useIcm = street === 'river' && t.payouts.length > 0;
      const cfg: MultiwayConfig = { board: t.board, ranges: seats.map((x) => ranges.get(x)!) as MultiwayConfig['ranges'], startingPot: t.pot, effectiveStack: eff,
        stacks: seats.map((x) => stacksAtStart.get(x)!) as [number, number, number], sizes, raiseCap: this.opt.raiseCap,
        ...(street === 'flop' ? { runouts: this.opt.runouts } : {}),
        ...(useIcm ? { icm: { stacks: icmStacks, payouts: t.payouts, players: seats.map((x) => t.seats.findIndex((s) => s.seat === x)) as [number, number, number] } } : {}) };
      const s = new MultiwaySolver(cfg);
      const r = s.solve(this.opt.maxIter, this.opt.targetPct);
      notes.push(`3-way ${street} solve: ${r.iteration} iterations, worst player's exploitability ${r.exploitabilityPct.toFixed(2)}% of pot${useIcm ? ', ICM' : t.payouts.length ? ' (chip EV: 3-way ICM is river only)' : ''}${street === 'flop' ? ', sampled runouts' : ''}.`);
      const path = this.walk3(s, streetActs, seats);
      const info = s.nodeInfo(path), node = info.node as unknown as TreeNode;
      if (node.player === undefined || seats[node.player] !== t.hero) return { source: 'none', actions: [], best: '', notes: [...notes, 'Not the hero\'s turn in the solved tree.'], exploit };
      const hi = s.hands[node.player].indexOf(k), n = s.hands[node.player].length, evs = s.actionEVs(path);
      out = { labels: node.actions!.map((a) => a.label), freq: node.actions!.map((_, a) => info.strategy![a * n + hi]), ev: evs.map((e) => e[hi]) };
      this.last = { handId: t.handId, street, seats, walk: (acts) => { const p = this.walk3(s, acts, seats); const re = s.nodeInfo(p).reach; return new Map(seats.map((x, i) => [x, toRange(s.hands[i], re[i])])); } };
    }
    const actions: AdviceAction[] = out.labels.map((label, i) => ({ label, freq: out.freq[i], ev: out.ev[i] }));
    const best = actions.reduce((b, x) => (x.freq > b.freq ? x : b), actions[0]).label;
    return { source: 'solver', actions, best, notes, exploit, unit: t.payouts.length && (seats.length === 2 || street === 'river') ? 'chip-equivalents (ICM)' : 'bb' };
  }

  private walkHU(s: Solver, acts: ActionEvent[], seats: number[]): number[] {
    const path: number[] = [];
    for (const a of acts) {
      if (!seats.includes(a.seat)) continue;
      const node = s.walk(path).node as TreeNode;
      if (!node.actions) break;
      path.push(mapAction(node, a));
    }
    return path;
  }

  private walk3(s: MultiwaySolver, acts: ActionEvent[], seats: number[]): number[] {
    const path: number[] = [];
    for (const a of acts) {
      if (!seats.includes(a.seat)) continue;
      const node = s.nodeInfo(path).node as unknown as TreeNode;
      if (!node.actions) break;
      path.push(mapAction(node, a));
    }
    return path;
  }

  /** Ranges entering this street: carried from the previous street's solve, else preflop ranges. */
  private rangesFor(t: TableState, street: Street, seats: number[], stats: (name: string) => PlayerStats | undefined, notes: string[], exploit: string[]): Map<number, Range> {
    const byStreet = this.carried.get(t.handId) ?? new Map<Street, Map<number, Range>>();
    this.carried.set(t.handId, byStreet);
    if (this.carried.size > 20) this.carried.delete(this.carried.keys().next().value!);
    let entering = byStreet.get(street);
    const prev = ({ turn: 'flop', river: 'turn' } as Record<string, Street>)[street];
    if (!entering && prev && this.last?.handId === t.handId && this.last.street === prev) {
      const r = this.last.walk(t.actions.filter((a) => a.street === prev && a.kind !== 'post'));
      if (seats.every((x) => r.has(x))) { entering = new Map(seats.map((x) => [x, r.get(x)!])); notes.push(`Ranges carried over from the ${prev} solve.`); }
    }
    if (!entering) entering = new Map(seats.map((x) => [x, preflopRange(t, x, stats, exploit)]));
    byStreet.set(street, entering);
    return entering;
  }
}
