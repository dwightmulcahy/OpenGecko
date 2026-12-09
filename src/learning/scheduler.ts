// Concept-level spaced repetition (issue #20). Items are (concept, decision family); the selector
// (#21) picks *some* scenario that tests a due item. Pure: clock and RNG are injected.
import { cfg as conf, type ScheduleConfig } from './config';
import { randInt, type Rng } from './rng';
import { isMissGrade } from './grading';
import { confidentMiss } from './metacognition';
import type { DecisionRecord, Grade, LearningProfile, ReviewItem, ScenarioKind } from './types';

const DAY = 86_400_000;
export const QUALITY: Record<Grade, number> = { optimal: 5, acceptable: 4, minor: 3, moderate: 2, major: 1, critical: 0 };
export const itemKey = (concept: string, familyKey: string) => `${concept}|${familyKey}`;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export interface Clock { now: number; hand: number }

export function newItem(concept: string, familyKey: string, kind: ScenarioKind, clock: Clock, rng: Rng, cfg: ScheduleConfig = conf().schedule): ReviewItem {
  const it: ReviewItem = {
    key: itemKey(concept, familyKey), concept, familyKey, kind, step: 0, ease: cfg.easeStart, dueHand: null, dueAt: null, interval: 0,
    createdAt: clock.now, reps: 0, lapses: 0, lastQuality: null, lastReviewAt: null, pending: [], history: [], stability: null, difficulty: null,
  };
  return setDue(it, clock, rng, cfg);
}

/** Sets the due time for the item's current step. */
export function setDue(it: ReviewItem, clock: Clock, rng: Rng, cfg: ScheduleConfig = conf().schedule): ReviewItem {
  const hs = cfg.handSteps;
  if (it.step < hs.length) {
    const [lo, hi] = hs[it.step];
    it.interval = Math.max(1, Math.round(randInt(rng, lo, hi) / cfg.frequencyMultiplier));
    it.dueHand = clock.hand + it.interval;
    it.dueAt = null;
  } else {
    const base = cfg.daySteps[Math.min(it.step - hs.length, cfg.daySteps.length - 1)];
    it.interval = (base * (it.ease / cfg.easeStart) * DAY) / cfg.frequencyMultiplier;
    it.dueAt = clock.now + it.interval;
    it.dueHand = null;
  }
  return it;
}

export const maxStep = (cfg: ScheduleConfig = conf().schedule) => cfg.handSteps.length + cfg.daySteps.length - 1;

export function isDue(it: ReviewItem, clock: Clock) {
  return it.dueHand !== null ? clock.hand >= it.dueHand : it.dueAt !== null && clock.now >= it.dueAt;
}

/** How far past due, in intervals (1 = due now, 2 = one full interval overdue). Used by selection. */
export function overdueRatio(it: ReviewItem, clock: Clock): number {
  const interval = Math.max(1, it.interval);
  return it.dueHand !== null ? 1 + (clock.hand - it.dueHand) / interval : 1 + (clock.now - (it.dueAt ?? clock.now)) / interval;
}

/**
 * Applies one review result (quality 0–5) — the SM-2-style update described in docs/learning/scheduling.md.
 * ≥ 4 moves up a step (5 also raises ease), 3 holds (ease − 0.05), ≤ 2 goes back (ease − 0.2):
 * to step 0 for major/critical (q ≤ 1), two steps for moderate (q = 2).
 */
export function applyReview(it: ReviewItem, q: number, clock: Clock, rng: Rng, cfg: ScheduleConfig = conf().schedule): ReviewItem {
  const before = it.step;
  if (q >= 4) {
    it.step = Math.min(maxStep(cfg), it.step + 1);
    it.ease = clamp(it.ease + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02)), cfg.easeMin, cfg.easeMax);
  } else if (q === 3) {
    it.ease = clamp(it.ease - 0.05, cfg.easeMin, cfg.easeMax);
  } else {
    it.step = q <= 1 ? 0 : Math.max(0, it.step - 2);
    it.ease = clamp(it.ease - 0.2, cfg.easeMin, cfg.easeMax);
    it.lapses++;
  }
  it.reps++;
  it.lastQuality = q;
  it.lastReviewAt = clock.now;
  it.history.push({ t: clock.now, hand: clock.hand, q, step: before, ease: +it.ease.toFixed(3) });
  if (it.history.length > cfg.historySize) it.history.splice(0, it.history.length - cfg.historySize);
  return setDue(it, clock, rng, cfg);
}

/** A spot is "mixed" when at least two actions are played ≥ `mixedFreq` of the time. */
export const isMixedSpot = (d: Pick<DecisionRecord, 'actions'>, cfg: ScheduleConfig = conf().schedule) =>
  d.actions.filter((a) => (a.freq ?? 0) >= cfg.mixedFreq).length >= 2;

export interface ScheduleEvent { type: 'created' | 'reviewed' | 'buffered'; key: string; q?: number; step?: number }

/**
 * Updates the schedule for one answered training decision and advances the hand clock.
 * - A due item matching the decision (same family, concept among its tags) is reviewed.
 * - Reviews on mixed-strategy spots are buffered and applied as one update after `mixedWindow`.
 * - A miss (minor or worse) on a concept/family with no item creates one at step 0.
 */
export function onDecision(p: LearningProfile, d: DecisionRecord, now: number, rng: Rng, cfg: ScheduleConfig = conf().schedule): ScheduleEvent[] {
  const sched = (p.schedule ??= []);
  p.handClock = (p.handClock ?? 0) + 1;
  const clock: Clock = { now, hand: p.handClock };
  const events: ScheduleEvent[] = [];
  if (d.source !== 'training' || d.worked || !d.grade || d.grade === 'unscorable' || !d.concepts.length) return events;
  // a wrong answer given with certainty always restarts the item (shortest first review)
  const q = confidentMiss(d) ? Math.min(QUALITY[d.grade], 1) : QUALITY[d.grade];
  const tagged = new Set(d.concepts.map((t) => t.id));
  for (const it of sched) {
    if (it.familyKey !== d.scenario.familyKey || !tagged.has(it.concept) || !isDue(it, clock)) continue;
    if (isMixedSpot(d, cfg) && q >= 2) {
      it.pending.push(q);
      events.push({ type: 'buffered', key: it.key, q });
      if (it.pending.length < cfg.mixedWindow) continue;
      const mean = Math.round(it.pending.reduce((a, b) => a + b, 0) / it.pending.length);
      it.pending = [];
      applyReview(it, mean, clock, rng, cfg);
      events.push({ type: 'reviewed', key: it.key, q: mean, step: it.step });
    } else {
      it.pending = [];
      applyReview(it, q, clock, rng, cfg);
      events.push({ type: 'reviewed', key: it.key, q, step: it.step });
    }
  }
  if (isMissGrade(d.grade)) {
    const primary = d.concepts.find((t) => t.primary) ?? d.concepts[0];
    const key = itemKey(primary.id, d.scenario.familyKey);
    if (!sched.some((it) => it.key === key)) {
      sched.push(newItem(primary.id, d.scenario.familyKey, d.scenario.kind, clock, rng, cfg));
      events.push({ type: 'created', key, step: 0 });
    }
  }
  return events;
}

/** Due items, most overdue first. */
export function dueItems(p: LearningProfile, now: number, filter: (it: ReviewItem) => boolean = () => true, cfg: ScheduleConfig = conf().schedule): ReviewItem[] {
  const clock: Clock = { now, hand: p.handClock ?? 0 };
  return (p.schedule ?? []).filter((it) => filter(it) && isDue(it, clock))
    .map((it) => [it, overdueRatio(it, clock)] as const).sort((a, b) => b[1] - a[1]).map(([it]) => it);
}

export interface ScheduleExplanation { key: string; step: number; stepLabel: string; ease: number; lastQuality: number | null; due: string; history: ReviewItem['history'] }

export function explainSchedule(it: ReviewItem, clock: Clock, cfg: ScheduleConfig = conf().schedule): ScheduleExplanation {
  const hs = cfg.handSteps.length;
  const stepLabel = it.step < hs ? `hand step ${it.step + 1} of ${hs}` : `${cfg.daySteps[Math.min(it.step - hs, cfg.daySteps.length - 1)]}-day step`;
  const due = it.dueHand !== null
    ? (clock.hand >= it.dueHand ? 'due now' : `in ${it.dueHand - clock.hand} hands`)
    : clock.now >= (it.dueAt ?? 0) ? 'due now' : `in ${Math.ceil(((it.dueAt ?? 0) - clock.now) / DAY)} days`;
  return { key: it.key, step: it.step, stepLabel, ease: +it.ease.toFixed(2), lastQuality: it.lastQuality, due, history: it.history.slice() };
}

/**
 * Converts the old exact-hand preflop review queue (src/ui/coach.ts ReviewQueue) into concept items, due now.
 * `conceptFor` maps a spot id to its main concept; `familyFor` builds the family key.
 */
export function migrateReviewQueue(p: LearningProfile, old: unknown, familyFor: (x: { spotId: string; combo: number }) => { concept: string; familyKey: string } | null, now: number): number {
  if (!Array.isArray(old)) return 0;
  const sched = (p.schedule ??= []);
  let n = 0;
  for (const x of old) {
    const item = x && typeof x === 'object' && 'item' in x ? (x as { item: unknown }).item : x;
    if (!item || typeof (item as { spotId?: unknown }).spotId !== 'string' || typeof (item as { combo?: unknown }).combo !== 'number') continue;
    const f = familyFor(item as { spotId: string; combo: number });
    if (!f || sched.some((it) => it.key === itemKey(f.concept, f.familyKey))) continue;
    const it = newItem(f.concept, f.familyKey, 'preflop', { now, hand: p.handClock ?? 0 }, () => 0);
    it.dueHand = p.handClock ?? 0;
    sched.push(it);
    n++;
  }
  return n;
}
