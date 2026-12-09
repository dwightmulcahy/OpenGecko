import { describe, expect, it } from 'vitest';
import { WARMUP_WEIGHTS, hintFor, phaseOf, sessionSummary, stageOf, unseenConcept } from '../../../src/learning/sessions';
import { computeAllMastery, computeMastery, quality } from '../../../src/learning/mastery';
import { createProfile } from '../../../src/learning/profile';
import { onDecision } from '../../../src/learning/scheduler';
import { mulberry32 } from '../../../src/learning/rng';
import { pick, type CatalogEntry, type ConceptView } from '../../../src/learning/select';
import type { DecisionRecord, Grade } from '../../../src/learning/types';

const V = (mastery: number, confidence: number, seen = 10): ConceptView => ({ mastery, confidence, seen, severity: 0, errorRate: 0.3, recentMajor: false, overdue: 0 });
let n = 0;
const rec = (grade: Grade, extra: Partial<DecisionRecord> = {}) => ({
  id: `x${n++}`, t: 1000 * n, grade, source: 'training', sessionId: 'S', evLossNorm: grade === 'optimal' ? 0 : 0.08, priorEncounters: 1, spot: { handClass: 'AKs' },
  concepts: [{ id: 'post.overcall', weight: 0.9, evidence: '', primary: true }], scenario: { kind: 'postflop', key: `k${n}`, familyKey: 'postflop:river:BB:Bet:K-r' },
  actions: [{ label: 'Fold', kind: 'fold', freq: 0.9, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.1, ev: -1 }], chosen: 0, ...extra,
}) as unknown as DecisionRecord;

describe('stages', () => {
  it('worked example → help → independent by thresholds', () => {
    expect(stageOf(undefined, false)).toBe('worked');
    expect(stageOf(V(50, 0.19), false)).toBe('worked');
    expect(stageOf(V(50, 0.19), true)).toBe('independent');
    expect(stageOf(V(39, 0.5), false)).toBe('help');
    expect(stageOf(V(40, 0.5), false)).toBe('independent');
    expect(stageOf(V(30, 0.1), true)).toBe('help');
  });
  it('hints are data-backed and computable only', () => {
    expect(hintFor({ kind: 'postflop', facingBb: 5, potBb: 10 })).toBe('Price check: calling 5 bb to win 15 bb needs 33% equity.');
    expect(hintFor({ kind: 'postflop', comboVsClass: [0.4, -0.4], handClass: 'QJs', facingBb: 5, potBb: 10 })).toBe('Your exact cards matter here: the solver plays this QJs 40% differently from other QJs combos.');
    expect(hintFor({ kind: 'postflop', facingBb: 0, potBb: 10 })).toBeNull();
    expect(hintFor({ kind: 'preflop', heroPos: 'BTN', verb: 'opens', rangeShare: 0.43 })).toBe('Range size: the BTN opens about 43% of all hands here.');
    expect(hintFor({ kind: 'preflop' })).toBeNull();
    expect(hintFor({ kind: 'pushfold', riskPremium: 0.08, effStackBb: 10 })).toBe('ICM risk premium: you need about 8% more equity than chip EV would to call here.');
    expect(hintFor({ kind: 'pushfold', riskPremium: null, effStackBb: 10 })).toBe('Effective stack: 10 bb.');
    expect(hintFor({ kind: 'pushfold' })).toBeNull();
  });
  it('hints cap quality at 3 of 5; worked examples are not evidence and are not scheduled', () => {
    expect(quality(rec('optimal', { hint: true }))).toBe(0.6);
    const w = rec('major', { worked: true });
    expect(computeMastery('post.overcall', [w], { now: 1e7 }).terms.decisions).toBe(0);
    const p = createProfile(0);
    onDecision(p, w, 0, mulberry32(1));
    expect(p.schedule).toEqual([]);
  });
});

describe('sessions', () => {
  it('warm-up 2, main block, close with 2 reviews and one new concept', () => {
    const phases = Array.from({ length: 20 }, (_, i) => phaseOf(i, 20));
    expect(phases.slice(0, 2)).toEqual(['warmup', 'warmup']);
    expect(phases.slice(2, 17).every((p) => p === 'main')).toBe(true);
    expect(phases.slice(17)).toEqual(['close-review', 'close-review', 'close-new']);
    expect(phaseOf(3, 5)).toBe('main');
  });
  it('warm-up picks come only from mastered / partial concepts (seeded selector)', () => {
    const concepts = new Map<string, ConceptView>([['a', V(20, 0.7)], ['b', V(60, 0.6)], ['c', V(90, 0.9)], ['d', V(50, 0, 0)]]);
    const catalog = ['a', 'b', 'c', 'd'].map((c) => ({ id: c, kind: 'preflop', format: 'cash', street: 'preflop', concepts: [c], difficulty: 0.5, label: c }) as CatalogEntry);
    const rng = mulberry32(4);
    for (let t = 0; t < 200; t++) {
      const pk = pick({ mode: 'adaptive', concepts, history: [], weights: WARMUP_WEIGHTS }, catalog, undefined, rng)!;
      expect(['b', 'c']).toContain(pk.concept);
      expect(['partial', 'mastered']).toContain(pk.bucket);
    }
  });
  it('closing worked example uses a concept never seen', () => {
    const views = new Map([['a', V(50, 0.5)], ['b', V(50, 0, 0)]]);
    expect(unseenConcept(['a', 'b', 'c'], views, {})).toBe('b');
    expect(unseenConcept(['a', 'b', 'c'], views, { b: true })).toBe('c');
    expect(unseenConcept(['a'], views, {})).toBeNull();
  });
  it('summary numbers match the session records', () => {
    const p = createProfile(0);
    const before = computeAllMastery([], { now: 0 });
    const session = [rec('optimal'), rec('optimal'), rec('major', { evLossNorm: 0.1 }), rec('moderate', { evLossNorm: 0.04 }), rec('optimal', { worked: true }), { ...rec('optimal'), grade: 'unscorable' } as DecisionRecord];
    p.decisions = session;
    for (const d of session) onDecision(p, d, d.t, mulberry32(1));
    const s = sessionSummary(session, before, computeAllMastery(p.decisions, { now: 1e5 }), p, 1e5);
    expect(s.decisions).toBe(4); // worked and unscorable excluded
    expect(s.accuracy).toBe(0.5);
    expect(s.loss).toBeCloseTo((0 + 0 + 0.1 + 0.04) / 4);
    expect(s.mistakes.map((m) => m.grade)).toEqual(['major', 'moderate']);
    expect(s.mistakes[0].text).toBe('river spots in the BB after Bet with AKs');
    expect(s.moved[0].concept).toBe('post.overcall');
    expect(s.nextReview).toMatch(/^1 review within the next \d+ hands$/);
    const empty = sessionSummary([], before, before, createProfile(0), 0);
    expect(empty).toMatchObject({ decisions: 0, accuracy: 0, loss: null, nextReview: 'no reviews scheduled', focus: null });
  });
});
