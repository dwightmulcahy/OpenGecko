import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../../../src/learning/config';
import { createProfile, loadProfile, serializeProfile } from '../../../src/learning/profile';
import { mulberry32 } from '../../../src/learning/rng';
import {
  QUALITY, applyReview, dueItems, explainSchedule, isDue, isMixedSpot, maxStep, migrateReviewQueue, newItem, onDecision, overdueRatio, setDue,
} from '../../../src/learning/scheduler';
import type { DecisionRecord, Grade, LearningProfile } from '../../../src/learning/types';
import { LearningLog } from '../../../src/learning/log';

const DAY = 86_400_000, T0 = Date.UTC(2026, 0, 1);
const cfg = DEFAULTS.schedule;
const C = 'post.overcall', F = 'postflop:river:BB:Bet:K-r';
let n = 0;
function dec(grade: Grade, opts: { family?: string; concept?: string; freqs?: number[]; source?: 'training' | 'assessment' } = {}): DecisionRecord {
  const freqs = opts.freqs ?? [0.9, 0.1];
  return { id: `d${n++}`, source: opts.source ?? 'training', grade, actions: freqs.map((f, i) => ({ label: `a${i}`, kind: i ? 'call' : 'fold', freq: f, ev: 0 })),
    concepts: [{ id: opts.concept ?? C, weight: 0.9, evidence: '', primary: true }], scenario: { kind: 'postflop', key: 'k', familyKey: opts.family ?? F } } as unknown as DecisionRecord;
}
/** Feeds unrelated decisions until the hand clock reaches `hand`. */
function advanceHands(p: LearningProfile, hand: number, now: number) {
  while ((p.handClock ?? 0) < hand) onDecision(p, dec('optimal', { family: 'other' }), now, mulberry32(0));
}

describe('item updates', () => {
  const clock = { now: T0, hand: 0 };
  it('moves up on quality ≥ 4, holds on 3, goes back on ≤ 2', () => {
    const rng = mulberry32(1);
    const it = newItem(C, F, 'postflop', clock, rng);
    expect(it.step).toBe(0);
    expect(it.dueHand).toBeGreaterThanOrEqual(3);
    expect(it.dueHand).toBeLessThanOrEqual(7);
    applyReview(it, 5, clock, rng);
    expect(it.step).toBe(1);
    expect(it.interval).toBeGreaterThanOrEqual(10);
    expect(it.interval).toBeLessThanOrEqual(20);
    applyReview(it, 4, clock, rng);
    expect(it.step).toBe(2);
    applyReview(it, 3, clock, rng);
    expect(it.step).toBe(2);
    applyReview(it, 5, clock, rng); applyReview(it, 5, clock, rng);
    expect(it.step).toBe(4);
    applyReview(it, 2, clock, rng); // moderate: two steps back
    expect(it.step).toBe(2);
    applyReview(it, 1, clock, rng); // major: back to the start
    expect(it.step).toBe(0);
    expect(it.lapses).toBe(2);
    expect(it.reps).toBe(7);
  });
  it('keeps ease within [1.3, 2.8] and scales day intervals by ease', () => {
    const rng = mulberry32(2);
    const it = newItem(C, F, 'postflop', clock, rng);
    for (let i = 0; i < 20; i++) applyReview(it, 5, clock, rng);
    expect(it.ease).toBe(2.8);
    expect(it.step).toBe(maxStep());
    expect(it.interval).toBeCloseTo(90 * (2.8 / 2.3) * DAY, -3);
    for (let i = 0; i < 20; i++) applyReview(it, 0, clock, rng);
    expect(it.ease).toBe(1.3);
    expect(it.history.length).toBe(cfg.historySize);
  });
  it('hands off from hand steps to day steps', () => {
    const rng = mulberry32(3);
    const it = newItem(C, F, 'postflop', clock, rng);
    for (let i = 0; i < 3; i++) applyReview(it, 4, clock, rng);
    expect(it.step).toBe(3);
    expect(it.dueHand).toBeNull();
    expect(it.dueAt).toBe(T0 + 1 * DAY); // ease unchanged by q = 4
    expect(isDue(it, { now: T0 + DAY - 1, hand: 999 })).toBe(false);
    expect(isDue(it, { now: T0 + DAY, hand: 0 })).toBe(true);
    expect(overdueRatio(it, { now: T0 + 3 * DAY, hand: 0 })).toBeCloseTo(3);
  });
  it('quality scale', () => expect(QUALITY).toEqual({ optimal: 5, acceptable: 4, minor: 3, moderate: 2, major: 1, critical: 0 }));
});

describe('profile schedule', () => {
  it('creates an item on a miss, reviews it when due, and counts hands', () => {
    const p = createProfile(T0), rng = mulberry32(4);
    expect(onDecision(p, dec('major'), T0, rng)).toEqual([{ type: 'created', key: `${C}|${F}`, step: 0 }]);
    const it = p.schedule![0];
    // not due yet: a correct answer in the same family is not a review
    expect(onDecision(p, dec('optimal'), T0, rng)).toEqual([]);
    advanceHands(p, it.dueHand!, T0);
    expect(dueItems(p, T0).map((x) => x.key)).toEqual([it.key]);
    const ev = onDecision(p, dec('optimal'), T0, rng);
    expect(ev[0]).toMatchObject({ type: 'reviewed', q: 5, step: 1 });
    expect(p.handClock).toBeGreaterThan(it.history[0].hand - 1);
  });
  it('ignores unscorable, untagged and assessment decisions (but still counts hands)', () => {
    const p = createProfile(T0), rng = mulberry32(5);
    expect(onDecision(p, { ...dec('major'), grade: 'unscorable' } as DecisionRecord, T0, rng)).toEqual([]);
    expect(onDecision(p, { ...dec('major'), concepts: [] } as DecisionRecord, T0, rng)).toEqual([]);
    expect(onDecision(p, dec('major', { source: 'assessment' }), T0, rng)).toEqual([]);
    expect(p.handClock).toBe(3);
    expect(p.schedule).toEqual([]);
  });
  it('judges mixed-strategy reviews over a window of decisions', () => {
    const p = createProfile(T0), rng = mulberry32(6);
    onDecision(p, dec('major'), T0, rng);
    const it = p.schedule![0];
    advanceHands(p, it.dueHand!, T0);
    const mixed = { freqs: [0.55, 0.45] };
    expect(isMixedSpot(dec('optimal', mixed))).toBe(true);
    expect(onDecision(p, dec('optimal', mixed), T0, rng)[0].type).toBe('buffered');
    expect(onDecision(p, dec('acceptable', mixed), T0, rng)[0].type).toBe('buffered');
    const ev = onDecision(p, dec('minor', mixed), T0, rng);
    expect(ev.map((e) => e.type)).toEqual(['buffered', 'reviewed']);
    expect(ev[1].q).toBe(4); // mean of 5, 4, 3
    expect(it.pending).toEqual([]);
    expect(it.step).toBe(1);
  });
  it('persists through serialisation and stays due across sessions', () => {
    const p = createProfile(T0), rng = mulberry32(7);
    onDecision(p, dec('critical'), T0, rng);
    const it = p.schedule![0];
    for (let i = 0; i < 3; i++) { advanceHands(p, it.dueHand ?? p.handClock!, T0); onDecision(p, dec('optimal'), T0, rng); }
    expect(it.step).toBe(3);
    const back = loadProfile(JSON.parse(serializeProfile(p)), undefined, T0, new LearningLog());
    expect(back.schedule).toEqual(p.schedule);
    expect(back.handClock).toBe(p.handClock);
    expect(it.dueAt).toBeCloseTo(T0 + DAY * (2.6 / 2.3), -2); // three q = 5 reviews raised ease to 2.6
    expect(dueItems(back, T0 + DAY / 2)).toEqual([]);
    expect(dueItems(back, it.dueAt!).map((x) => x.key)).toEqual([it.key]); // next session
    expect(explainSchedule(back.schedule![0], { now: T0, hand: back.handClock! })).toMatchObject({ step: 3, stepLabel: '1-day step', due: 'in 2 days' });
  });
  it('explains hand steps and due-now items', () => {
    const it = newItem(C, F, 'postflop', { now: T0, hand: 10 }, mulberry32(8));
    expect(explainSchedule(it, { now: T0, hand: 10 }).stepLabel).toBe('hand step 1 of 3');
    expect(explainSchedule(it, { now: T0, hand: 10 }).due).toMatch(/^in \d hands$/);
    expect(explainSchedule(it, { now: T0, hand: 100 }).due).toBe('due now');
    setDue(Object.assign(it, { step: 5 }), { now: T0, hand: 0 }, mulberry32(0));
    expect(explainSchedule(it, { now: T0 + 30 * DAY, hand: 0 }).due).toBe('due now');
  });
  it('sorts due items most overdue first', () => {
    const p = createProfile(T0), rng = mulberry32(9);
    onDecision(p, dec('major', { family: 'a' }), T0, rng);
    advanceHands(p, 5, T0);
    onDecision(p, dec('major', { family: 'b' }), T0, rng);
    advanceHands(p, 40, T0);
    expect(dueItems(p, T0).map((x) => x.familyKey)).toEqual(['a', 'b']);
    expect(dueItems(p, T0, (x) => x.familyKey === 'b')).toHaveLength(1);
  });
  it('migrates the old exact-hand review queue into concept items', () => {
    const p = createProfile(T0);
    const old = [{ item: { spotId: 'rfi-btn', combo: 5 }, due: 2 }, { spotId: 'rfi-btn', combo: 6 }, { spotId: 'x' }, null];
    const n = migrateReviewQueue(p, old, (x) => ({ concept: 'pf.open_range', familyKey: `preflop:${x.spotId}:AA` }), T0);
    expect(n).toBe(1); // both combos share a family
    expect(dueItems(p, T0)).toHaveLength(1);
    expect(migrateReviewQueue(p, 'junk', () => null, T0)).toBe(0);
    expect(migrateReviewQueue(createProfile(T0), [{ spotId: 'a', combo: 1 }], () => null, T0)).toBe(0);
  });
});

describe('simulated learners', () => {
  /** Reviews an item whenever it comes due; returns the step after each review. */
  function run(pCorrect: number, reviews: number, seed: number, miss: Grade = 'major') {
    const rng = mulberry32(seed), p = createProfile(T0);
    let now = T0;
    onDecision(p, dec('major'), now, rng);
    const it = p.schedule![0], steps: number[] = [];
    for (let r = 0; r < reviews; r++) {
      if (it.dueHand !== null) advanceHands(p, it.dueHand, now);
      else now = it.dueAt!;
      onDecision(p, dec(rng() < pCorrect ? 'optimal' : miss), now, rng);
      steps.push(it.step);
    }
    return { it, steps };
  }
  it('always correct: reaches the 30-day step in at most 8 reviews', () => {
    const { steps } = run(1, 10, 1);
    const thirty = cfg.handSteps.length + cfg.daySteps.indexOf(30);
    expect(steps.findIndex((s) => s >= thirty) + 1).toBeLessThanOrEqual(8);
  });
  it('50% accuracy: mostly stays in the hand steps', () => {
    let inHands = 0, total = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const { steps } = run(0.5, 50, seed);
      inHands += steps.filter((s) => s < cfg.handSteps.length).length;
      total += steps.length;
    }
    expect(inHands / total).toBeGreaterThan(0.75);
  });
  it('one miss after a long correct run goes back without wiping out ease', () => {
    const rng = mulberry32(3), it = newItem(C, F, 'postflop', { now: T0, hand: 0 }, rng);
    for (let i = 0; i < 9; i++) applyReview(it, 5, { now: T0, hand: 0 }, rng);
    const ease = it.ease;
    applyReview(it, QUALITY.major, { now: T0, hand: 0 }, rng);
    expect(it.step).toBe(0);
    expect(it.ease).toBeCloseTo(ease - 0.2);
    expect(it.ease).toBeGreaterThan(cfg.easeStart);
  });
});
