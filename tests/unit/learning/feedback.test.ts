import { describe, expect, it } from 'vitest';
import { parseCards } from '../../../src/engine/cards';
import { buildDecision, type CaptureInput } from '../../../src/learning/capture';
import { alternatives, buildFeedback, feedbackLines, flips, mixText } from '../../../src/learning/feedback';
import { detectPatterns, familyText, nextPattern } from '../../../src/learning/patterns';
import { mulberry32, type Rng } from '../../../src/learning/rng';
import { GRADE_LABEL } from '../../../src/learning/grading';
import { riskPremium } from '../../../src/learning/features';
import type { DecisionRecord } from '../../../src/learning/types';

let seq = 0;
const make = (o: Partial<CaptureInput> & { actions: CaptureInput['actions']; chosen: number }): DecisionRecord => buildDecision({
  kind: 'postflop', sessionId: 's', key: `k${seq}`, family: ['river', 'BB', 'Bet', 'K-r'], legacyGrade: undefined, decisionMs: 1, priorEncounters: 0,
  solver: { engine: 't', version: '1', configHash: '' }, rng: mulberry32(seq++), t: seq, normPot: 10,
  spot: { heroPos: 'BB', heroCards: parseCards('QhJh'), handClass: 'QJs', board: parseCards('Ks7d2c5h9s'), potBb: 10, facingBb: 5, line: ['BTN Bet 5'] },
  ...o,
});
const call = (heroEquity: number, foldFreq: number, chosen: number, extraSpot: object = {}) => {
  const d = make({ actions: [{ label: 'Fold', kind: 'fold', freq: foldFreq, ev: 0 }, { label: 'Call', kind: 'call', freq: 1 - foldFreq, ev: foldFreq > 0.5 ? -1.2 : 1.5 }], chosen });
  Object.assign(d.spot, { heroEquity, ...extraSpot });
  return d;
};

describe('single-decision feedback', () => {
  it('header, mix, why and alternatives come from the record', () => {
    const d = call(0.2, 0.82, 1);
    const f = buildFeedback(d);
    expect(f.header).toBe(`${GRADE_LABEL[d.grade!]} · 12.0% of the pot (1.20 bb)`);
    expect(f.mix).toBe('Solver: Fold 82%, Call 18%');
    expect(f.why.length).toBe(d.concepts.length);
    for (let i = 0; i < f.why.length; i++) expect(f.why[i]).toContain(d.concepts[i].evidence);
    expect(alternatives(d).map((a) => [a.label, a.diff])).toEqual([['Fold', 0], ['Call', -1.2]]);
    expect(mixText({ actions: [{ label: 'X', kind: 'check', freq: 0.001, ev: null }, { label: 'Y', kind: 'bet', freq: 0.999, ev: null }] })).toBe('Y 100%');
  });
  it('pot-odds flip shows the break-even equity and its gap', () => {
    const d = call(0.2, 0.82, 1);
    // pot 10, facing 5 → need 5 / 15 = 33%; hero has 20% → +13%
    expect(flips(d)[0]).toBe('With ≥ 33% equity (+13%), calling breaks even: you need 5 to win 15 bb.');
    const enough = call(0.4, 0.7, 1);
    expect(flips(enough)[0]).toBe('Your 40% equity beats the 33% price; below 33% calling loses, and the solver still folds because that equity is hard to realize.');
  });
  it('no flip when it cannot be computed', () => {
    const d = call(0.2, 0.82, 1);
    d.spot.heroEquity = null;
    expect(flips(d)).toEqual([]);
    const bet = make({ actions: [{ label: 'Check', kind: 'check', freq: 0.5, ev: 1 }, { label: 'Bet 5', kind: 'bet', freq: 0.5, ev: 1 }], chosen: 0, spot: { heroPos: 'BB', heroCards: parseCards('QhJh'), handClass: 'QJs', board: parseCards('Ks7d2c5h9s'), potBb: 10 } });
    expect(flips(bet)).toEqual([]);
  });
  it('blocker flip uses the per-combo vs class frequency', () => {
    const d = call(0.3, 0.2, 0, { comboVsClass: [-0.6, 0.6] });
    // fold freq 20%, combo is 60 points below its class → other QJs fold 80%
    expect(flips(d)).toContain('Without your exact cards, other QJs combos play Fold 80% (this combo 20%): card removal changes the answer.');
  });
  it('push/fold flips: chip EV vs ICM, and a re-solved stack depth', () => {
    const d = make({
      kind: 'pushfold', family: ['sng', 'bbCallVsBtn', 'm'], actions: [{ label: 'Fold', kind: 'fold', freq: 1, ev: 33 }, { label: 'Call', kind: 'call', freq: 0, ev: 31.5 }], chosen: 1,
      spot: { heroPos: 'BB', heroCards: parseCards('AhTd'), handClass: 'ATo', street: 'preflop', board: [], icm: { payouts: [0.5, 0.3, 0.2], stacks: [10, 10, 10], node: 'bbCallVsBtn', chipFreq: 1, icmFreq: 0, riskPremium: riskPremium([10, 10, 10], [0.5, 0.3, 0.2], 0, 2) } },
    });
    const f = buildFeedback(d, { stackAlternatives: [{ stack: 12, freq: 0.1 }, { stack: 18, freq: 0.9 }] });
    expect(f.header).toMatch(/1\.50% of the prize pool$/);
    expect(f.flips).toEqual([
      'Without the payout structure (chip EV) this is a call (100% call); ICM makes it a fold (0%).',
      'At 18 bb instead of 10 bb this is a call (90% call under ICM).',
    ]);
  });
  it('detail levels', () => {
    const f = buildFeedback(call(0.2, 0.82, 1));
    expect(feedbackLines(f, 'short')).toHaveLength(2);
    const std = feedbackLines(f, 'standard');
    expect(std).toContain(f.mix);
    expect(std.some((l) => l.startsWith('What would change it: With ≥ 33%'))).toBe(true);
    expect(feedbackLines(f, 'full').slice(-2)).toEqual(['Fold: 82% (best EV)', 'Call: 18% (-1.20 vs best)']);
    const pre = make({ kind: 'preflop', family: ['rfi-btn', 'AKo'], actions: [{ label: 'Raise', kind: 'raise', freq: 1, ev: null }, { label: 'Fold', kind: 'fold', freq: 0, ev: null }], chosen: 1,
      spot: { heroPos: 'BTN', heroCards: parseCards('AhKd'), handClass: 'AKo', street: 'preflop', board: [], spotId: 'rfi-btn' } });
    expect(buildFeedback(pre).header).toBe('Minor error · 1.5% (approx., from chart frequencies)');
    expect(feedbackLines(buildFeedback(pre), 'full').slice(-1)[0]).toBe('Fold: 0%');
  });
});

describe('recurring patterns', () => {
  /** A learner who calls a river bluff-catch spot with probability pCall where the solver calls 40%. */
  function learner(pCall: number, n: number, rng: Rng, family = ['river', 'BB', 'Bet', 'K-r']) {
    return Array.from({ length: n }, () => {
      const chosen = rng() < pCall ? 1 : 0;
      return make({ family, actions: [{ label: 'Fold', kind: 'fold', freq: 0.6, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.4, ev: 0 }], chosen });
    });
  }
  it('finds a known frequency leak within ~40 decisions with a precise message', () => {
    let found = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const rng = mulberry32(seed), ds = learner(0.85, 40, rng);
      const p = detectPatterns(ds).find((x) => x.kind === 'frequency' && x.message.includes('checked or called'));
      if (p) { found++; expect(p.message).toMatch(/^Over your last 40 river spots in the BB after Bet \(.+\), you checked or called \d+%; the solver does ~40%\.$/); }
    }
    expect(found).toBeGreaterThanOrEqual(19);
  });
  it('a correct learner rarely triggers a false pattern', () => {
    let flagged = 0;
    for (let seed = 1; seed <= 300; seed++) if (detectPatterns(learner(0.4, 40, mulberry32(1000 + seed))).some((p) => p.kind === 'frequency')) flagged++;
    expect(flagged / 300).toBeLessThan(0.06);
  });
  it('repeated costly misses in a bucket', () => {
    const ds = Array.from({ length: 4 }, () => make({ actions: [{ label: 'Fold', kind: 'fold', freq: 0.95, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.05, ev: -1.5 }], chosen: 1 }));
    const p = detectPatterns(ds).find((x) => x.kind === 'costly')!;
    expect(p.message).toBe(`4 costly mistakes in river spots in the BB after Bet (Overcalling) in your last 4 hands, 6.00 bb lost in total.`);
  });
  it('systematic direction by sign test', () => {
    const folds = Array.from({ length: 9 }, () => { const d = call(0.4, 0.05, 0); return d; });
    const calls = Array.from({ length: 1 }, () => call(0.1, 0.95, 1));
    const p = detectPatterns([...folds, ...calls]).find((x) => x.kind === 'direction')!;
    expect(p.message).toBe('You tend to fold too often: 9 of your last 10 mistakes in these spots went that way (Overfolding).');
    expect(detectPatterns([...folds.slice(0, 4), ...calls]).some((x) => x.kind === 'direction')).toBe(false);
  });
  it('shows a pattern at most once per 20 decisions, only one related to the answer', () => {
    const ds = learner(1, 30, mulberry32(3));
    const pats = detectPatterns(ds);
    const d = ds[ds.length - 1];
    const first = nextPattern(pats, d, {}, 30)!;
    expect(first).not.toBeNull();
    expect(nextPattern(pats, d, { [first.id]: 25 }, 30)?.id).not.toBe(first.id);
    expect(nextPattern(pats, d, { [first.id]: 10 }, 30)?.id).toBe(first.id);
    expect(nextPattern(pats, { ...d, concepts: [] } as DecisionRecord, {}, 30)).toBeNull();
  });
  it('family text', () => {
    expect(familyText('preflop:bb-vs-btn:A5s')).toBe('A5s in BB VS BTN opens');
    expect(familyText('preflop:rfi-co:K9o')).toBe('K9o in CO opens');
    expect(familyText('pushfold:sng:bbCallVsBtn:m')).toBe('bbCallVsBtn push/fold spots (sng)');
    expect(familyText('other')).toBe('other');
  });
});
