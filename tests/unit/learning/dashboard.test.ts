import { describe, expect, it } from 'vitest';
import { buildDashboard, drilldown } from '../../../src/learning/dashboard';
import { explainMastery } from '../../../src/learning/mastery';
import { createProfile } from '../../../src/learning/profile';
import { onDecision } from '../../../src/learning/scheduler';
import { mulberry32 } from '../../../src/learning/rng';
import type { DecisionRecord, Grade, LearningProfile } from '../../../src/learning/types';

const DAY = 86_400_000, T0 = Date.UTC(2026, 0, 1);
const CONCEPTS = ['post.overcall', 'post.overfold', 'post.value_bet', 'pf.open_range', 'icm.call', 'post.blockers'];
const POS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'], STREETS = ['preflop', 'flop', 'turn', 'river'];

function profile(n: number, seed = 1, days = 60): LearningProfile {
  const rng = mulberry32(seed), p = createProfile(T0);
  for (let i = 0; i < n; i++) {
    const t = T0 + Math.floor((i / Math.max(1, n)) * days * DAY);
    const skill = 0.4 + 0.5 * (i / n), ok = rng() < skill;
    const grade: Grade = ok ? 'optimal' : (['minor', 'moderate', 'major', 'critical'] as Grade[])[Math.floor(rng() * 4)];
    const c = CONCEPTS[Math.floor(rng() * CONCEPTS.length)], street = STREETS[Math.floor(rng() * 4)];
    const kind = street === 'preflop' ? (c.startsWith('icm') ? 'pushfold' : 'preflop') : 'postflop';
    const assessment = i % 10 === 9;
    const d = {
      id: `d${i}`, t, sessionId: `s${Math.floor(t / DAY)}`, mode: 'adaptive', source: assessment ? 'assessment' : 'training', ...(assessment ? { assessmentId: `a${Math.floor(i / 100)}` } : {}),
      grade, evLossNorm: ok ? 0 : 0.02 + rng() * 0.15, evLossBb: ok ? 0 : rng() * 3, decisionMs: 3000, priorEncounters: Math.floor(rng() * 5),
      concepts: [{ id: c, weight: 0.9, evidence: `evidence ${i}`, primary: true }],
      scenario: { kind, key: `k${i}`, familyKey: `${kind}:f${Math.floor(rng() * 12)}` },
      spot: { heroPos: POS[Math.floor(rng() * 6)], street, format: kind === 'pushfold' ? 'tournament' : 'cash', board: [], handClass: 'AKs' },
      actions: [{ label: 'Fold', kind: 'fold', freq: 0.5, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.5, ev: 0 }], chosen: ok ? 0 : 1,
    } as unknown as DecisionRecord;
    p.decisions.push(d);
    onDecision(p, d, t, rng);
  }
  return p;
}

describe('dashboard model', () => {
  it('renders every panel on a cold-start profile', () => {
    const m = buildDashboard(createProfile(T0), T0, mulberry32(1));
    expect(m.overview).toMatchObject({ mastery: null, recentLoss: null, assessment: null, transferGap: null, reviewsDue: 0, decisions: 0 });
    expect(m.concepts).toEqual([]);
    expect(m.heatmap).toHaveLength(24);
    expect(m.upcomingReviews).toHaveLength(14);
    expect(m.lossOverTime.length).toBeGreaterThanOrEqual(1);
    expect([m.sessions, m.assessments, m.frequentMistakes, m.improving]).toEqual([[], [], [], []]);
  });
  it('small profile: numbers carry their n and training/unseen stay apart', () => {
    const p = profile(120);
    const m = buildDashboard(p, T0 + 61 * DAY, mulberry32(1));
    expect(m.overview.decisions).toBe(108);
    expect(m.overview.recentLoss!.n).toBeLessThanOrEqual(100);
    expect(m.overview.assessment!.n).toBeGreaterThan(0);
    for (const w of m.lossOverTime) { if (w.training) expect(w.training.n).toBeGreaterThan(0); }
    expect(m.lossOverTime.some((w) => w.unseen)).toBe(true);
    expect(m.concepts.every((c) => typeof c.enoughData === 'boolean')).toBe(true);
    expect(m.sessions[0].start).toBeGreaterThanOrEqual(m.sessions[m.sessions.length - 1].start);
    expect(m.frequentMistakes.length).toBeGreaterThan(0);
    const total = m.byStreet.reduce((s, r) => s + (r.accuracy?.n ?? 0), 0);
    expect(total).toBe(108);
  });
  it('large profile (5,000 decisions) builds in under 100 ms', () => {
    const p = profile(5000, 2, 120);
    buildDashboard(p, T0 + 121 * DAY, mulberry32(1)); // warm up
    let best = Infinity, m = buildDashboard(p, T0 + 121 * DAY, mulberry32(1));
    for (let k = 0; k < 3; k++) { const t = performance.now(); m = buildDashboard(p, T0 + 121 * DAY, mulberry32(1)); best = Math.min(best, performance.now() - t); }
    expect(best).toBeLessThan((globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.COVERAGE ? 1000 : 100); // instrumented runs are slower
    expect(m.improving.length + m.declining.length).toBeGreaterThan(0);
    expect(m.retention).not.toBeNull();
  });
  it('drill-down lists exactly the decisions behind the mastery score', () => {
    const p = profile(400, 3);
    const now = T0 + 61 * DAY;
    for (const c of CONCEPTS) {
      const dd = drilldown(c, p, now);
      const e = explainMastery(c, p.decisions, { now });
      const expected = p.decisions.filter((d) => d.concepts.some((t) => t.id === c) && d.grade && d.grade !== 'unscorable');
      expect(dd.decisions.map((d) => d.id).sort()).toEqual(expected.map((d) => d.id).sort());
      expect(dd.explanation.terms.decisions).toBe(e.terms.decisions);
      expect(dd.decisions.length).toBe(e.terms.decisions + expected.filter((d) => d.source === 'assessment').length);
    }
  });
});
