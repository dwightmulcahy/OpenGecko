/*
 * Opponent tracking from completed hands. Only players who consented to the study are tracked
 * (see research.ts); everyone else is played with the default (population) frequencies.
 */
import type { ActionEvent, TableState } from './state';
import { positions } from './state';

/** Count of opportunities and of times the player took the action. */
export interface Freq { opp: number; did: number }
export interface PlayerStats {
  hands: number;
  vpip: Freq;
  pfr: Freq;
  threeBet: Freq;
  /** Preflop shove when first in. */
  shove: Freq;
  /** Calls a single preflop all-in. */
  callShove: Freq;
  /** Preflop raiser bets the flop when checked to / first to act. */
  cbet: Freq;
  foldToCbet: Freq;
}
export type StatKey = Exclude<keyof PlayerStats, 'hands'>;

const f = (): Freq => ({ opp: 0, did: 0 });
export const emptyStats = (): PlayerStats => ({ hands: 0, vpip: f(), pfr: f(), threeBet: f(), shove: f(), callShove: f(), cbet: f(), foldToCbet: f() });

/** Population defaults for SNG play (used as the prior and for untracked players). */
export const DEFAULTS: Record<StatKey, number> = {
  vpip: 0.24, pfr: 0.16, threeBet: 0.06, shove: 0.12, callShove: 0.14, cbet: 0.6, foldToCbet: 0.45,
};
/** Prior weight in hands: with fewer observations the estimate leans on the default. */
export const PRIOR = 12;

/** Smoothed estimate of a frequency: (did + k·default) / (opp + k). */
export function estimate(s: PlayerStats | undefined, key: StatKey): { value: number; n: number } {
  const fr = s?.[key] ?? f();
  return { value: (fr.did + PRIOR * DEFAULTS[key]) / (fr.opp + PRIOR), n: fr.opp };
}

const isAggr = (a: ActionEvent) => a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin';
const voluntary = (a: ActionEvent) => a.kind === 'call' || isAggr(a);

/** Updates stats from one completed hand (the final TableState with every action). */
export function updateStats(all: Map<string, PlayerStats>, hand: TableState, tracked: (name: string) => boolean) {
  const nameOf = new Map(hand.seats.map((s) => [s.seat, s.name])), pos = positions(hand);
  const get = (seat: number) => {
    const name = nameOf.get(seat);
    if (!name || !tracked(name)) return null;
    let s = all.get(name);
    if (!s) { s = emptyStats(); all.set(name, s); }
    return s;
  };
  const pre = hand.actions.filter((a) => a.street === 'preflop' && a.kind !== 'post');
  const dealt = new Set(hand.actions.filter((a) => a.street === 'preflop').map((a) => a.seat));
  for (const seat of dealt) { const s = get(seat); if (s) { s.hands++; s.vpip.opp++; s.pfr.opp++; } }
  const seenV = new Set<number>(), seenR = new Set<number>();
  let raises = 0, shoves = 0, callers = 0;
  const firstAct = new Set<number>();
  let lastRaiser = -1;
  for (const a of pre) {
    const s = get(a.seat), first = !firstAct.has(a.seat);
    firstAct.add(a.seat);
    if (s && first) {
      if (raises === 0 && callers === 0) { s.shove.opp++; if (a.kind === 'allin') s.shove.did++; }
      if (raises === 1) { s.threeBet.opp++; if (isAggr(a)) s.threeBet.did++; }
      if (shoves === 1 && raises === 1 && callers === 0) { s.callShove.opp++; if (a.kind === 'call') s.callShove.did++; }
    }
    if (s && voluntary(a) && !seenV.has(a.seat) && !(pos.get(a.seat) === 'BB' && a.kind === 'check')) { seenV.add(a.seat); s.vpip.did++; }
    if (s && isAggr(a) && !seenR.has(a.seat)) { seenR.add(a.seat); s.pfr.did++; }
    if (isAggr(a)) { raises++; lastRaiser = a.seat; if (a.kind === 'allin') shoves++; }
    else if (a.kind === 'call') callers++;
  }
  // flop continuation bet by the preflop raiser and the response to it
  const flop = hand.actions.filter((a) => a.street === 'flop');
  if (lastRaiser >= 0 && flop.length) {
    const firstBetIdx = flop.findIndex(isAggr);
    const raiserFirst = flop.findIndex((a) => a.seat === lastRaiser);
    if (raiserFirst >= 0 && (firstBetIdx < 0 || firstBetIdx >= raiserFirst)) {
      const s = get(lastRaiser);
      const did = firstBetIdx === raiserFirst;
      if (s) { s.cbet.opp++; if (did) s.cbet.did++; }
      if (did) {
        const responders = new Set<number>();
        for (const a of flop.slice(raiserFirst + 1)) {
          if (a.seat === lastRaiser || responders.has(a.seat)) continue;
          responders.add(a.seat);
          const r = get(a.seat);
          if (r) { r.foldToCbet.opp++; if (a.kind === 'fold') r.foldToCbet.did++; }
          if (isAggr(a)) break;
        }
      }
    }
  }
}
