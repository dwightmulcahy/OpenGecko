import { describe, expect, it } from 'vitest';
import { CLASS_COMBOS, className, NUM_COMBOS } from '../../../src/engine/cards';
import { DEFAULT_CHARTS } from '../../../src/data/charts';
import { PF_NODES } from '../../../src/engine/pushfold';
import {
  allowedFor, assessmentDue, assessmentResults, bootstrapMean, entryWeight, isHeldOut, pickFamily, planAssessment, seenFamilies, trainingVsUnseen, transferGaps,
} from '../../../src/learning/assessment';
import { mulberry32 } from '../../../src/learning/rng';
import { preflopScenario, preflopVariation } from '../../../src/learning/variation';
import { computeMastery } from '../../../src/learning/mastery';
import { conceptViews, historyOf, type CatalogEntry } from '../../../src/learning/select';
import { createProfile } from '../../../src/learning/profile';
import type { DecisionRecord, Grade } from '../../../src/learning/types';

const DAY = 86_400_000, T0 = Date.UTC(2026, 0, 1);

/** Every family the generators can produce: chart spot × hand class, push/fold preset × node × band. */
const preflopFamilies = DEFAULT_CHARTS.flatMap((s) => Array.from({ length: 169 }, (_, i) => `preflop:${s.id}:${className(Math.floor(i / 13), i % 13)}`));
const pushfoldFamilies = ['sng', 'sat', 'wta'].flatMap((p) => PF_NODES.flatMap((n) => ['s', 'm', 'l', 'x'].map((b) => `pushfold:${p}:${n}:${b}`)));

describe('held-out partition', () => {
  it('reserves about 15% of each family space, deterministically', () => {
    const share = (fs: string[]) => fs.filter((f) => isHeldOut(f)).length / fs.length;
    expect(share(preflopFamilies)).toBeGreaterThan(0.12);
    expect(share(preflopFamilies)).toBeLessThan(0.18);
    expect(share(pushfoldFamilies)).toBeGreaterThan(0.05);
    expect(share(pushfoldFamilies)).toBeLessThan(0.3);
    expect(preflopFamilies.map((f) => isHeldOut(f))).toEqual(preflopFamilies.map((f) => isHeldOut(f)));
    // a new pool version re-draws the partition
    const v2 = preflopFamilies.filter((f) => isHeldOut(f, { ...DEFAULT_CFG, poolVersion: 'v2' }));
    expect(v2).not.toEqual(preflopFamilies.filter((f) => isHeldOut(f)));
  });
  it('training and assessment never share a family', () => {
    for (const f of [...preflopFamilies, ...pushfoldFamilies]) expect(allowedFor('training', f)).not.toBe(allowedFor('assessment', f));
  });
  it('training generators never reach the partition, assessment draws only from it', () => {
    const rng = mulberry32(1), seen = new Set<string>();
    for (let t = 0; t < 400; t++) {
      const s = DEFAULT_CHARTS[t % DEFAULT_CHARTS.length];
      const fams = Array.from({ length: 169 }, (_, i) => `preflop:${s.id}:${className(Math.floor(i / 13), i % 13)}`);
      const tr = pickFamily(fams, 'training', seen, rng)!;
      expect(isHeldOut(tr)).toBe(false);
      const as = pickFamily(fams, 'assessment', seen, rng);
      if (as) { expect(isHeldOut(as)).toBe(true); seen.add(as); }
      const orig = preflopScenario(s, Math.floor(rng() * NUM_COMBOS));
      for (const kind of ['near', 'concept', 'contrast'] as const) {
        const v = preflopVariation(orig, kind, 'pf.hand_selection', DEFAULT_CHARTS, rng);
        if (v?.value) expect(isHeldOut(v.value.familyKey)).toBe(false);
        const va = preflopVariation(orig, kind, 'pf.hand_selection', DEFAULT_CHARTS, rng, undefined, 'assessment');
        if (va?.value) expect(isHeldOut(va.value.familyKey)).toBe(true);
      }
    }
  });
  it('assessments never repeat a family the player has seen', () => {
    const rng = mulberry32(2), seen = new Set<string>();
    const fams = preflopFamilies.filter((f) => f.startsWith('preflop:rfi-btn:'));
    const held = fams.filter((f) => isHeldOut(f));
    for (let i = 0; i < held.length; i++) { const f = pickFamily(fams, 'assessment', seen, rng)!; expect(seen.has(f)).toBe(false); seen.add(f); }
    expect(pickFamily(fams, 'assessment', seen, rng)).toBeNull();
    expect(seenFamilies([{ scenario: { familyKey: 'a' } }, { scenario: { familyKey: 'b' } }] as DecisionRecord[])).toEqual(new Set(['a', 'b']));
  });
});

const DEFAULT_CFG = { heldOutShare: 0.15, poolVersion: 'v1', size: 30, everyDays: 7, everyDecisions: 300, baselineAfter: 20, gapWarning: 0.15, minSamples: 8, bootstrap: 1000 };

describe('stratified plans', () => {
  const catalog: CatalogEntry[] = [
    { id: 'a', kind: 'preflop', format: 'cash', street: 'preflop', concepts: ['pf.open_range'], difficulty: 0.2, label: '' },
    { id: 'b', kind: 'preflop', format: 'cash', street: 'preflop', concepts: ['pf.4bet'], difficulty: 0.2, label: '' },
    { id: 'c', kind: 'pushfold', format: 'tournament', street: 'preflop', concepts: ['icm.call'], difficulty: 0.6, label: '' },
    { id: 'd', kind: 'postflop', format: 'cash', street: 'river', concepts: ['post.blockers'], difficulty: 0.8, label: '' },
    { id: 'e', kind: 'postflop', format: 'cash', street: 'flop', concepts: ['post.cbet', 'post.board_texture'], difficulty: 0.6, label: '' },
  ];
  it('matches the importance-weighted target (chi-square over seeded runs)', () => {
    const counts = new Map<string, number>(catalog.map((e) => [e.id, 0]));
    const runs = 400;
    for (let s = 1; s <= runs; s++) {
      const plan = planAssessment(catalog, mulberry32(s));
      expect(plan).toHaveLength(30);
      for (const e of plan) counts.set(e.id, counts.get(e.id)! + 1);
    }
    const total = catalog.reduce((a, e) => a + entryWeight(e), 0);
    let chi2 = 0;
    for (const e of catalog) { const exp = (entryWeight(e) / total) * 30 * runs; chi2 += (counts.get(e.id)! - exp) ** 2 / exp; }
    expect(chi2).toBeLessThan(18.47); // χ²(4) critical value at α = 0.001
    expect(planAssessment([], mulberry32(1))).toEqual([]);
  });
});

let n = 0;
function rec(grade: Grade, source: 'training' | 'assessment', t: number, extra: Partial<DecisionRecord> = {}): DecisionRecord {
  const L = grade === 'optimal' || grade === 'acceptable' ? 0 : grade === 'minor' ? 0.015 : grade === 'moderate' ? 0.04 : grade === 'major' ? 0.1 : 0.2;
  return { id: `r${n++}`, t, grade, source, evLossNorm: L, decisionMs: 2000, priorEncounters: source === 'assessment' ? 0 : 3, sessionId: `s${Math.floor(t / DAY)}`,
    concepts: [{ id: 'post.overcall', weight: 0.9, evidence: '', primary: true }], scenario: { kind: 'postflop', key: `k${n}`, familyKey: `f${n % 10}` },
    actions: [], chosen: 0, spot: { street: 'river' }, ...extra } as unknown as DecisionRecord;
}

describe('scheduling', () => {
  it('offers a baseline, then every 7 days or 300 hands', () => {
    const train = (k: number, t: number) => Array.from({ length: k }, (_, i) => rec('optimal', 'training', t + i));
    expect(assessmentDue(train(5, T0), T0).due).toBe(false);
    expect(assessmentDue(train(20, T0), T0)).toMatchObject({ due: true, reason: expect.stringMatching(/baseline/) });
    const after = [...train(20, T0), rec('optimal', 'assessment', T0 + 100, { assessmentId: 'a1' })];
    expect(assessmentDue(after, T0 + DAY).due).toBe(false);
    expect(assessmentDue([...after, ...train(1, T0 + DAY)], T0 + 8 * DAY).due).toBe(true);
    expect(assessmentDue([...after, ...train(300, T0 + DAY)], T0 + 2 * DAY)).toMatchObject({ due: true, reason: expect.stringMatching(/300/) });
  });
});

describe('metrics', () => {
  it('bootstrap interval brackets the mean', () => {
    const xs = Array.from({ length: 50 }, (_, i) => (i % 5) / 10);
    const ci = bootstrapMean(xs, mulberry32(3));
    expect(ci.lo).toBeLessThanOrEqual(ci.mean);
    expect(ci.hi).toBeGreaterThanOrEqual(ci.mean);
    expect(ci.hi - ci.lo).toBeLessThan(0.15);
    expect(bootstrapMean([], mulberry32(1)).n).toBe(0);
  });
  it('reports each assessment with grade counts and decision time', () => {
    const ds = [rec('optimal', 'assessment', T0, { assessmentId: 'a' }), rec('major', 'assessment', T0 + 1, { assessmentId: 'a' }),
      rec('acceptable', 'assessment', T0 + DAY, { assessmentId: 'b' }), rec('optimal', 'training', T0)];
    const r = assessmentResults(ds, mulberry32(1));
    expect(r.map((x) => x.id)).toEqual(['a', 'b']);
    expect(r[0]).toMatchObject({ decisions: 2, grades: { optimal: 1, major: 1 }, meanDecisionMs: 2000 });
    expect(r[0].loss.mean).toBeCloseTo(0.05);
  });

  /** Simulated learner over 4 weekly assessments; returns accuracy per week for training and unseen spots. */
  function simulate(kind: 'memorizer' | 'improver', seed: number) {
    const rng = mulberry32(seed), ds: DecisionRecord[] = [];
    for (let w = 0; w < 4; w++) {
      const t0 = T0 + w * 7 * DAY;
      const pTrain = kind === 'memorizer' ? 0.6 + 0.1 * w : 0.5 + 0.12 * w;
      const pUnseen = kind === 'memorizer' ? 0.45 : 0.45 + 0.12 * w;
      for (let i = 0; i < 80; i++) ds.push(rec(rng() < pTrain ? 'optimal' : 'major', 'training', t0 + i * 1000));
      for (let i = 0; i < 30; i++) ds.push(rec(rng() < pUnseen ? 'optimal' : 'major', 'assessment', t0 + DAY + i, { assessmentId: `a${w}` }));
    }
    return ds;
  }
  it('memorizer: high training accuracy, flat unseen results, transfer-gap warning', () => {
    const ds = simulate('memorizer', 4);
    const res = assessmentResults(ds, mulberry32(1));
    expect(Math.abs(res[3].quality.mean - res[0].quality.mean)).toBeLessThan(0.2);
    const gaps = transferGaps(ds);
    expect(gaps[0]).toMatchObject({ concept: 'post.overcall', warning: true });
    expect(trainingVsUnseen(ds).warning).toBe(true);
  });
  it('genuine improver: improves on both, no warning', () => {
    const ds = simulate('improver', 5);
    const res = assessmentResults(ds, mulberry32(1));
    expect(res[3].quality.mean).toBeGreaterThan(res[0].quality.mean + 0.1);
    expect(res[3].loss.mean).toBeLessThan(res[0].loss.mean);
    expect(trainingVsUnseen(ds).warning).toBe(false);
    expect(transferGaps(ds)[0].warning).toBe(false);
  });
  it('assessment answers feed only transfer, never bucket stats or pick history', () => {
    const p = createProfile(T0);
    p.decisions = [...Array.from({ length: 10 }, (_, i) => rec('optimal', 'training', T0 + i)), ...Array.from({ length: 10 }, (_, i) => rec('critical', 'assessment', T0 + 100 + i))];
    expect(conceptViews(p, T0 + 1000).get('post.overcall')!.seen).toBe(10);
    expect(historyOf(p.decisions)).toHaveLength(10);
    const m = computeMastery('post.overcall', p.decisions, { now: T0 + 1000 });
    const trainOnly = computeMastery('post.overcall', p.decisions.slice(0, 10), { now: T0 + 1000 });
    expect(m.terms.p).toBeCloseTo(trainOnly.terms.p);
    expect(m.terms.transfer).toBeLessThan(trainOnly.terms.transfer);
  });
});
