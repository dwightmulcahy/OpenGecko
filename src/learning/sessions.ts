// Worked examples, faded hints and structured sessions (issue #28). Pure.
import { CONCEPT_BY_ID } from './concepts';
import { isMissGrade } from './grading';
import type { Mastery } from './mastery';
import { detectPatterns, familyText } from './patterns';
import type { ConceptView } from './select';
import { cfg as conf, type BucketWeights } from './config';
import type { DecisionRecord, LearningProfile } from './types';

// ------------------------------------------------------------------ stages

export type Stage = 'worked' | 'help' | 'independent';
/**
 * Worked example on first exposure (confidence < 0.2 and no worked example shown yet for the concept),
 * then help (hints) while mastery < 40, then independent practice.
 */
export function stageOf(v: Pick<ConceptView, 'confidence' | 'mastery'> | undefined, workedShown: boolean): Stage {
  const s = conf().session, confidence = v?.confidence ?? 0, mastery = v?.mastery ?? 50;
  if (!workedShown && confidence < s.workedBelowConfidence) return 'worked';
  return mastery < s.helpBelowMastery ? 'help' : 'independent';
}

// ------------------------------------------------------------------ hints

export interface HintInput {
  kind: 'preflop' | 'postflop' | 'pushfold';
  facingBb?: number; potBb?: number;
  comboVsClass?: number[] | null; handClass?: string;
  /** Preflop: share of all hands the chart plays in this spot (e.g. opens 43%). */
  rangeShare?: number; heroPos?: string; verb?: string;
  /** Push/fold two-way call: ICM risk premium. */
  riskPremium?: number | null; effStackBb?: number;
}
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** One solver-backed clue that helps without giving the answer away; null when nothing is computable. */
export function hintFor(i: HintInput): string | null {
  if (i.kind === 'postflop') {
    const g = i.comboVsClass ? Math.max(0, ...i.comboVsClass.map(Math.abs)) : 0;
    if (g >= 0.25 && i.handClass) return `Your exact cards matter here: the solver plays this ${i.handClass} ${pct(g)} differently from other ${i.handClass} combos.`;
    if (i.facingBb && i.facingBb > 0 && i.potBb) return `Price check: calling ${i.facingBb} bb to win ${+(i.potBb + i.facingBb).toFixed(2)} bb needs ${pct(i.facingBb / (i.potBb + i.facingBb))} equity.`;
    return null;
  }
  if (i.kind === 'preflop') return i.rangeShare !== undefined && i.heroPos ? `Range size: the ${i.heroPos} ${i.verb ?? 'plays'} about ${pct(i.rangeShare)} of all hands here.` : null;
  if (i.riskPremium != null && i.riskPremium > 0) return `ICM risk premium: you need about ${pct(i.riskPremium)} more equity than chip EV would to call here.`;
  return i.effStackBb ? `Effective stack: ${i.effStackBb} bb.` : null;
}

// ------------------------------------------------------------------ sessions

export type Phase = 'warmup' | 'main' | 'close-review' | 'close-new';
/** Session layout: 2 warm-up, the main block, then 2 due reviews and one new concept (worked example). */
export function phaseOf(index: number, size: number, s = conf().session): Phase {
  if (size < s.warmup + s.closeReviews + 2) return 'main';
  if (index < s.warmup) return 'warmup';
  if (index >= size - 1) return 'close-new';
  if (index >= size - 1 - s.closeReviews) return 'close-review';
  return 'main';
}
/** Warm-up draws only from mastered and partially mastered concepts. */
export const WARMUP_WEIGHTS: BucketWeights = { weak: 0, partial: 0.5, new: 0, mastered: 0.5, challenge: 0 };

/** A concept from `available` the player has never practised, for the closing worked example. */
export function unseenConcept(available: string[], views: Map<string, ConceptView>, workedShown: Record<string, boolean>): string | null {
  return available.find((c) => !(views.get(c)?.seen) && !workedShown[c]) ?? null;
}

export interface SessionSummary {
  decisions: number; accuracy: number; loss: number | null;
  moved: { concept: string; name: string; before: number; after: number; confidence: number }[];
  mistakes: { familyKey: string; text: string; grade: string }[];
  nextReview: string;
  focus: string | null;
}

/** End-of-session summary; every number comes from the session's decision records and mastery. */
export function sessionSummary(session: DecisionRecord[], before: Map<string, Mastery>, after: Map<string, Mastery>, p: LearningProfile, now: number): SessionSummary {
  const ds = session.filter((d) => d.grade && d.grade !== 'unscorable' && !d.worked);
  const good = ds.filter((d) => d.grade === 'optimal' || d.grade === 'acceptable').length;
  const losses = ds.filter((d) => d.evLossNorm !== null && !d.evApprox).map((d) => d.evLossNorm!);
  const touched = new Set(session.flatMap((d) => d.concepts.map((t) => t.id)));
  const moved = [...touched].map((c) => ({ concept: c, name: CONCEPT_BY_ID.get(c)?.name ?? c, before: before.get(c)?.score ?? 50, after: after.get(c)?.score ?? 50, confidence: after.get(c)?.confidence ?? 0 }))
    .filter((m) => Math.abs(m.after - m.before) >= 1).sort((a, b) => Math.abs(b.after - b.before) - Math.abs(a.after - a.before)).slice(0, 6);
  const mistakes = ds.filter((d) => isMissGrade(d.grade!)).sort((a, b) => (b.evLossNorm ?? 0) - (a.evLossNorm ?? 0)).slice(0, 3)
    .map((d) => ({ familyKey: d.scenario.familyKey, text: `${familyText(d.scenario.familyKey)}${d.spot.handClass ? ` with ${d.spot.handClass}` : ''}`, grade: d.grade! }));
  const DAY = 86_400_000;
  const dues = (p.schedule ?? []).map((it) => (it.dueHand !== null ? { hands: Math.max(0, it.dueHand - (p.handClock ?? 0)) } : { at: it.dueAt ?? now }));
  const handDue = dues.filter((x) => 'hands' in x).map((x) => (x as { hands: number }).hands);
  const dayDue = dues.filter((x) => 'at' in x).map((x) => (x as { at: number }).at);
  const nextReview = handDue.length ? `${handDue.length} review${handDue.length === 1 ? '' : 's'} within the next ${Math.max(...handDue, 1)} hands`
    : dayDue.length ? `next review in ${Math.max(0, Math.ceil((Math.min(...dayDue) - now) / DAY))} day(s)` : 'no reviews scheduled';
  const focus = detectPatterns(p.decisions)[0]?.message ?? null;
  return { decisions: ds.length, accuracy: ds.length ? good / ds.length : 0, loss: losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : null, moved, mistakes, nextReview, focus };
}
