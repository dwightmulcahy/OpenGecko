import { describe, expect, it } from 'vitest';
import { parseCards } from '../../../src/engine/cards';
import { buildDecision, type CaptureInput } from '../../../src/learning/capture';
import { CONCEPTS, CONCEPT_BY_ID } from '../../../src/learning/concepts';
import { riskPremium } from '../../../src/learning/features';
import { mulberry32 } from '../../../src/learning/rng';
import { TAGGER_VERSION, isScorable, retag, tagDecision } from '../../../src/learning/tagger';
import type { DecisionRecord, SpotFeatures } from '../../../src/learning/types';
import { migrateLegacy } from '../../../src/learning/profile';

const KIND: Record<string, string> = { Fold: 'fold', Check: 'check', Call: 'call', 'All-in': 'allin' };
/** "Fold 0.8 0, Call 0.2 -1" → actions (label freq ev). Bet/Raise labels may carry a size: "Bet_33% 0.7 2". */
function acts(spec: string) {
  return spec.split(',').map((p) => {
    const [label0, f, ev] = p.trim().split(/\s+/);
    const label = label0.replace('_', ' ');
    const kind = KIND[label] ?? (label.startsWith('Bet') ? 'bet' : label.startsWith('Raise') || label.startsWith('3-bet') ? 'raise' : 'call');
    return { label, kind, freq: Number(f), ev: ev === undefined || ev === '-' ? null : Number(ev) };
  });
}
let seq = 0;
function make(kind: CaptureInput['kind'], actions: string, chosen: string, spot: Partial<SpotFeatures>, extra: Partial<CaptureInput> = {}): DecisionRecord {
  const a = acts(actions);
  const i = a.findIndex((x) => x.label === chosen.replace('_', ' '));
  if (i < 0) throw new Error(`no action ${chosen}`);
  return buildDecision({
    kind, sessionId: 't', key: `k${seq}`, family: ['f'], actions: a, chosen: i, legacyGrade: 'good', decisionMs: 1000, priorEncounters: 0,
    normPot: spot.potBb ?? 10, solver: { engine: 'test', version: '1', configHash: '' }, rng: mulberry32(seq++), t: 1,
    spot: { heroPos: 'BB', heroCards: parseCards('AhKd'), handClass: 'AKo', ...spot }, ...extra,
  });
}
const RIVER = parseCards('Ks7d2c5h9s'), FLOP = parseCards('Ks7d2c'), WET = parseCards('9h8h7h'), TURN = parseCards('Ks7d2c5h');
const post = (actions: string, chosen: string, spot: Partial<SpotFeatures> = {}) =>
  make('postflop', actions, chosen, { board: RIVER, potBb: 10, ...spot });
const facing = (actions: string, chosen: string, spot: Partial<SpotFeatures> = {}) => post(actions, chosen, { facingBb: 5, line: ['BTN Bet 5'], ...spot });
const pre = (spotId: string, hero: string, actions: string, chosen: string, villain?: string, spot: Partial<SpotFeatures> = {}) =>
  make('preflop', actions, chosen, { spotId, heroPos: hero, villainPos: villain ?? null, street: 'preflop', board: [], ...spot });
const pf = (node: string, actions: string, chosen: string, icm: { icmFreq: number; chipFreq: number; riskPremium?: number | null }) =>
  make('pushfold', actions, chosen, { street: 'preflop', board: [], icm: { payouts: [0.5, 0.3, 0.2], stacks: [10, 10, 10], node, ...icm } });

interface Fx { name: string; d: DecisionRecord; has: string[]; primary?: string; not?: string[] }
const FIXTURES: Fx[] = [
  // ---- facing a bet: overcall / overfold / pot odds / equity realization
  { name: 'river hero call the solver folds', d: facing('Fold 0.82 0, Call 0.18 -1.2', 'Call', { heroEquity: 0.18 }), has: ['post.overcall', 'post.pot_odds'], primary: 'post.overcall' },
  { name: 'turn overcall', d: facing('Fold 0.7 0, Call 0.3 -0.8', 'Call', { board: TURN, heroEquity: 0.22 }), has: ['post.overcall'], primary: 'post.overcall' },
  { name: 'flop overcall raise', d: facing('Fold 0.75 0, Call 0.2 -0.4, Raise_15 0.05 -2', 'Raise_15', { board: FLOP }), has: ['post.overcall'], primary: 'post.overcall', not: ['post.pot_odds'] },
  { name: 'overcall with equity above odds is a realization miss', d: facing('Fold 0.65 0, Call 0.35 -0.5', 'Call', { heroEquity: 0.36 }), has: ['post.overcall', 'post.equity_realization'] },
  { name: 'river hero folds the solver calls', d: facing('Fold 0.1 0, Call 0.9 2.2', 'Fold', { heroEquity: 0.45 }), has: ['post.overfold', 'post.pot_odds'], primary: 'post.overfold' },
  { name: 'turn overfold vs raise-or-call', d: facing('Fold 0.2 0, Call 0.5 1, Raise_20 0.3 1.1', 'Fold', { board: TURN }), has: ['post.overfold'], primary: 'post.overfold' },
  { name: 'flop overfold', d: facing('Fold 0.05 0, Call 0.95 1.5', 'Fold', { board: FLOP, heroEquity: 0.4 }), has: ['post.overfold'] },
  { name: 'correct fold still tags overcall lightly', d: facing('Fold 0.9 0, Call 0.1 -1', 'Fold', { heroEquity: 0.1 }), has: ['post.overcall', 'post.pot_odds'], not: ['post.overfold'] },
  { name: 'correct call still tags overfold lightly', d: facing('Fold 0.1 0, Call 0.9 2', 'Call', { heroEquity: 0.5 }), has: ['post.overfold', 'post.pot_odds'], not: ['post.overcall'] },
  { name: 'mixed spot: pot odds only', d: facing('Fold 0.5 0, Call 0.5 0', 'Call', { heroEquity: 0.33 }), has: ['post.pot_odds'], not: ['post.overcall', 'post.overfold'] },
  { name: 'small mistake below tolerance is not a miss', d: facing('Fold 0.7 0, Call 0.3 -0.05', 'Call'), has: ['post.overcall'], not: ['post.equity_realization'] },
  // ---- bluffs
  { name: 'overbluff river', d: post('Check 0.9 1, Bet_75% 0.1 0.5', 'Bet_75%', { heroEquity: 0.1 }), has: ['post.bluff_select', 'post.overbluff'], primary: 'post.bluff_select', not: ['post.underbluff'] },
  { name: 'underbluff river', d: post('Check 0.2 0.5, Bet_75% 0.8 1.2', 'Check', { heroEquity: 0.08 }), has: ['post.bluff_select', 'post.underbluff'], not: ['post.overbluff'] },
  { name: 'turn overbluff', d: post('Check 0.85 1, Bet_50% 0.15 0.6', 'Bet_50%', { board: TURN, heroEquity: 0.2 }), has: ['post.overbluff'] },
  { name: 'turn underbluff', d: post('Check 0.1 0.2, Bet_50% 0.9 0.9', 'Check', { board: TURN, heroEquity: 0.25 }), has: ['post.underbluff'] },
  { name: 'correct give-up tags bluff selection', d: post('Check 0.95 0.5, Bet_75% 0.05 0.2', 'Check', { heroEquity: 0.05 }), has: ['post.bluff_select'], not: ['post.overbluff', 'post.underbluff'] },
  { name: 'correct bluff tags bluff selection', d: post('Check 0.1 0.2, Bet_75% 0.9 0.9', 'Bet_75%', { heroEquity: 0.05 }), has: ['post.bluff_select'], not: ['post.overbluff'] },
  // ---- value
  { name: 'missed value bet', d: post('Check 0.15 3, Bet_75% 0.85 4.5', 'Check', { heroEquity: 0.85 }), has: ['post.value_bet'], primary: 'post.value_bet' },
  { name: 'thin value bet', d: post('Check 0.9 2, Bet_75% 0.1 1.5', 'Bet_75%', { heroEquity: 0.62 }), has: ['post.value_bet'], primary: 'post.value_bet' },
  { name: 'turn missed value', d: post('Check 0.2 2, Bet_66% 0.8 3', 'Check', { board: TURN, heroEquity: 0.78 }), has: ['post.value_bet', 'post.turn_river_aggr'] },
  { name: 'correct value bet', d: post('Check 0.1 3, Bet_75% 0.9 4.5', 'Bet_75%', { heroEquity: 0.9 }), has: ['post.value_bet'] },
  { name: 'medium equity: no bluff or value tag', d: post('Check 0.5 1, Bet_50% 0.5 1', 'Check', { heroEquity: 0.5 }), has: ['post.turn_river_aggr'], not: ['post.value_bet', 'post.bluff_select'] },
  // ---- c-bet and sizing
  { name: 'flop c-bet miss', d: post('Check 0.1 1, Bet_33% 0.9 1.8', 'Check', { board: FLOP, line: ['BB Check'] }), has: ['post.cbet'] },
  { name: 'flop c-bet correct', d: post('Check 0.1 1, Bet_33% 0.9 1.8', 'Bet_33%', { board: FLOP, line: ['BB Check'] }), has: ['post.cbet'] },
  { name: 'flop after a check-raise is not a c-bet', d: post('Check 0.5 1, Bet_33% 0.5 1', 'Check', { board: TURN, line: ['BTN Bet 2', 'BB Call', 'Turn 5h'] }), has: [], not: ['post.cbet'] },
  { name: 'wrong size', d: post('Check 0.1 1, Bet_33% 0.8 2, Bet_150% 0.1 1.6', 'Bet_150%', { board: FLOP, heroEquity: 0.55 }), has: ['post.bet_sizing'], primary: 'post.bet_sizing' },
  { name: 'right size noted lightly', d: post('Check 0.1 1, Bet_33% 0.8 2, Bet_150% 0.1 1.6', 'Bet_33%', { board: FLOP, heroEquity: 0.55 }), has: ['post.bet_sizing'] },
  { name: 'raise sizing facing a bet', d: facing('Fold 0.1 0, Call 0.2 1, Raise_12 0.05 0.5, Raise_25 0.65 1.5', 'Raise_12', { heroEquity: 0.8 }), has: ['post.bet_sizing'] },
  { name: 'evenly split sizes: no sizing miss', d: post('Check 0.2 1, Bet_33% 0.4 2, Bet_75% 0.4 2', 'Bet_75%', { heroEquity: 0.55 }), has: [], not: ['post.bet_sizing'] },
  // ---- blockers
  { name: 'blocker call', d: facing('Fold 0.4 0, Call 0.6 0.4', 'Fold', { comboVsClass: [-0.45, 0.45] }), has: ['post.blockers'] },
  { name: 'blocker fold done right', d: facing('Fold 0.8 0, Call 0.2 -0.5', 'Fold', { comboVsClass: [0.4, -0.4] }), has: ['post.blockers'] },
  { name: 'blocker bluff', d: post('Check 0.3 0.3, Bet_75% 0.7 0.8', 'Check', { heroEquity: 0.1, comboVsClass: [-0.5, 0.5] }), has: ['post.blockers', 'post.bluff_select'] },
  { name: 'small class difference is not a blocker effect', d: facing('Fold 0.4 0, Call 0.6 0.4', 'Fold', { comboVsClass: [-0.1, 0.1] }), has: [], not: ['post.blockers'] },
  // ---- range / nut advantage
  { name: 'range advantage: missed bet', d: post('Check 0.2 1, Bet_33% 0.8 1.5', 'Check', { board: FLOP, line: ['BB Check'], rangeEquity: [0.62, 0.38] }), has: ['post.range_adv'] },
  { name: 'range disadvantage: bet into it', d: post('Check 0.85 1, Bet_75% 0.15 0.4', 'Bet_75%', { board: FLOP, rangeEquity: [0.4, 0.6] }), has: ['post.range_adv'] },
  { name: 'range advantage but the mistake goes the other way', d: post('Check 0.85 1, Bet_75% 0.15 0.4', 'Bet_75%', { board: FLOP, rangeEquity: [0.62, 0.38] }), has: [], not: ['post.range_adv'] },
  { name: 'nut advantage: missed bet', d: post('Check 0.3 1, Bet_150% 0.7 1.6', 'Check', { nutShare: [0.2, 0.05] }), has: ['post.nut_adv'] },
  { name: 'nut disadvantage: overbet into it', d: post('Check 0.8 1, Bet_150% 0.2 0.2', 'Bet_150%', { nutShare: [0.03, 0.18] }), has: ['post.nut_adv'] },
  { name: 'nut gap too small', d: post('Check 0.3 1, Bet_150% 0.7 1.6', 'Check', { nutShare: [0.1, 0.07] }), has: [], not: ['post.nut_adv'] },
  // ---- texture, spr
  { name: 'wet board miss tags texture', d: post('Check 0.1 1, Bet_33% 0.9 1.8', 'Check', { board: WET, heroEquity: 0.5 }), has: ['post.board_texture'] },
  { name: 'dry board miss has no texture tag', d: post('Check 0.1 1, Bet_33% 0.9 1.8', 'Check', { board: FLOP, heroEquity: 0.5 }), has: [], not: ['post.board_texture'] },
  { name: 'low SPR miss', d: facing('Fold 0.05 0, Call 0.1 1, All-in 0.85 2', 'Fold', { spr: 1.2 }), has: ['post.spr', 'post.overfold'] },
  { name: 'deep SPR miss: no spr tag', d: facing('Fold 0.05 0, Call 0.95 1', 'Fold', { spr: 9 }), has: ['post.overfold'], not: ['post.spr'] },
  // ---- top-3 cap
  { name: 'many tags are capped at three', d: post('Check 0.1 1, Bet_33% 0.9 2', 'Check', { board: WET, heroEquity: 0.85, rangeEquity: [0.65, 0.35], nutShare: [0.3, 0.1], spr: 1.5 }), has: ['post.value_bet'], primary: 'post.value_bet' },
  // ---- preflop
  { name: 'RFI too tight', d: pre('rfi-btn', 'BTN', 'Raise_2.5 1 -, Fold 0 -', 'Fold'), has: ['pf.open_range', 'pf.position'], primary: 'pf.open_range' },
  { name: 'RFI too loose', d: pre('rfi-utg', 'UTG', 'Raise_2.5 0 -, Fold 1 -', 'Raise_2.5'), has: ['pf.open_range'] },
  { name: 'RFI correct', d: pre('rfi-co', 'CO', 'Raise_2.5 1 -, Fold 0 -', 'Raise_2.5'), has: ['pf.open_range'] },
  { name: 'BB missed 3-bet', d: pre('bb-vs-btn', 'BB', '3-bet_11 0.9 -, Call 0.1 -, Fold 0 -', 'Call', 'BTN'), has: ['pf.blind_defense', 'pf.3bet'], primary: 'pf.3bet' },
  { name: 'BB overfold', d: pre('bb-vs-btn', 'BB', '3-bet_11 0 -, Call 1 -, Fold 0 -', 'Fold', 'BTN'), has: ['pf.blind_defense', 'pf.call_vs_open'] },
  { name: 'BB correct call', d: pre('bb-vs-co', 'BB', '3-bet_11 0 -, Call 1 -, Fold 0 -', 'Call', 'CO'), has: ['pf.blind_defense', 'pf.call_vs_open'] },
  { name: 'SB 3-bet bluff too many', d: pre('sb-vs-btn', 'SB', '3-bet_11 0 -, Call 0 -, Fold 1 -', '3-bet_11', 'BTN'), has: ['pf.blind_defense', 'pf.3bet'] },
  { name: 'BTN vs CO flat that should fold', d: pre('btn-vs-co', 'BTN', '3-bet_8 0 -, Call 0.05 -, Fold 0.95 -', 'Call', 'CO'), has: ['pf.call_vs_open'], not: ['pf.blind_defense'] },
  { name: 'suit-dependent preflop combo', d: pre('rfi-hj', 'HJ', 'Raise_2.5 0.6 -, Fold 0.4 -', 'Raise_2.5', undefined, { comboVsClass: [0.4, -0.4], handClass: 'A5s' }), has: ['pf.open_range', 'pf.hand_selection'] },
  // ---- push/fold
  { name: 'ICM shove miss', d: pf('btnPush', 'Fold 0 30, All-in 1 31.5', 'Fold', { icmFreq: 1, chipFreq: 1 }), has: ['icm.push'], primary: 'icm.push' },
  { name: 'ICM shove correct', d: pf('sbPush', 'Fold 0 30, All-in 1 31.5', 'All-in', { icmFreq: 1, chipFreq: 1 }), has: ['icm.push'] },
  { name: 'ICM call with risk premium', d: pf('bbCallVsBtn', 'Fold 1 33, Call 0 31', 'Call', { icmFreq: 0, chipFreq: 1, riskPremium: 0.09 }), has: ['icm.call', 'icm.risk_premium'], primary: 'icm.call' },
  { name: 'ICM disagreement without risk premium data', d: pf('bbCallVsSb', 'Fold 1 33, Call 0 31', 'Call', { icmFreq: 0, chipFreq: 1, riskPremium: null }), has: ['icm.call', 'icm.risk_premium'] },
  { name: 'ICM correct fold where chip EV calls', d: pf('sbCallVsBtn', 'Fold 1 33, Call 0 31', 'Fold', { icmFreq: 0, chipFreq: 1, riskPremium: 0.08 }), has: ['icm.call', 'icm.risk_premium'] },
  { name: 'agreeing call: no risk premium tag', d: pf('bbCallVsBtn', 'Fold 0 30, Call 1 32', 'Call', { icmFreq: 1, chipFreq: 1, riskPremium: 0.02 }), has: ['icm.call'], not: ['icm.risk_premium'] },
  { name: 'overcall miss', d: pf('bbOvercall', 'Fold 1 33, Call 0 29', 'Call', { icmFreq: 0, chipFreq: 0.2 }), has: ['icm.overcall'], primary: 'icm.overcall' },
  { name: 'overcall correct fold', d: pf('bbOvercall', 'Fold 1 33, Call 0 29', 'Fold', { icmFreq: 0, chipFreq: 0 }), has: ['icm.overcall'] },
];

describe('concept taxonomy', () => {
  it('has unique ids, names and sane importance', () => {
    expect(new Set(CONCEPTS.map((c) => c.id)).size).toBe(CONCEPTS.length);
    expect(CONCEPTS.length).toBe(27);
    for (const c of CONCEPTS) { expect(c.importance).toBeGreaterThan(0); expect(c.importance).toBeLessThanOrEqual(1); expect(c.description).not.toBe(''); }
  });
});

describe('tagger fixtures', () => {
  it('has about 60 labeled decisions', () => expect(FIXTURES.length).toBeGreaterThanOrEqual(60));
  for (const fx of FIXTURES) {
    it(fx.name, () => {
      const tags = fx.d.concepts, ids = tags.map((t) => t.id);
      for (const id of fx.has) expect(ids, `${ids}`).toContain(id);
      for (const id of fx.not ?? []) expect(ids).not.toContain(id);
      if (fx.primary) expect(tags.find((t) => t.primary)?.id).toBe(fx.primary);
      // invariants every scorable decision meets
      expect(tags.length).toBeGreaterThanOrEqual(1);
      expect(tags.length).toBeLessThanOrEqual(3);
      expect(tags.filter((t) => t.primary)).toHaveLength(1);
      for (const t of tags) {
        expect(CONCEPT_BY_ID.has(t.id)).toBe(true);
        expect(t.weight).toBeGreaterThanOrEqual(0.3);
        expect(t.evidence.length).toBeGreaterThan(5);
      }
      expect([...tags].sort((a, b) => b.weight - a.weight).map((t) => t.id)).toEqual(ids);
      expect(fx.d.taggerVersion).toBe(TAGGER_VERSION);
    });
  }
  it('covers every concept that has a drill spot', () => {
    const seen = new Set(FIXTURES.flatMap((f) => f.d.concepts.map((t) => t.id)));
    const missing = CONCEPTS.filter((c) => c.id !== 'pf.4bet' && !seen.has(c.id)).map((c) => c.id);
    expect(missing).toEqual([]);
  });
  it('is stable: re-tagging stored features gives the same tags', () => {
    for (const fx of FIXTURES) {
      const copy = JSON.parse(JSON.stringify(fx.d)) as DecisionRecord;
      expect(tagDecision(copy)).toEqual(fx.d.concepts);
    }
  });
});

describe('tagger edge cases', () => {
  it('gives unscorable decisions no tags', () => {
    const [m] = migrateLegacy([{ t: 1, mode: 'postflop', category: 'x', grade: 'good', evLoss: 1 }]);
    expect(isScorable(m)).toBe(false);
    expect(tagDecision(m)).toEqual([]);
  });
  it('re-tags only on version change unless forced', () => {
    const d = facing('Fold 0.82 0, Call 0.18 -1.2', 'Call');
    expect(retag(d)).toBe(false);
    d.taggerVersion = 0;
    expect(retag(d)).toBe(true);
    d.spot.heroEquity = 0.4;
    expect(retag(d, undefined, true)).toBe(true);
    expect(d.concepts.map((t) => t.id)).toContain('post.equity_realization');
  });
  it('respects config thresholds', () => {
    const d = facing('Fold 0.55 0, Call 0.45 -1', 'Call');
    expect(d.concepts.map((t) => t.id)).not.toContain('post.overcall');
    expect(tagDecision(d, { ...tagCfg(), solverPlay: 0.5 }).map((t) => t.id)).toContain('post.overcall');
  });
});

import { DEFAULTS } from '../../../src/learning/config';
const tagCfg = () => ({ ...DEFAULTS.tagger });

describe('risk premium', () => {
  it('is zero for winner-takes-all and positive with a ladder', () => {
    expect(riskPremium([10, 10, 10], [1, 0, 0], 0, 2)).toBeCloseTo(0, 6);
    const rp = riskPremium([10, 10, 10], [0.5, 0.3, 0.2], 0, 2)!;
    expect(rp).toBeGreaterThan(0.05);
    expect(rp).toBeLessThan(0.25);
    // a big stack calling a short shove risks little; a short stack calling off pays a big premium
    expect(riskPremium([5, 20, 5], [0.5, 0.3, 0.2], 0, 1)!).toBeLessThan(riskPremium([20, 5, 5], [0.5, 0.3, 0.2], 0, 1)!);
    expect(riskPremium([10, 10, 10], [0.5, 0.3, 0.2], 1, 1)).toBeNull();
  });
});
