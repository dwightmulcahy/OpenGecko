/*
 * Preflop advice for SNG play.
 * - Short stacks (≤ pushBB): ICM push/fold EV against the tracked (or default) calling/shoving ranges
 *   of the players left to act. One caller at most is modelled (overcalls are rare and ignored).
 * - Deeper: the starter charts (100 bb cash approximations), when one matches the spot.
 */
import { DEFAULT_CHARTS, resolveSpot } from '../data/charts';
import { comboIndex } from '../engine/cards';
import { icm } from '../engine/icm';
import { classIndexOf, equityVs, topClasses } from './ranges';
import type { TableState } from './state';
import { activeOrder, facing, positions, totalPot } from './state';
import { estimate, type PlayerStats } from './tracker';

export interface AdviceAction { label: string; freq: number; ev?: number }
export interface Advice {
  source: 'pushfold' | 'chart' | 'solver' | 'none';
  actions: AdviceAction[];
  /** Label of the recommended action (highest frequency; ties by EV). */
  best: string;
  /** Why: model, assumptions, ranges used. */
  notes: string[];
  /** How tracking changed the inputs (empty when only defaults were used). */
  exploit: string[];
  /** EV unit, e.g. 'chip-equivalents (ICM)'. */
  unit?: string;
}

export interface PreflopOptions { pushBB: number }
export const PREFLOP_DEFAULTS: PreflopOptions = { pushBB: 12 };

const pickBest = (a: AdviceAction[]) => a.reduce((b, x) => (x.freq > b.freq + 1e-9 || (Math.abs(x.freq - b.freq) < 1e-9 && (x.ev ?? 0) > (b.ev ?? 0)) ? x : b), a[0]).label;

/** ICM value (chip-equivalents) of each seat for given stacks. */
function icmValues(stacks: number[], payouts: number[]): number[] {
  const total = stacks.reduce((a, b) => a + b, 0), pay = payouts.reduce((a, b) => a + b, 0);
  return icm(stacks, payouts).map((e) => (e * total) / pay);
}

export function preflopAdvice(t: TableState, stats: (name: string) => PlayerStats | undefined, opt = PREFLOP_DEFAULTS): Advice {
  const order = activeOrder(t), pos = positions(t), { hero, toCall } = facing(t);
  const heroTotal = hero.stack + hero.bet;
  const others = order.filter((s) => s.seat !== t.hero);
  const eff = Math.min(heroTotal, Math.max(...others.map((s) => s.stack + s.bet)));
  const pre = t.actions.filter((a) => a.street === 'preflop' && a.kind !== 'post');
  const aggr = pre.filter((a) => a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin');
  const h = classIndexOf(comboOf(t.heroCards));
  const nameOf = (seat: number) => t.seats.find((s) => s.seat === seat)!.name;

  // ---- unopened, short: shove or fold
  if (aggr.length === 0 && eff <= opt.pushBB) {
    const heroIdx = order.findIndex((s) => s.seat === t.hero);
    const behind = [...order.slice(heroIdx + 1), ...order.slice(0, heroIdx)].filter((s) => s.inHand && t.actions.every((a) => !(a.street === 'preflop' && a.seat === s.seat && a.kind === 'fold')));
    // players left to act are those after the hero who haven't acted (blinds included)
    const toAct = behind.filter((s) => !pre.some((a) => a.seat === s.seat));
    const exploit: string[] = [];
    const callers = toAct.map((s) => {
      const e = estimate(stats(s.name), 'callShove');
      if (e.n > 0) exploit.push(`${s.name} calls shoves ${(e.value * 100).toFixed(0)}% (${e.n} spots)`);
      return { s, pct: e.value };
    });
    const stacks = t.seats.map((s) => s.stack + s.bet), idx = (seat: number) => t.seats.findIndex((s) => s.seat === seat);
    const pot = totalPot(t);
    const foldStacks = stacks.slice();
    const v0 = icmValues(foldStacks, t.payouts)[idx(t.hero)];
    // push: everyone folds → hero takes the pot; else the first caller k plays all-in
    let pFold = 1, ev = 0;
    const win = (k: number, heroWins: boolean) => {
      const st = stacks.slice(), hi = idx(t.hero), ki = idx(callers[k].s.seat);
      const risk = Math.min(st[hi], st[ki]);
      // the pot outside the two all-in players (blinds/antes already in front) goes to the winner
      const dead = pot - t.seats[hi].bet - t.seats[ki].bet;
      if (heroWins) { st[hi] += risk + dead; st[ki] -= risk; } else { st[hi] -= risk; st[ki] += risk + dead; }
      // money in front was counted in stacks; remove other players' dead money
      for (let i = 0; i < st.length; i++) if (i !== hi && i !== ki) st[i] -= t.seats[i].bet;
      return icmValues(st.map((x) => Math.max(0, x)), t.payouts)[hi];
    };
    callers.forEach((c, k) => {
      const range = topClasses(c.pct), eq = equityVs(h, range), p = pFold * c.pct;
      ev += p * (eq * win(k, true) + (1 - eq) * win(k, false));
      pFold *= 1 - c.pct;
    });
    const allFold = (() => { const st = stacks.slice(), hi = idx(t.hero); st[hi] += pot - t.seats[hi].bet; for (let i = 0; i < st.length; i++) if (i !== hi) st[i] -= t.seats[i].bet; return icmValues(st, t.payouts)[hi]; })();
    ev += pFold * allFold;
    const actions = [{ label: `Shove ${eff.toFixed(1)} bb`, freq: ev > v0 ? 1 : 0, ev: ev - v0 }, { label: 'Fold', freq: ev > v0 ? 0 : 1, ev: 0 }];
    return { source: 'pushfold', actions, best: pickBest(actions), unit: 'chip-equivalents (ICM), relative to folding',
      notes: [`${pos.get(t.hero)} first in with ${eff.toFixed(1)} bb effective: ICM shove/fold.`,
        `Everyone folds ${(pFold * 100).toFixed(0)}% of the time; callers are modelled one at a time (no overcalls).`],
      exploit };
  }

  // ---- facing a single all-in (no callers yet), short or not: call or fold
  if (aggr.length === 1 && aggr[0].kind === 'allin' && toCall > 0 && !pre.some((a) => a.kind === 'call')) {
    const sh = aggr[0], e = estimate(stats(nameOf(sh.seat)), 'shove');
    const range = topClasses(e.value), eq = equityVs(h, range);
    const stacks = t.seats.map((s) => s.stack + s.bet), hi = t.seats.findIndex((s) => s.seat === t.hero), si = t.seats.findIndex((s) => s.seat === sh.seat);
    const pot = totalPot(t), risk = Math.min(stacks[hi], stacks[si]);
    const after = (heroWins: boolean) => {
      const st = stacks.slice(), dead = pot - t.seats[hi].bet - t.seats[si].bet;
      if (heroWins) { st[hi] += risk + dead; st[si] -= risk; } else { st[hi] -= risk; st[si] += risk + dead; }
      for (let i = 0; i < st.length; i++) if (i !== hi && i !== si) st[i] -= t.seats[i].bet;
      return icmValues(st.map((x) => Math.max(0, x)), t.payouts)[hi];
    };
    const foldSt = stacks.slice(); foldSt[si] += pot - t.seats[si].bet; for (let i = 0; i < foldSt.length; i++) if (i !== si) foldSt[i] -= t.seats[i].bet;
    const v0 = icmValues(foldSt, t.payouts)[hi], call = eq * after(true) + (1 - eq) * after(false);
    const actions = [{ label: `Call ${toCall.toFixed(1)} bb`, freq: call > v0 ? 1 : 0, ev: call - v0 }, { label: 'Fold', freq: call > v0 ? 0 : 1, ev: 0 }];
    return { source: 'pushfold', actions, best: pickBest(actions), unit: 'chip-equivalents (ICM), relative to folding',
      notes: [`Facing ${nameOf(sh.seat)}'s all-in: equity ${(eq * 100).toFixed(0)}% against a ${(e.value * 100).toFixed(0)}% shoving range.`, 'Players still to act behind are assumed to fold.'],
      exploit: e.n > 0 ? [`${nameOf(sh.seat)} shoves ${(e.value * 100).toFixed(0)}% first in (${e.n} spots)`] : [] };
  }

  // ---- charts (100 bb cash approximations)
  const hp = pos.get(t.hero) ?? '';
  let spot = aggr.length === 0 ? DEFAULT_CHARTS.find((c) => c.id === `rfi-${hp.toLowerCase()}`) : undefined;
  if (aggr.length === 1) spot = DEFAULT_CHARTS.find((c) => c.id === `${hp.toLowerCase()}-vs-${(pos.get(aggr[0].seat) ?? '').toLowerCase()}`);
  if (spot) {
    const { actions: rs, fold } = resolveSpot(spot), k = comboOf(t.heroCards);
    const actions: AdviceAction[] = [...spot.actions.map((a, i) => ({ label: a.label, freq: rs[i][k] })), { label: 'Fold', freq: fold[k] }];
    return { source: 'chart', actions, best: pickBest(actions), notes: [`Chart: ${spot.name} (100 bb cash approximation; stacks here are ${eff.toFixed(0)} bb).`], exploit: [] };
  }
  return { source: 'none', actions: [], best: '', notes: [`No model for this preflop spot (${hp}, ${aggr.length} raise${aggr.length === 1 ? '' : 's'}, ${eff.toFixed(0)} bb).`], exploit: [] };
}

/** Combo index of two hole cards. */
export const comboOf = (cards: number[]) => comboIndex(cards[0], cards[1]);
