import { parseCards } from '../engine/cards';
import { parseRange, rangeToString } from '../engine/range';
import { parseSizes, type SolverConfig, type Street, type StreetSizes } from '../engine/solver';
import type { Seat } from '../ui/table';
import type { MultiwayConfig } from '../engine/multiway';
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

// ------------------------------------------------------------------ 3-way (issue #4)

/** A preset 3-way river spot. Ranges and sizes are in action order. */
export interface MultiwayPreset {
  name: string; board: string; pot: number; stack: number;
  ranges: [string, string, string];
  positions: [Seat, Seat, Seat];
  /** [bet, raise] per player. */
  sizes: [[string, string], [string, string], [string, string]];
  cap: number;
  potType?: '3-bet pot';
  /** Stacks behind per player in action order when they differ (issue #51). */
  stacks?: [number, number, number];
  /** Tournament (ICM) spot (issue #61): stacks of the players not in the hand, and the payouts. */
  tournament?: { others: number[]; payouts: number[] };
  /** Flop spots: sampled turn and river cards (issue #52). */
  runouts?: { turns: number; rivers: number; seed?: number };
  /** Target exploitability (% of pot) for the trainer's solve; default 0.3. */
  target?: number;
}

export const MULTIWAY_PRESETS = (): MultiwayPreset[] => [
  {
    name: 'River · 3-way · BTN open, SB and BB call', board: 'Ks9d5c3h2s', pot: 7.5, stack: 97.5,
    ranges: ['88-55,A5s-A3s,KTs,QTs,JTs,T9s,98s,87s', '99-66,A9s-A6s,K9s,Q9s,J9s,T8s,97s,76s', 'TT-77,AJs-ATs,KQs,KJs,QJs,AJo,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50', '3x'], ['50', '3x'], ['50', '3x']], cap: 1,
  },
  {
    name: 'River · 3-way · CO open, BTN and BB call', board: 'Jh8h4c2dTs', pot: 8, stack: 97.5,
    ranges: ['77-44,A5s-A2s,K9s,Q9s,J9s,T9s,98s,87s,76s', 'AJs-ATs,KQs,KJs,QJs,JTs,TT-88,AJo,KQo', 'JJ-99,AQs-AJs,KQs,KJs,QJs,T9s,AQo'],
    positions: ['BB', 'CO', 'BTN'], sizes: [['50', '3x'], ['50', '3x'], ['50', '3x']], cap: 1,
  },
  {
    name: 'River · 3-way 3-bet pot · SB 3-bets, BB and BTN call', board: 'Qd7c4s9h2c', pot: 30, stack: 90,
    ranges: ['AA-QQ,AKs,AKo,A5s,A4s', 'JJ-88,AQs-AJs,KQs,QJs,JTs', 'JJ-99,AQs,AJs,KQs,KJs,QJs,AQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['33', '3x'], ['33', '3x'], ['33', '3x']], cap: 1, potType: '3-bet pot',
  },
  {
    name: 'Turn · 3-way · BTN open, SB and BB call', board: 'Ks9d5c3h', pot: 7.5, stack: 97.5,
    ranges: ['88-66,A5s-A4s,KTs,QTs,JTs,T9s,98s', '99-77,A9s-A8s,K9s,Q9s,J9s,T8s,76s', 'TT-99,AJs-ATs,KQs,KJs,QJs,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50', ''], ['50', ''], ['50', '']], cap: 0, target: 0.5,
  },
  {
    name: 'River · 3-way · short-stacked BB (12.5 bb behind)', board: 'Ks9d5c3h2s', pot: 7.5, stack: 97.5, stacks: [97.5, 12.5, 97.5],
    ranges: ['88-55,A5s-A3s,KTs,QTs,JTs,T9s,98s,87s', '99-66,A9s-A6s,K9s,Q9s,J9s,T8s,97s,76s', 'TT-77,AJs-ATs,KQs,KJs,QJs,AJo,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50,allin', 'allin'], ['50,allin', 'allin'], ['50,allin', 'allin']], cap: 1,
  },
  {
    name: 'Flop · 3-way · BTN open, SB and BB call (sampled runouts)', board: 'Ks9d5c', pot: 7.5, stack: 97.5,
    ranges: ['88-66,A5s-A4s,KTs,QTs,JTs,T9s,98s', '99-77,A9s-A8s,K9s,Q9s,J9s,T8s,76s', 'TT-99,AJs-ATs,KQs,KJs,QJs,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50', ''], ['50', ''], ['50', '']], cap: 0, target: 1, runouts: { turns: 5, rivers: 4, seed: 1 },
  },
  {
    name: 'River · 3-way · final-table bubble (ICM)', board: 'Ks9d5c3h2s', pot: 7.5, stack: 35, stacks: [22.5, 12.5, 35],
    ranges: ['88-55,A5s-A3s,KTs,QTs,JTs,T9s,98s,87s', '99-66,A9s-A6s,K9s,Q9s,J9s,T8s,97s,76s', 'TT-77,AJs-ATs,KQs,KJs,QJs,AJo,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50,allin', 'allin'], ['50,allin', 'allin'], ['50,allin', 'allin']], cap: 1,
    tournament: { others: [30], payouts: [0.5, 0.3, 0.2] },
  },
  {
    name: 'River · 3-way · paired monotone board', board: 'Qh9h5h5c2d', pot: 7.5, stack: 97.5,
    ranges: ['88-55,A5s-A3s,KTs,QTs,JTs,T9s,98s,87s', '99-66,A9s-A6s,K9s,Q9s,J9s,T8s,97s,76s', 'TT-77,AJs-ATs,KQs,KJs,QJs,AJo,KQo'],
    positions: ['SB', 'BB', 'BTN'], sizes: [['50', '3x'], ['50', '3x'], ['50', '3x']], cap: 1,
  },
];

export function multiwayConfig(p: MultiwayPreset, board = p.board): MultiwayConfig {
  return {
    board: parseCards(board), ranges: p.ranges.map((r) => parseRange(r)) as MultiwayConfig['ranges'], startingPot: p.pot, effectiveStack: p.stack, ...(p.stacks ? { stacks: p.stacks } : {}), ...(p.runouts ? { runouts: p.runouts } : {}),
    ...(p.tournament ? { icm: { stacks: [...(p.stacks ?? [p.stack, p.stack, p.stack]), ...p.tournament.others], payouts: p.tournament.payouts, players: [0, 1, 2] as [number, number, number] } } : {}),
    sizes: p.sizes.map(([b, r]) => ({ bet: parseSizes(b, false), raise: parseSizes(r, true) })) as MultiwayConfig['sizes'], raiseCap: p.cap,
  };
}
