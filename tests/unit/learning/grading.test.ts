import { describe, expect, it } from 'vitest';
import { GRADES, gradeDecision, gradeRecord, isMissGrade, normalizedLoss, severity, toLegacy } from '../../../src/learning/grading';
import { binomialTwoSided, detectLeaks, holm, testBucket } from '../../../src/learning/leaks';
import { mulberry32, type Rng } from '../../../src/learning/rng';
import type { ActionRecord, DecisionRecord } from '../../../src/learning/types';
import { DEFAULTS } from '../../../src/learning/config';

const A = (spec: [string, number, number | null][]): ActionRecord[] => spec.map(([kind, freq, ev]) => ({ label: kind, kind, freq, ev }));
const g = (actions: ActionRecord[], chosen: number, loss: number | null, extra: Partial<Parameters<typeof gradeDecision>[0]> = {}) =>
  gradeDecision({ actions, chosen, loss, ...extra }).grade;

describe('six-level grade boundaries', () => {
  const two = (f: number) => A([['fold', 1 - f, 0], ['call', f, -1]]);
  it('optimal: f ≥ 0.5 or the most frequent action', () => {
    expect(g(two(0.5), 1, 0.3)).toBe('optimal');
    expect(g(A([['fold', 0.3, -0.5], ['call', 0.3, -0.4], ['raise', 0.4, 0]]), 2, 0)).toBe('optimal');
  });
  it('acceptable: f ≥ 0.10 or loss within tolerance', () => {
    expect(g(two(0.1), 1, 0.2)).toBe('acceptable');
    expect(g(two(0.09), 1, 0.005)).toBe('acceptable');
    expect(g(two(0.09), 1, 0.0051)).toBe('minor');
  });
  it('minor / moderate / major / critical by loss', () => {
    expect(g(two(0), 1, 0.02)).toBe('minor');
    expect(g(two(0), 1, 0.0201)).toBe('moderate');
    expect(g(two(0), 1, 0.05)).toBe('moderate');
    expect(g(two(0), 1, 0.0501)).toBe('major');
    expect(g(two(0), 1, 0.12)).toBe('major');
    expect(g(two(0), 1, 0.1201)).toBe('critical');
  });
  it('tolerance widens with solver exploitability', () => {
    expect(g(two(0), 1, 0.015)).toBe('minor');
    expect(g(two(0), 1, 0.015, { exploitabilityPct: 1 })).toBe('acceptable'); // tol = 2 × 1% = 2%
    expect(gradeDecision({ actions: two(0), chosen: 1, loss: 0.015, exploitabilityPct: 1 }).tolerance).toBeCloseTo(0.02);
  });
  it('folding the nuts and calling drawing dead are critical', () => {
    expect(g(A([['fold', 0.4, 0], ['call', 0.6, 3]]), 0, 0.3, { facing: true, heroEquity: 1 })).toBe('critical');
    expect(g(A([['fold', 0.6, 0], ['call', 0.4, -1]]), 1, 0.1, { facing: true, heroEquity: 0 })).toBe('critical');
    expect(g(A([['fold', 0.6, 0], ['call', 0.4, -1]]), 1, 0.1, { facing: true, heroEquity: 0.3 })).toBe('acceptable');
  });
  it('unscorable: missing EVs or frequencies, unconverged solve, pure indifference', () => {
    expect(g(two(0.2), 1, null)).toBe('unscorable');
    expect(g(A([['fold', null as unknown as number, 0], ['call', 1, 0]]), 1, 0)).toBe('unscorable');
    expect(g(two(0), 1, 0.3, { exploitabilityPct: 2.5 })).toBe('unscorable');
    expect(g(A([['check', 0.45, 1], ['bet', 0.3, 1], ['bet', 0.25, 1]]), 2, 0)).toBe('unscorable');
    expect(g(A([['check', 0.45, 1], ['bet', 0.3, 1], ['bet', 0.25, 0.9]]), 2, 0.01)).toBe('acceptable');
  });
  it('maps onto the legacy grades and severities', () => {
    expect(GRADES.map(toLegacy)).toEqual(['perfect', 'good', 'inaccuracy', 'inaccuracy', 'mistake', 'mistake']);
    expect(toLegacy('unscorable')).toBe('good');
    expect(GRADES.map(severity)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(GRADES.map(isMissGrade)).toEqual([false, false, true, true, true, true]);
    expect(isMissGrade('unscorable')).toBe(false);
  });
  it('can be configured', () => {
    expect(gradeDecision({ actions: two(0), chosen: 1, loss: 0.03 }, { ...DEFAULTS.grading, minor: 0.04 }).grade).toBe('minor');
  });
});

describe('normalised loss', () => {
  it('cash: loss / pot; push/fold: pool share / average share; charts: approximate', () => {
    expect(normalizedLoss('postflop', A([['fold', 0.5, 0], ['call', 0.5, -2]]), 1, { pot: 20 })).toEqual({ loss: 0.1, approx: false });
    expect(normalizedLoss('postflop', A([['fold', 0.5, 0], ['call', 0.5, -2]]), 1, {})).toEqual({ loss: null, approx: false });
    expect(normalizedLoss('pushfold', A([['fold', 0, 30], ['allin', 1, 31]]), 0, { players: 3 }).loss).toBeCloseTo(0.03);
    expect(normalizedLoss('preflop', A([['raise', 0.8, null], ['fold', 0.2, null]]), 1, {})).toMatchObject({ approx: true });
    expect(normalizedLoss('preflop', A([['raise', 0.8, null], ['fold', 0.2, null]]), 1, {}).loss).toBeCloseTo(0.6 * 0.015, 12);
    expect(normalizedLoss('postflop', A([['fold', 0.5, null], ['call', 0.5, null]]), 1, { pot: 10 })).toEqual({ loss: null, approx: false });
  });
  it('property: scaling pot and EVs together leaves L unchanged', () => {
    const rng = mulberry32(7);
    for (let t = 0; t < 300; t++) {
      const pot = 1 + rng() * 200, scale = 0.1 + rng() * 20;
      const actions = A([['fold', 0.3, 0], ['call', 0.4, (rng() - 0.5) * pot], ['raise', 0.3, (rng() - 0.5) * pot]]);
      const scaled = actions.map((a) => ({ ...a, ev: a.ev! * scale }));
      for (let c = 0; c < 3; c++) {
        expect(normalizedLoss('postflop', scaled, c, { pot: pot * scale }).loss).toBeCloseTo(normalizedLoss('postflop', actions, c, { pot }).loss!, 9);
      }
    }
  });
  it('property: push/fold losses compare across 5 bb and 25 bb (pool share, not chips)', () => {
    // the same prize-pool share lost grades the same whatever the stack depth
    const short = normalizedLoss('pushfold', A([['fold', 0, 20], ['allin', 1, 21.5]]), 0, { players: 3 });
    const deep = normalizedLoss('pushfold', A([['fold', 0, 40], ['allin', 1, 41.5]]), 0, { players: 3 });
    expect(short.loss).toBeCloseTo(deep.loss!, 12);
  });
  it('property: no valid mixed action grades worse than acceptable', () => {
    const rng = mulberry32(11);
    for (let t = 0; t < 2000; t++) {
      const k = 2 + Math.floor(rng() * 3);
      const w = Array.from({ length: k }, () => rng() ** 2);
      const sum = w.reduce((a, b) => a + b, 0);
      const freqs = w.map((x) => x / sum);
      // at equilibrium, actions played with positive frequency have (near) equal EV; add solver noise
      const actions = A(freqs.map((f, i) => [i === 0 ? 'fold' : 'call', f, 1 + (f > 0 ? (rng() - 0.5) * 1e-3 : -5)] as [string, number, number]));
      const pot = 1 + rng() * 100;
      for (let c = 0; c < k; c++) {
        if (freqs[c] < 0.1) continue; // "valid mixed action" = played at least 10%
        const loss = normalizedLoss('postflop', actions, c, { pot }).loss!;
        expect(severity(gradeDecision({ actions, chosen: c, loss }).grade as never)).toBeLessThanOrEqual(1);
      }
    }
  });
  it('grades stored records', () => {
    const d = { actions: A([['fold', 0, 0], ['call', 1, 2]]), chosen: 0, evLossNorm: 0.2, solver: { engine: 'x', version: '1', configHash: '' }, spot: { heroEquity: null, facingBb: 2 } } as unknown as DecisionRecord;
    expect(gradeRecord(d).grade).toBe('critical');
  });
});

describe('binomial test and Holm', () => {
  it('matches known values', () => {
    expect(binomialTwoSided(5, 10, 0.5)).toBeCloseTo(1, 9);
    expect(binomialTwoSided(0, 10, 0.5)).toBeCloseTo(2 / 1024, 9);
    expect(binomialTwoSided(9, 10, 0.5)).toBeCloseTo(22 / 1024, 9);
    expect(binomialTwoSided(12, 12, 0.3)).toBeCloseTo(0.3 ** 12, 12);
    expect(binomialTwoSided(0, 5, 0)).toBe(1);
    expect(binomialTwoSided(1, 5, 0)).toBe(0);
    expect(binomialTwoSided(5, 5, 1)).toBe(1);
  });
  it('Holm steps down', () => {
    expect(holm([0.01, 0.04, 0.03], 0.05)).toEqual([true, false, false]);
    expect(holm([0.01, 0.02, 0.012], 0.05)).toEqual([true, true, true]);
    expect(holm([0.2, 0.01], 0.05)).toEqual([false, true]);
  });
});

// ---- simulated players
let ids = 0;
function spot(rng: Rng, pCall: number, choose: (p: number) => number): DecisionRecord {
  const actions = A([['fold', 1 - pCall, 0], ['call', pCall, 0]]);
  return { id: `d${ids++}`, actions, chosen: choose(pCall), concepts: [{ id: 'post.overcall', weight: 0.9, evidence: '', primary: true }],
    scenario: { kind: 'postflop', key: 'k', familyKey: 'postflop:river:BB:Bet:K-r' }, grade: 'acceptable' } as unknown as DecisionRecord;
}
/** Number of decisions until the bucket is first flagged (Infinity if never within maxN). */
function firstFlag(rng: Rng, makeP: () => number, choose: (p: number) => number, maxN = 60) {
  const ds: DecisionRecord[] = [];
  for (let n = 1; n <= maxN; n++) {
    ds.push(spot(rng, makeP(), choose));
    if (testBucket(ds).length) return n;
  }
  return Infinity;
}

describe('frequency leaks (simulation)', () => {
  it('flags a player who always takes the ~30% line within 12–40 decisions', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const rng = mulberry32(seed);
      const n = firstFlag(rng, () => 0.2 + rng() * 0.2, () => 1);
      expect(n).toBeGreaterThanOrEqual(12);
      expect(n).toBeLessThanOrEqual(40);
    }
  });
  it('never reports a leak before the minimum sample', () => {
    const rng = mulberry32(3);
    const ds = Array.from({ length: 11 }, () => spot(rng, 0.3, () => 1));
    expect(testBucket(ds)).toEqual([]);
  });
  it('false-positive rate for a correctly mixing player stays under 6% (1,000 seeded runs, 40 decisions)', () => {
    let flagged = 0;
    for (let seed = 1; seed <= 1000; seed++) {
      const rng = mulberry32(10_000 + seed);
      const ds = Array.from({ length: 40 }, () => spot(rng, 0.15 + rng() * 0.7, (p) => (rng() < p ? 1 : 0)));
      if (testBucket(ds).length) flagged++;
    }
    expect(flagged / 1000).toBeLessThan(0.06);
  });
  it('reports a readable pattern message and ignores small gaps', () => {
    const rng = mulberry32(5);
    const ds = Array.from({ length: 30 }, () => spot(rng, 0.4, () => 1));
    const leak = detectLeaks(ds).find((l) => l.group === 'passive')!;
    expect(leak).toMatchObject({ concept: 'post.overcall', group: 'passive', n: 30, playerRate: 1 });
    expect(leak.message).toBe('you check/call 100% here; solver ~40% (30 hands)');
    // 1000 decisions, 45% vs 40%: significant but under the 15-point gap
    const big = Array.from({ length: 1000 }, (_, i) => spot(rng, 0.4, () => (i % 20 < 9 ? 1 : 0)));
    expect(testBucket(big)).toEqual([]);
  });
  it('skips unscorable and untagged decisions and groups by bucket', () => {
    const rng = mulberry32(6);
    const a = Array.from({ length: 20 }, () => spot(rng, 0.3, () => 1));
    const b = Array.from({ length: 20 }, () => ({ ...spot(rng, 0.3, () => 1), grade: 'unscorable' }) as DecisionRecord);
    const c = Array.from({ length: 20 }, () => ({ ...spot(rng, 0.3, () => 1), concepts: [] }) as DecisionRecord);
    expect(detectLeaks([...a, ...b, ...c])).toHaveLength(2); // fold too rarely + call too often in bucket a
  });
});
