import { parseRange, type Range } from '../engine/range';
import { NUM_COMBOS } from '../engine/cards';
/*
 * Starter preflop charts: 6-max cash, 100bb, 2.5x opens (3x from SB), 0.5/1 blinds.
 * These are hand-authored APPROXIMATIONS of commonly published GTO-style ranges, NOT solver
 * output. They are a starting point: edit them in the app, or import your own.
 *
 * Each spot lists actions in priority order. A hand's weight in a later action is capped at
 * what is left after earlier actions; whatever remains is Fold.
 */
export interface ChartAction { label: string; color: string; range: string }
export interface ChartSpot { id: string; group: string; name: string; hero: string; villain?: string; actions: ChartAction[] }

export const ACTION_COLORS = {
  raise: '#e5484d', threebet: '#c2185b', call: '#30a46c', allin: '#7c3aed', fold: '#3b82f6',
};

const rfi = (pos: string, range: string, size = '2.5bb'): ChartSpot => ({
  id: `rfi-${pos.toLowerCase()}`, group: 'Open (RFI)', name: `${pos} open`, hero: pos,
  actions: [{ label: `Raise ${size}`, color: ACTION_COLORS.raise, range }],
});

const vs = (hero: string, villain: string, threebet: string, call: string, size = '3bet'): ChartSpot => ({
  id: `${hero.toLowerCase()}-vs-${villain.toLowerCase()}`, group: 'Facing open', name: `${hero} vs ${villain} open`, hero, villain,
  actions: [
    { label: size, color: ACTION_COLORS.threebet, range: threebet },
    { label: 'Call', color: ACTION_COLORS.call, range: call },
  ],
});

export const DEFAULT_CHARTS: ChartSpot[] = [
  rfi('UTG', '77+,66:0.75,55:0.6,44:0.5,33:0.4,22:0.4,A2s+,K9s+,Q9s+,J9s+,T9s,98s:0.6,87s:0.5,76s:0.5,65s:0.5,ATo+,KJo+,QJo:0.3'),
  rfi('HJ', '22+,A2s+,K7s+,Q9s+,J9s+,T8s+,97s+,87s,76s,65s,54s:0.5,A9o+,KTo+,QTo+,JTo:0.6'),
  rfi('CO', '22+,A2s+,K4s+,Q7s+,J7s+,T7s+,96s+,86s+,75s+,64s+,54s,43s:0.3,A7o+,A5o,A4o:0.5,K9o+,Q9o+,J9o+,T9o,98o:0.3'),
  rfi('BTN', '22+,A2s+,K2s+,Q2s+,J4s+,T5s+,95s+,85s+,74s+,63s+,53s+,43s,32s:0.5,A2o+,K7o+,Q8o+,J8o+,T8o+,97o+,87o,76o:0.5,65o:0.3'),
  rfi('SB', '22+,A2s+,K2s+,Q4s+,J6s+,T6s+,96s+,85s+,75s+,64s+,54s,43s:0.5,A2o+,K8o+,Q9o+,J9o+,T9o,98o:0.5,87o:0.3', '3bb'),
  vs('BB', 'UTG', 'KK+,QQ:0.5,AKs,A5s:0.5,AKo:0.7',
    'QQ-22,AQs-A2s,K9s+,K6s:0.5,Q9s+,J9s+,T8s+,97s+,86s+,75s+,65s,54s,AJo+,KQo,KJo:0.5'),
  vs('BB', 'CO', 'QQ+,JJ:0.4,AKs,AQs:0.4,A5s:0.6,A4s:0.6,KJs:0.3,K9s:0.3,QJs:0.3,J9s:0.3,T8s:0.3,98s:0.3,87s:0.3,76s:0.3,65s:0.3,AKo,AQo:0.4,KQo:0.2',
    'JJ-22,AQs-A2s,K5s+,Q6s+,J7s+,T7s+,96s+,85s+,75s+,64s+,53s+,43s,ATo+,A9o:0.6,KTo+,QTo+,JTo,T9o:0.5,98o:0.3'),
  vs('BB', 'BTN', 'QQ+,JJ:0.5,TT:0.3,AKs,AQs:0.5,A5s:0.6,A4s:0.6,A3s:0.6,K9s:0.3,Q9s:0.3,J9s:0.4,T8s:0.4,97s:0.4,86s:0.4,75s:0.4,65s:0.4,54s:0.4,AKo,AQo:0.5,AJo:0.3,KQo:0.3',
    'JJ-22,AQs-A2s,K2s+,Q2s+,J4s+,T5s+,95s+,85s+,74s+,63s+,53s+,43s,32s,A2o+,K5o+,Q7o+,J7o+,T7o+,97o+,86o+,76o,65o,54o'),
  vs('SB', 'BTN', 'TT+,99:0.6,88:0.4,AJs+,ATs:0.7,A5s:0.7,A4s:0.7,A3s:0.7,A2s:0.7,KTs+,QTs+,JTs,T9s:0.6,98s:0.4,87s:0.3,AQo+,AJo:0.6,KQo:0.6',
    '99-66,88:0.4,77:0.5,66:0.3,ATs:0.3,K9s:0.3'),
  vs('BTN', 'CO', 'TT+,99:0.4,AJs+,ATs:0.5,A5s:0.6,A4s:0.6,A3s:0.6,KQs,KJs:0.6,K9s:0.3,QJs:0.5,JTs:0.4,T9s:0.4,76s:0.3,65s:0.3,AQo+,AJo:0.4,KQo:0.4',
    '99-22,ATs-A6s,A2s,KJs-K9s,QTs+,Q9s,J9s+,T8s+,98s,87s,76s,65s,54s:0.5,AJo,ATo:0.6,KJo:0.5,QJo:0.4'),
];

/** Resolves a spot into one weight array per action (priority-capped) plus the fold remainder. */
export function resolveSpot(spot: ChartSpot): { actions: Range[]; fold: Range } {
  const used = new Float32Array(NUM_COMBOS);
  const actions = spot.actions.map((a) => {
    const r = parseRange(a.range);
    for (let k = 0; k < NUM_COMBOS; k++) {
      r[k] = Math.max(0, Math.min(r[k], 1 - used[k]));
      used[k] += r[k];
    }
    return r;
  });
  const fold = new Float32Array(NUM_COMBOS);
  for (let k = 0; k < NUM_COMBOS; k++) fold[k] = Math.max(0, 1 - used[k]);
  return { actions, fold };
}
