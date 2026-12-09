import { describe, expect, it } from 'vitest';
import { DEFAULTS, type Bucket } from '../../../src/learning/config';
import { mulberry32, type Rng } from '../../../src/learning/rng';
import {
  BUCKETS, adaptWeights, bucketOf, cappedConcepts, challengeLevel, conceptViews, historyOf, pick, priorityOf, reviewTargets,
  type CatalogEntry, type ConceptView, type PickRecord, type SelectState,
} from '../../../src/learning/select';
import { buildDecision } from '../../../src/learning/capture';
import { createProfile } from '../../../src/learning/profile';
import { onDecision } from '../../../src/learning/scheduler';
import { parseCards } from '../../../src/engine/cards';
import type { DecisionRecord, Grade } from '../../../src/learning/types';

const cfg = DEFAULTS.selection;
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;
function catalogFor(concepts: string[]): CatalogEntry[] {
  return concepts.flatMap((c, i) => [0.3, 0.8].map((d, j) => ({
    id: `${c}-${j}`, kind: i % 3 === 0 ? 'preflop' : i % 3 === 1 ? 'postflop' : 'pushfold', format: i % 3 === 2 ? 'tournament' : 'cash',
    street: STREETS[(i + j) % 4], position: ['BTN', 'BB', 'SB'][i % 3], concepts: [c], difficulty: d, label: c,
  }) as CatalogEntry));
}
const V = (mastery: number, confidence: number, seen: number, extra: Partial<ConceptView> = {}): ConceptView =>
  ({ mastery, confidence, seen, severity: 0.3, errorRate: 0.3, recentMajor: false, overdue: 0, ...extra });

/** Runs `n` picks, generating scenario keys/families that honour the avoid lists. */
function simulate(state: Omit<SelectState, 'history'>, catalog: CatalogEntry[], n: number, rng: Rng) {
  const history: PickRecord[] = [];
  for (let i = 0; i < n; i++) {
    const p = pick({ ...state, history }, catalog, cfg, rng)!;
    const keys = Array.from({ length: 200 }, (_, k) => `${p.entry.id}:k${k}`).filter((k) => !p.avoidKeys.includes(k));
    const fams = Array.from({ length: 12 }, (_, k) => `${p.entry.id}:f${k}`).filter((f) => !p.avoidFamilies.includes(f));
    history.push({ concept: p.concept, classId: p.entry.id, bucket: p.bucket, key: keys[Math.floor(rng() * keys.length)], familyKey: fams[Math.floor(rng() * fams.length)],
      kind: p.entry.kind, street: p.entry.street, position: p.entry.position });
  }
  return history;
}

describe('buckets and priority', () => {
  it('assigns natural buckets', () => {
    expect(bucketOf(V(50, 0, 0))).toBe('new');
    expect(bucketOf(V(30, 0.6, 20))).toBe('weak');
    expect(bucketOf(V(70, 0.6, 20, { recentMajor: true }))).toBe('weak');
    expect(bucketOf(V(30, 0.2, 3))).toBe('new');
    expect(bucketOf(V(60, 0.6, 20))).toBe('partial');
    expect(bucketOf(V(90, 0.8, 50))).toBe('mastered');
  });
  it('computes the priority formula', () => {
    const { priority, terms } = priorityOf('post.pot_odds', V(40, 0.5, 4, { severity: 0.5, errorRate: 0.4, overdue: 1 }));
    expect(terms).toEqual({ severity: 0.5, errorRate: 0.4, mastery: 0.6, overdue: 1, importance: 0.9, novelty: 0.2 });
    expect(priority).toBeCloseTo(0.3 * 0.5 + 0.2 * 0.4 + 0.15 * 0.6 + 0.15 + 0.1 * 0.9 + 0.1 * 0.2);
  });
  it('caps concept share and runs', () => {
    const h = (cs: string[]): PickRecord[] => cs.map((concept) => ({ concept }));
    expect(cappedConcepts(h(['a', 'b', 'a', 'c', 'a', 'd', 'a', 'e', 'a']))).toEqual(new Set(['a']));
    expect(cappedConcepts(h(['b', 'c', 'c']))).toEqual(new Set(['c']));
    expect(cappedConcepts(h(['b', 'c']))).toEqual(new Set());
  });
});

describe('adaptive selection (10,000 seeded picks)', () => {
  const concepts = ['w1', 'w2', 'w3', 'w4', 'p1', 'p2', 'p3', 'n1', 'n2', 'n3', 'm1', 'm2', 'm3'];
  const views = new Map<string, ConceptView>(concepts.map((c) => [c, c[0] === 'w' ? V(30, 0.6, 20, { severity: 0.6 }) : c[0] === 'p' ? V(60, 0.6, 20)
    : c[0] === 'n' ? V(50, 0, 0) : V(90, 0.8, 60, { severity: 0, errorRate: 0.05 })]));
  const catalog = catalogFor(concepts);
  const history = simulate({ mode: 'adaptive', concepts: views, challengeLevel: 0.7 }, catalog, 10_000, mulberry32(42));

  it('bucket mix within ±2 points of the configured shares', () => {
    for (const b of BUCKETS) {
      const share = history.filter((x) => x.bucket === b).length / history.length;
      expect(Math.abs(share - cfg.buckets[b]), `${b}: ${share}`).toBeLessThanOrEqual(0.02);
    }
  });
  it('no concept above 25% of any 20-pick window, never 3 in a row', () => {
    for (let i = 20; i <= history.length; i++) {
      const counts = new Map<string, number>();
      for (const x of history.slice(i - 20, i)) counts.set(x.concept, (counts.get(x.concept) ?? 0) + 1);
      expect(Math.max(...counts.values())).toBeLessThanOrEqual(5);
    }
    for (let i = 2; i < history.length; i++) expect(history[i].concept === history[i - 1].concept && history[i].concept === history[i - 2].concept).toBe(false);
  });
  it('no exact repeat within 50 decisions and no family repeat within 8', () => {
    const lastKey = new Map<string, number>(), lastFam = new Map<string, number>();
    history.forEach((x, i) => {
      if (lastKey.has(x.key!)) expect(i - lastKey.get(x.key!)!).toBeGreaterThanOrEqual(50);
      if (lastFam.has(x.familyKey!)) expect(i - lastFam.get(x.familyKey!)!).toBeGreaterThanOrEqual(8);
      lastKey.set(x.key!, i); lastFam.set(x.familyKey!, i);
    });
  });
  it('every concept appears within every 40 picks', () => {
    const last = new Map<string, number>(concepts.map((c) => [c, -1]));
    history.forEach((x, i) => {
      for (const c of concepts) expect(i - last.get(c)!, `${c} at ${i}`).toBeLessThanOrEqual(40);
      last.set(x.concept, i);
    });
  });
  it('weak concepts get the most practice', () => {
    const share = (p: string) => history.filter((x) => x.concept.startsWith(p)).length / history.length;
    expect(share('w')).toBeGreaterThan(share('p'));
    expect(share('w')).toBeGreaterThan(share('m'));
  });
});

describe('cold start', () => {
  it('a new player gets a broad, stratified mix of new concepts', () => {
    const concepts = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const history = simulate({ mode: 'adaptive', concepts: new Map() }, catalogFor(concepts), 120, mulberry32(3));
    const nw = history.filter((x) => x.bucket === 'new' || x.bucket === 'partial').length / history.length;
    expect(nw).toBeGreaterThan(0.85);
    expect(new Set(history.slice(0, 40).map((x) => x.concept)).size).toBeGreaterThanOrEqual(10);
    expect(new Set(history.slice(0, 20).map((x) => x.kind)).size).toBe(3);
  });
});

describe('mode presets', () => {
  const concepts = ['a', 'b', 'c', 'd', 'e', 'f'];
  const views = new Map<string, ConceptView>([['a', V(20, 0.7, 30, { severity: 0.9 })], ['b', V(35, 0.7, 30, { severity: 0.2 })], ['c', V(60, 0.6, 20)],
    ['d', V(90, 0.9, 80)], ['e', V(50, 0, 0)], ['f', V(70, 0.6, 30)]]);
  const catalog = catalogFor(concepts);
  const run = (state: Partial<SelectState>, n = 2000, seed = 1) => simulate({ mode: 'adaptive', concepts: views, ...state } as SelectState, catalog, n, mulberry32(seed));
  it('random: uniform over classes, no buckets', () => {
    const h = run({ mode: 'random' });
    expect(new Set(h.map((x) => x.bucket))).toEqual(new Set(['mode']));
    const counts = new Map<string, number>();
    for (const x of h) counts.set(x.classId!, (counts.get(x.classId!) ?? 0) + 1);
    expect(counts.size).toBe(catalog.length);
    for (const n of counts.values()) expect(Math.abs(n / h.length - 1 / catalog.length)).toBeLessThan(0.03);
  });
  it('random honours the drill-type and format filters (today\'s behaviour)', () => {
    expect(new Set(run({ mode: 'random', kind: 'pushfold' }, 200).map((x) => x.kind))).toEqual(new Set(['pushfold']));
    expect(new Set(run({ mode: 'adaptive', format: 'tournament' }, 200).map((x) => x.kind))).toEqual(new Set(['pushfold']));
    expect(pick({ mode: 'random', concepts: views, history: [], format: 'cash', kind: 'pushfold' }, catalog, cfg, mulberry32(1))).toBeNull();
  });
  it('weakness: weak and partial buckets, lowest mastery first', () => {
    const h = run({ mode: 'weakness' });
    const other = h.filter((x) => x.bucket !== 'weak' && x.bucket !== 'partial').length; // starvation picks only
    expect(other / h.length).toBeLessThan(0.1);
    const share = (c: string) => h.filter((x) => x.concept === c).length / h.length;
    expect(share('a') + share('b')).toBeGreaterThan(0.45); // capped at 25% each
    expect(share('c')).toBeGreaterThan(share('f')); // lower mastery among partials
    expect(share('b')).toBeGreaterThan(share('d'));
  });
  it('concept: stays inside the chosen concept and varies the class', () => {
    const h = run({ mode: 'concept', focusConcept: 'c' }, 50);
    expect(new Set(h.map((x) => x.concept))).toEqual(new Set(['c']));
    for (let i = 1; i < h.length; i++) expect(h[i].classId).not.toBe(h[i - 1].classId);
    expect(pick({ mode: 'concept', concepts: views, history: [] }, catalog, cfg, mulberry32(1))).toBeNull();
  });
  it('review: serves the target family and allows exact repeats', () => {
    const p = pick({ mode: 'review', concepts: views, history: [{ concept: 'a', key: 'k', familyKey: 'f' }], reviewTargets: [{ concept: 'b', familyKey: 'postflop:river:x' }] }, catalog, cfg, mulberry32(1))!;
    expect(p).toMatchObject({ concept: 'b', targetFamily: 'postflop:river:x', avoidKeys: [], avoidFamilies: [], bucket: 'mode' });
    // nothing to review → adaptive
    expect(pick({ mode: 'review', concepts: views, history: [], reviewTargets: [] }, catalog, cfg, mulberry32(1))!.bucket).not.toBe('mode');
  });
  it('challenge: only classes at or above the level', () => {
    const h = run({ mode: 'challenge', challengeLevel: 0.7 }, 200);
    expect(h.every((x) => x.classId!.endsWith('-1'))).toBe(true);
    expect(run({ mode: 'challenge', challengeLevel: 0.95 }, 20).every((x) => x.classId!.endsWith('-1'))).toBe(true);
  });
  it('assessment: stratified across scenario kinds', () => {
    const h = run({ mode: 'assessment' }, 30);
    for (const k of ['preflop', 'postflop', 'pushfold']) expect(h.filter((x) => x.kind === k)).toHaveLength(10);
  });
  it('explains adaptive picks with weights and the top candidates', () => {
    const p = pick({ mode: 'adaptive', concepts: views, history: [] }, catalog, cfg, mulberry32(9))!;
    expect(p.reason).toMatch(/priority/);
    expect(p.debug.candidates.length).toBeGreaterThan(0);
    expect(p.debug.candidates.length).toBeLessThanOrEqual(10);
    expect(Object.keys(p.debug.weights).length).toBeGreaterThan(0);
  });
  it('is a pure function of its inputs', () => {
    const s: SelectState = { mode: 'adaptive', concepts: views, history: [] };
    expect(pick(s, catalog, cfg, mulberry32(5))).toEqual(pick(s, catalog, cfg, mulberry32(5)));
  });
});

describe('helpers', () => {
  const grades = (gs: Grade[], mode = 'challenge') => gs.map((grade) => ({ grade, mode }) as unknown as DecisionRecord);
  it('challenge level steps up every 3 good answers and resets on a miss', () => {
    expect(challengeLevel([])).toBe(0.5);
    expect(challengeLevel(grades(['optimal', 'acceptable', 'optimal']))).toBeCloseTo(0.6);
    expect(challengeLevel(grades(['optimal', 'optimal', 'optimal', 'major', 'optimal']))).toBe(0.5);
    expect(challengeLevel([...grades(Array(6).fill('optimal')), ...grades(['major'], 'adaptive')])).toBeCloseTo(0.7);
  });
  it('adapts bucket weights slowly', () => {
    const w = cfg.buckets;
    const up = adaptWeights(w, { meanMastery: 80, errorRate: 0.1 });
    expect(up.weak).toBeLessThan(w.weak);
    expect(up.challenge).toBeGreaterThan(w.challenge);
    expect(up.weak).toBeGreaterThan(w.weak - 0.1); // EMA: only part of the way
    const hard = adaptWeights(w, { meanMastery: 40, errorRate: 0.6 });
    expect(hard.partial).toBeGreaterThan(w.partial);
    expect(hard.challenge).toBeLessThan(w.challenge);
    expect(Object.values(hard).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3);
    expect(adaptWeights(w, { meanMastery: 50, errorRate: 0.2 })).toEqual(w);
  });
  it('builds concept views, history and review targets from a profile', () => {
    const p = createProfile(0), rng = mulberry32(1);
    const mk = (i: number, chosen: number): DecisionRecord => buildDecision({
      kind: 'postflop', sessionId: 's', key: `k${i}`, family: ['river', 'BB', 'Bet', 'K-r'],
      spot: { heroPos: 'BB', heroCards: parseCards('AhKd'), handClass: 'AKo', board: parseCards('Ks7d2c5h9s'), potBb: 10, facingBb: 5, line: ['BTN Bet 5'] },
      actions: [{ label: 'Fold', kind: 'fold', freq: 0.95, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.05, ev: -2 }],
      chosen, normPot: 10, decisionMs: 1, priorEncounters: i, solver: { engine: 't', version: '1', configHash: '' }, t: i * 1000, rng,
    });
    for (let i = 0; i < 6; i++) { const d = mk(i, i % 2); p.decisions.push(d); onDecision(p, d, d.t, rng); }
    p.decisions[5].selection = { concept: 'post.overcall', classId: 'x', bucket: 'weak', reason: '' };
    const views = conceptViews(p, 10_000);
    const v = views.get('post.overcall')!;
    expect(v.seen).toBe(6);
    expect(v.recentMajor).toBe(true);
    expect(v.errorRate).toBeCloseTo((3 + 1) / (6 + 2));
    const h = historyOf(p.decisions);
    expect(h).toHaveLength(6);
    expect(h[5]).toMatchObject({ concept: 'post.overcall', classId: 'x', bucket: 'weak', kind: 'postflop', street: 'river', position: 'BB' });
    expect(reviewTargets(p, 10_000)[0]).toMatchObject({ concept: 'post.overcall' });
  });
});
