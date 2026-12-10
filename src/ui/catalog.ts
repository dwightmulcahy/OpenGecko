// What the trainer can generate, as selector catalog entries (issue #21).
import type { ChartSpot } from '../data/charts';
import type { CatalogEntry } from '../learning/select';
import type { Street } from '../learning/types';
import { PF_NODE_INFO, PF_NODES } from '../engine/pushfold';
import { PF_PRESETS, PF_SEATS } from './pushfold';

const FACING = ['post.pot_odds', 'post.overcall', 'post.overfold', 'post.blockers', 'post.equity_realization', 'post.bet_sizing', 'post.range_adv', 'post.nut_adv', 'post.board_texture', 'post.spr'];
const FIRST = ['post.value_bet', 'post.bluff_select', 'post.overbluff', 'post.underbluff', 'post.bet_sizing', 'post.range_adv', 'post.nut_adv', 'post.blockers', 'post.board_texture'];
const STREET_DIFF: Record<string, number> = { flop: 0.55, turn: 0.65, river: 0.75 };

export function preflopEntries(charts: ChartSpot[]): CatalogEntry[] {
  return charts.map((s) => {
    const rfi = s.id.startsWith('rfi-');
    const concepts = rfi ? ['pf.open_range', 'pf.position', 'pf.hand_selection']
      : ['pf.3bet', 'pf.call_vs_open', 'pf.hand_selection', ...(s.hero === 'SB' || s.hero === 'BB' ? ['pf.blind_defense'] : [])];
    return { id: `pre:${s.id}`, kind: 'preflop', format: 'cash', street: 'preflop', position: s.hero, concepts, difficulty: rfi ? 0.25 : 0.45, label: s.name };
  });
}

export function pushfoldEntries(presetFilter = ''): CatalogEntry[] {
  return PF_PRESETS.filter((p) => !presetFilter || p.id === presetFilter).flatMap((p) => PF_NODES.map((node) => {
    const info = PF_NODE_INFO[node];
    const concepts = node === 'bbOvercall' ? ['icm.overcall', 'icm.risk_premium'] : info.act === 'Push' ? ['icm.push'] : ['icm.call', 'icm.risk_premium'];
    const base = node === 'bbOvercall' ? 0.75 : info.act === 'Push' ? 0.4 : 0.6;
    const adj = p.id === 'wta' ? -0.1 : p.id === 'sat' ? 0.1 : 0;
    return { id: `pf:${p.id}:${node}`, kind: 'pushfold', format: 'tournament', street: 'preflop', position: PF_SEATS[info.hero], concepts,
      difficulty: Math.min(1, Math.max(0, base + adj)), label: `${p.short} · ${info.label}` } as CatalogEntry;
  }));
}

/** Postflop entries for the streets the loaded tree reaches (river only when nothing is loaded: a random river gets solved). */
export function postflopEntries(boardLength: number | null, format: 'cash' | 'tournament' = 'cash'): CatalogEntry[] {
  const streets: Street[] = boardLength === 3 ? ['flop', 'turn', 'river'] : boardLength === 4 ? ['turn', 'river'] : ['river'];
  return streets.flatMap((st) => [
    { id: `post:${st}:facing`, kind: 'postflop', format, street: st, concepts: FACING, difficulty: STREET_DIFF[st] + 0.05, label: `${st} facing a bet` },
    { id: `post:${st}:first`, kind: 'postflop', format, street: st,
      concepts: [...FIRST, ...(st === 'flop' ? ['post.cbet'] : ['post.turn_river_aggr'])], difficulty: STREET_DIFF[st], label: `${st} checked to / first in` },
  ] as CatalogEntry[]);
}

/** Range painting and frequency estimation entries (issue #27): chart spots, plus the loaded tree's first decision. */
export function rangeDrillEntries(charts: ChartSpot[], tree: { street: Street } | null): CatalogEntry[] {
  const conceptOf = (s: ChartSpot) => (s.id.startsWith('rfi-') ? 'pf.open_range' : s.hero === 'SB' || s.hero === 'BB' ? 'pf.blind_defense' : 'pf.call_vs_open');
  const pre = charts.flatMap((s) => [
    { id: `range:${s.id}`, kind: 'range', format: 'cash', street: 'preflop', position: s.hero, concepts: [conceptOf(s)], difficulty: 0.5, label: `Paint: ${s.name}` },
    { id: `freq:${s.id}`, kind: 'frequency', format: 'cash', street: 'preflop', position: s.hero, concepts: [conceptOf(s)], difficulty: 0.45, label: `How often: ${s.name}` },
  ] as CatalogEntry[]);
  if (!tree) return pre;
  const concepts = tree.street === 'flop' ? ['post.cbet'] : ['post.value_bet', 'post.bluff_select'];
  return [...pre,
    { id: 'range:tree', kind: 'range', format: 'cash', street: tree.street, concepts, difficulty: 0.7, label: 'Paint the betting range' },
    { id: 'freq:tree', kind: 'frequency', format: 'cash', street: tree.street, concepts, difficulty: 0.6, label: 'How often does the range bet' },
  ];
}
