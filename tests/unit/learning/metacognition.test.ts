import { describe, expect, it } from 'vitest';
import { CONFIDENCE_PROB, WHY_TEMPLATES, calibration, confidentMiss, luckyGuess, whyAccuracy, whyNote, whyQuestion, type WhyInput } from '../../../src/learning/metacognition';
import { computeMastery, quality } from '../../../src/learning/mastery';
import { createProfile } from '../../../src/learning/profile';
import { onDecision } from '../../../src/learning/scheduler';
import { conceptViews } from '../../../src/learning/select';
import { mulberry32 } from '../../../src/learning/rng';
import type { DecisionRecord, Grade } from '../../../src/learning/types';

let n = 0;
const rec = (grade: Grade, confidence?: 1 | 2 | 3, extra: Partial<DecisionRecord> = {}) => ({
  id: `m${n++}`, t: n * 1000, grade, confidence, source: 'training', evLossNorm: grade === 'optimal' ? 0 : 0.1, priorEncounters: 2,
  concepts: [{ id: 'post.overcall', weight: 0.9, evidence: '', primary: true }], scenario: { kind: 'postflop', key: `k${n}`, familyKey: 'fam' },
  actions: [{ label: 'Fold', kind: 'fold', freq: 0.9, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.1, ev: -1 }], chosen: 0, ...extra,
}) as unknown as DecisionRecord;

describe('confidence', () => {
  it('calibration curve and Brier score on seeded data', () => {
    const rng = mulberry32(1), ds: DecisionRecord[] = [];
    const trueAcc = { 1: 0.5, 2: 0.7, 3: 0.6 } as const;
    for (let i = 0; i < 3000; i++) { const c = (1 + (i % 3)) as 1 | 2 | 3; ds.push(rec(rng() < trueAcc[c] ? 'optimal' : 'major', c)); }
    ds.push(rec('optimal')); // unrated: ignored
    const cal = calibration(ds);
    expect(cal.n).toBe(3000);
    for (const r of cal.rows) { expect(r.n).toBe(1000); expect(r.accuracy!).toBeCloseTo(trueAcc[r.confidence], 1); }
    const brier = ds.filter((d) => d.confidence).reduce((s, d) => s + (CONFIDENCE_PROB[d.confidence!] - Number(d.grade === 'optimal')) ** 2, 0) / 3000;
    expect(cal.brier).toBeCloseTo(brier, 12);
    expect(cal.overconfident).toBe(true); // "Certain" right only 60% of the time
    expect(calibration([]).brier).toBeNull();
  });
  it('confident misses and lucky guesses', () => {
    expect(confidentMiss(rec('major', 3))).toBe(true);
    expect(confidentMiss(rec('major', 2))).toBe(false);
    expect(luckyGuess(rec('optimal', 1))).toBe(true);
    expect(quality(rec('optimal', 1))).toBe(0.6);
    expect(quality(rec('optimal', 3))).toBe(1);
  });
  it('a certain-but-wrong answer always restarts the review item', () => {
    const p = createProfile(0), rng = mulberry32(2);
    onDecision(p, rec('major'), 0, rng);
    const it = p.schedule![0];
    it.step = 5; it.dueHand = null; it.dueAt = 0;
    onDecision(p, rec('moderate', 3), 1, rng); // moderate would go back 2 steps; certain → step 0
    expect(it.step).toBe(0);
  });
  it('certain-but-wrong misses raise selection severity 1.5×', () => {
    const plain = createProfile(0), sure = createProfile(0);
    plain.decisions = Array.from({ length: 6 }, () => rec('moderate', 2, { evLossNorm: 0.04 }));
    sure.decisions = Array.from({ length: 6 }, () => rec('moderate', 3, { evLossNorm: 0.04 }));
    expect(conceptViews(sure, 10_000).get('post.overcall')!.severity).toBeCloseTo(1.5 * conceptViews(plain, 10_000).get('post.overcall')!.severity);
  });
});

const input = (spot: Partial<WhyInput['spot']>, actions: WhyInput['actions'] = [{ label: 'Check', kind: 'check', freq: 0.3 }, { label: 'Bet', kind: 'bet', freq: 0.7 }]): WhyInput =>
  ({ spot: { facingBb: 0, potOdds: null, heroEquity: null, rangeEquity: null, comboVsClass: null, ...spot }, actions });

describe('why questions', () => {
  it('each template matches solver-derived truth on fixtures, only with a ≥ 10% margin', () => {
    const t = Object.fromEntries(WHY_TEMPLATES.map((x) => [x.id, x]));
    const facing = (eq: number) => input({ facingBb: 5, potOdds: 0.25, heroEquity: eq }, [{ label: 'Fold', kind: 'fold', freq: 0.5 }, { label: 'Call', kind: 'call', freq: 0.5 }]);
    expect(t.pot_odds.make(facing(0.4), 0.1)!.truth).toBe(0); // 40% vs 25%: profitable
    expect(t.pot_odds.make(facing(0.1), 0.1)!.truth).toBe(1);
    expect(t.pot_odds.make(facing(0.3), 0.1)).toBeNull(); // 5% margin: ambiguous
    expect(t.value_bluff.make(input({ heroEquity: 0.8 }), 0.1)!.truth).toBe(0);
    expect(t.value_bluff.make(input({ heroEquity: 0.15 }), 0.1)).toMatchObject({ truth: 1, concept: 'post.bluff_select' });
    expect(t.value_bluff.make(input({ heroEquity: 0.55 }), 0.1)).toBeNull();
    expect(t.value_bluff.make(input({ heroEquity: 0.9 }, [{ label: 'Check', kind: 'check', freq: 0.8 }, { label: 'Bet', kind: 'bet', freq: 0.2 }]), 0.1)).toBeNull();
    expect(t.blockers.make(input({ comboVsClass: [-0.4, 0.4] }), 0.1)!.truth).toBe(0);
    expect(t.blockers.make(input({ comboVsClass: [0.3, -0.3] }), 0.1)!.truth).toBe(1);
    expect(t.blockers.make(input({ comboVsClass: [0.1, -0.1] }), 0.1)).toBeNull();
    expect(t.range_adv.make(input({ rangeEquity: [0.6, 0.4] }), 0.1)!.truth).toBe(0);
    expect(t.range_adv.make(input({ rangeEquity: [0.37, 0.63] }), 0.1)!.truth).toBe(1);
    expect(t.range_adv.make(input({ rangeEquity: [0.52, 0.48] }), 0.1)).toBeNull();
  });
  it('prefers the picked concept and gives notes', () => {
    const i = input({ heroEquity: 0.8, rangeEquity: [0.65, 0.35] });
    expect(whyQuestion(i, 'post.range_adv')!.template).toBe('range_adv');
    expect(whyQuestion(i)!.template).toBe('value_bluff');
    expect(whyQuestion(input({}))).toBeNull();
    const q = whyQuestion(i, 'post.range_adv')!;
    expect(whyNote(q, true, false)).toMatch(/^Right reasoning \(you\)/);
    expect(whyNote(q, false, true)).toBe('Right play, but the reason was you: Range equity: you 65%, villain 35%.');
    expect(whyNote(q, true, true)).toBeNull();
  });
  it('why accuracy feeds mastery with weight 0.15 after 8 answers', () => {
    const base = Array.from({ length: 20 }, (_, i) => rec('optimal', undefined, { scenario: { kind: 'postflop', key: `b${i}`, familyKey: `f${i % 8}` } }));
    const w = (correct: boolean) => rec('optimal', undefined, { why: { template: 'pot_odds', concept: 'post.overcall', answer: 0, truth: correct ? 0 : 1, correct } });
    const few = [...base, ...Array.from({ length: 7 }, () => w(false))];
    const many = [...base, ...Array.from({ length: 8 }, () => w(false))];
    expect(whyAccuracy(many, 'post.overcall')).toEqual({ n: 8, accuracy: 0 });
    const a = computeMastery('post.overcall', few, { now: 1e6 }), b = computeMastery('post.overcall', many, { now: 1e6 });
    expect(b.score).toBeLessThan(a.score - 5);
  });
});
