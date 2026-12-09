import { describe, expect, it } from 'vitest';
import { computeAllMastery, computeMastery, confidenceLabel, explainMastery, levelOf, quality } from '../../../src/learning/mastery';
import { mulberry32 } from '../../../src/learning/rng';
import type { DecisionRecord, Grade } from '../../../src/learning/types';
import type { Leak } from '../../../src/learning/leaks';

const DAY = 86_400_000, T0 = Date.UTC(2026, 0, 1);
const C = 'post.overcall';
let ids = 0;
function rec(t: number, family: string, grade: Grade, L: number, prior: number, weight = 0.9): DecisionRecord {
  return { id: `d${ids++}`, t, grade, evLossNorm: L, priorEncounters: prior, concepts: [{ id: C, weight, evidence: '', primary: true }],
    scenario: { kind: 'postflop', key: 'k', familyKey: family } } as unknown as DecisionRecord;
}
interface Sim { n: number; families: number; perDay: number; pCorrect: (i: number) => number; seed?: number; start?: number; missLoss?: [number, number] }
function simulate(s: Sim): DecisionRecord[] {
  const rng = mulberry32(s.seed ?? 1), seen = new Map<string, number>(), out: DecisionRecord[] = [];
  const [lo, hi] = s.missLoss ?? [0.04, 0.12];
  for (let i = 0; i < s.n; i++) {
    const fam = `f${Math.floor(rng() * s.families)}`, prior = seen.get(fam) ?? 0;
    seen.set(fam, prior + 1);
    const t = (s.start ?? T0) + Math.floor(i / s.perDay) * DAY + (i % s.perDay) * 60_000;
    const ok = rng() < s.pCorrect(i);
    const L = lo + rng() * (hi - lo);
    out.push(ok ? rec(t, fam, rng() < 0.7 ? 'optimal' : 'acceptable', 0, prior) : rec(t, fam, L > 0.12 ? 'critical' : L > 0.05 ? 'major' : 'moderate', L, prior));
  }
  return out;
}
const lastT = (ds: DecisionRecord[]) => ds[ds.length - 1].t;
const at = (ds: DecisionRecord[], now = lastT(ds) + 1000, leaks?: Leak[]) => computeMastery(C, ds, { now, leaks });

describe('mastery basics', () => {
  it('starts neutral with no evidence and low confidence', () => {
    const m = computeMastery(C, [], { now: T0 });
    expect(m.score).toBe(50);
    expect(m.confidence).toBe(0);
    expect(m.confidenceLabel).toBe('low');
  });
  it('quality: 1 for optimal/acceptable, 0 for critical, linear in loss otherwise', () => {
    expect(quality({ grade: 'optimal', evLossNorm: 0.5 })).toBe(1);
    expect(quality({ grade: 'acceptable', evLossNorm: 0.01 })).toBe(1);
    expect(quality({ grade: 'critical', evLossNorm: 0.01 })).toBe(0);
    expect(quality({ grade: 'moderate', evLossNorm: 0.03 })).toBeCloseTo(0.75);
    expect(quality({ grade: 'major', evLossNorm: 0.2 })).toBe(0);
    expect(quality({ grade: 'minor', evLossNorm: null })).toBeCloseTo(0.5);
  });
  it('levels and confidence labels', () => {
    expect([10, 30, 50, 70, 90, 97].map((s) => levelOf(s, false))).toEqual(['weakness', 'developing', 'intermediate', 'proficient', 'advanced', 'advanced']);
    expect(levelOf(97, true)).toBe('mastered');
    expect([0.2, 0.5, 0.8].map(confidenceLabel)).toEqual(['low', 'medium', 'high']);
  });
  it('ignores unscorable, migrated and untagged decisions', () => {
    const d = [rec(T0, 'f', 'optimal', 0, 0), { ...rec(T0, 'f', 'optimal', 0, 1), grade: 'unscorable' }, { ...rec(T0, 'f', 'optimal', 0, 2), migrated: true },
      { ...rec(T0, 'f', 'optimal', 0, 3), concepts: [] }] as DecisionRecord[];
    expect(at(d).terms.decisions).toBe(1);
  });
});

describe('gates', () => {
  it('ten correct answers in one family cannot exceed 80', () => {
    const ds = Array.from({ length: 10 }, (_, i) => rec(T0 + i * DAY, 'only', 'optimal', 0, i));
    const m = at(ds);
    expect(m.score).toBeLessThanOrEqual(80);
    expect(m.terms.gates.join()).toMatch(/families/);
  });
  it('above 95 needs many families and spaced reviews', () => {
    const crammed = simulate({ n: 300, families: 10, perDay: 300, pCorrect: () => 1 });
    expect(at(crammed).score).toBeLessThanOrEqual(90);
    const spaced = simulate({ n: 300, families: 10, perDay: 10, pCorrect: () => 1 });
    const m = at(spaced);
    expect(m.score).toBeGreaterThan(95);
    expect(m.level).toBe('mastered');
  });
  it('open frequency leaks cost 10 points each', () => {
    const ds = simulate({ n: 120, families: 8, perDay: 6, pCorrect: () => 0.8 });
    const leak = { concept: C } as Leak, other = { concept: 'post.overfold' } as Leak;
    expect(at(ds).score - at(ds, undefined, [leak, other]).score).toBeCloseTo(10, 5);
  });
});

describe('simulated learners', () => {
  it('improving: mastery trends up and confidence rises', () => {
    const ds = simulate({ n: 300, families: 8, perDay: 8, pCorrect: (i) => 0.3 + 0.65 * (i / 300) });
    const checkpoints = [60, 150, 300].map((n) => at(ds.slice(0, n)));
    expect(checkpoints[1].score).toBeGreaterThan(checkpoints[0].score);
    expect(checkpoints[2].score).toBeGreaterThan(checkpoints[1].score + 5);
    expect(checkpoints[2].confidence).toBeGreaterThan(checkpoints[0].confidence);
  });
  it('struggling: stays below 40', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const ds = simulate({ n: 150, families: 8, perDay: 8, pCorrect: () => 0.2, seed, missLoss: [0.06, 0.2] });
      expect(at(ds).score).toBeLessThan(40);
    }
  });
  it('inconsistent: mid score with medium confidence', () => {
    const ds = simulate({ n: 20, families: 8, perDay: 4, pCorrect: () => 0.55, seed: 4, missLoss: [0.08, 0.2] });
    const m = at(ds);
    expect(m.score).toBeGreaterThan(35);
    expect(m.score).toBeLessThan(70);
    expect(m.confidenceLabel).toBe('medium');
  });
  it('skilled: passes 80 within 60 decisions', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const ds = simulate({ n: 60, families: 8, perDay: 5, pCorrect: () => 0.95, seed });
      let reached = -1;
      for (let n = 1; n <= ds.length && reached < 0; n++) if (at(ds.slice(0, n)).score > 80) reached = n;
      expect(reached).toBeGreaterThan(0);
    }
  });
  it('skilled then a 90-day pause decays score and confidence', () => {
    const ds = simulate({ n: 150, families: 8, perDay: 6, pCorrect: () => 0.95 });
    const fresh = at(ds), paused = at(ds, lastT(ds) + 90 * DAY);
    expect(paused.score).toBeLessThan(fresh.score - 5);
    expect(paused.confidence).toBeLessThan(fresh.confidence);
    expect(paused.terms.decay).toBeCloseTo(0.9 ** 3, 3);
  });
  it("doesn't overreact: one critical mistake costs < 10 points, many cost a lot", () => {
    const ds = simulate({ n: 200, families: 8, perDay: 8, pCorrect: () => 0.97 });
    const base = at(ds).score, t = lastT(ds);
    const one = [...ds, rec(t + 60_000, 'f1', 'critical', 0.3, 50)];
    expect(base - at(one).score).toBeLessThan(10);
    expect(base - at(one).score).toBeGreaterThan(0);
    const many = [...ds, ...Array.from({ length: 30 }, (_, i) => rec(t + (i + 1) * 60_000, `f${i % 8}`, 'critical', 0.3, 50))];
    expect(base - at(many).score).toBeGreaterThan(15);
  });
  it('transfer: weak first encounters pull the score down', () => {
    const good = simulate({ n: 100, families: 8, perDay: 5, pCorrect: () => 0.9 });
    const badFirst = good.map((d) => (d.priorEncounters === 0 ? { ...d, grade: 'critical', evLossNorm: 0.3 } as DecisionRecord : d));
    expect(at(badFirst).terms.transfer).toBeLessThan(at(good).terms.transfer);
    expect(at(badFirst).score).toBeLessThan(at(good).score);
  });
});

describe('explanations', () => {
  it('lists the terms and the five most influential decisions', () => {
    const ds = simulate({ n: 40, families: 3, perDay: 40, pCorrect: () => 0.7 });
    const e = explainMastery(C, ds, { now: lastT(ds) + 31 * DAY, leaks: [{ concept: C } as Leak] });
    expect(e.top).toHaveLength(5);
    expect(e.top[0].influence).toBeGreaterThanOrEqual(e.top[4].influence);
    expect(e.lines.join('\n')).toMatch(/Quality .* over 40 decisions/);
    expect(e.lines.join('\n')).toMatch(/Decayed/);
    expect(e.lines.join('\n')).toMatch(/−10 for open frequency leaks/);
  });
  it('computes every tagged concept', () => {
    const ds = [rec(T0, 'f', 'optimal', 0, 0), { ...rec(T0, 'g', 'major', 0.08, 0), concepts: [{ id: 'post.blockers', weight: 0.5, evidence: '' }] } as DecisionRecord];
    expect([...computeAllMastery(ds, { now: T0 }).keys()]).toEqual(['post.blockers', C]);
  });
  it('is deterministic', () => {
    const ds = simulate({ n: 80, families: 6, perDay: 4, pCorrect: () => 0.7 });
    expect(at(ds)).toEqual(at(JSON.parse(JSON.stringify(ds))));
  });
});
