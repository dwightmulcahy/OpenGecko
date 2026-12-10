import { parseCards } from '../engine/cards';
import { parseRange, rangeToString } from '../engine/range';
import { parseSizes, type SolverConfig, type Street, type StreetSizes } from '../engine/solver';
import type { Seat } from '../ui/table';
import { getCharts } from '../ui/store';
import { resolveSpot } from './charts';

/** A preset postflop spot. sizes[street] = [OOP bet, OOP raise, IP bet, IP raise]. */
export interface SpotPreset {
  name: string; board: string; pot: number; stack: number; oop: string; ip: string;
  sizes: Record<Street, [string, string, string, string]>; cap: number;
  positions: [Seat, Seat]; // [OOP, IP]
  /**
   * Tournament context (issue #5): the other players' stacks (bb) and the payouts. The two players
   * in the hand have `stack` behind each; utilities become ICM prize equity.
   */
  tournament?: { others: number[]; payouts: number[]; label: string };
}

function chartRange(id: string, action: number): string {
  const spot = getCharts().find((s) => s.id === id);
  return spot ? rangeToString(resolveSpot(spot).actions[action]) : '';
}

export const SPOT_PRESETS = (): SpotPreset[] => [
  {
    name: 'River · BTN vs BB single-raised pot', board: 'Ks9d5c3h2s', pot: 5.5, stack: 97.5,
    oop: chartRange('bb-vs-btn', 1), ip: chartRange('rfi-btn', 0), positions: ['BB', 'BTN'],
    sizes: { flop: ['33', '3x', '33', '3x'], turn: ['50,100', '3x', '50,100', '3x'], river: ['33,75,150', '3x', '33,75,150', '3x'] }, cap: 2,
  },
  {
    name: 'Turn · BTN vs BB single-raised pot (~1 min)', board: 'Ks9d5c3h', pot: 5.5, stack: 97.5,
    oop: chartRange('bb-vs-btn', 1), ip: chartRange('rfi-btn', 0), positions: ['BB', 'BTN'],
    sizes: { flop: ['33', '3x', '33', '3x'], turn: ['33,75', '3x', '33,75', '3x'], river: ['50,100', '3x', '50,100', '3x'] }, cap: 1,
  },
  {
    name: 'Flop · narrow 3-bet pot, light tree (~5 min)', board: 'Qh7s2d', pot: 22, stack: 89,
    oop: 'QQ+,AKs,AKo,AQs,KQs,JJ:0.5,A5s,76s,65s', ip: 'TT-77,AQs-ATs,KJs,QJs,JTs,T9s,98s,AQo', positions: ['SB', 'BTN'],
    sizes: { flop: ['33', '', '50', ''], turn: ['75', '', '75', ''], river: ['a', '', '100', ''] }, cap: 0,
  },
  {
    name: 'River · final-table bubble · BTN vs BB, ICM', board: 'Ks9d5c3h2s', pot: 5.5, stack: 22.5,
    oop: chartRange('bb-vs-btn', 1), ip: chartRange('rfi-btn', 0), positions: ['BB', 'BTN'],
    sizes: { flop: ['33', '3x', '33', '3x'], turn: ['50', '3x', '50', '3x'], river: ['50,a', '3x', '50,a', '3x'] }, cap: 1,
    tournament: { others: [12, 35, 8], payouts: [0.4, 0.27, 0.19, 0.14], label: '5 left, 4 paid 40/27/19/14' },
  },
];

/** True for presets with a tournament (ICM) context. */
export const isIcmPreset = (p: SpotPreset) => !!p.tournament;

export function presetConfig(p: SpotPreset, board = p.board): SolverConfig {
  const sizes = {} as Record<Street, [StreetSizes, StreetSizes]>;
  for (const st of ['flop', 'turn', 'river'] as Street[]) {
    const [ob, or, ib, ir] = p.sizes[st];
    sizes[st] = [{ bet: parseSizes(ob, false), raise: parseSizes(or, true) }, { bet: parseSizes(ib, false), raise: parseSizes(ir, true) }];
  }
  return {
    board: parseCards(board), ranges: [parseRange(p.oop), parseRange(p.ip)], startingPot: p.pot, effectiveStack: p.stack,
    sizes, raiseCap: p.cap, allInThreshold: 0.15,
    ...(p.tournament ? { icm: { stacks: [p.stack, p.stack, ...p.tournament.others], payouts: p.tournament.payouts, players: [0, 1] as [number, number] } } : {}),
  };
}
