// Range painting and frequency estimation drills (issue #27). Pure truth extraction and scoring.
import { CLASS_COMBOS, NUM_COMBOS, classOfCombo } from '../engine/cards';
import type { Grade } from './types';
import { cfg as conf } from './config';

/** Combos per class index (6 pairs, 4 suited, 12 offsuit). */
export const CLASS_SIZE = CLASS_COMBOS.map((c) => c.length);

// ------------------------------------------------------------------ frequency estimation

/**
 * Range-weighted frequency of the actions in `pick` at a node: Σ reach·Σ_{a∈pick} strat[a] / Σ reach.
 * `strategy[a][j]` and `reach[j]` are per hand j (chart spots: per combo with reach 1).
 */
export function frequencyTruth(strategy: ArrayLike<number>[], reach: ArrayLike<number>, pick: number[]): number {
  let w = 0, s = 0;
  for (let j = 0; j < reach.length; j++) {
    const r = reach[j];
    if (!(r > 0)) continue;
    w += r;
    for (const a of pick) s += r * strategy[a][j];
  }
  return w > 0 ? s / w : 0;
}

/** Absolute error in points → grade: ±5 optimal, ±10 acceptable, ±20 minor, else moderate. */
export function gradeFrequency(estimate: number, truth: number, pts = conf().drills.freqGradePts): { grade: Grade; errorPts: number } {
  const errorPts = Math.abs(estimate - truth) * 100;
  return { errorPts, grade: errorPts <= pts[0] ? 'optimal' : errorPts <= pts[1] ? 'acceptable' : errorPts <= pts[2] ? 'minor' : 'moderate' };
}

/** Frequency by hand group (e.g. value / draws / air from the solver's hand categories), reach-weighted. */
export function groupBreakdown(strategy: ArrayLike<number>[], reach: ArrayLike<number>, pick: number[], groupOf: (j: number) => string) {
  const acc = new Map<string, { w: number; s: number }>();
  let total = 0;
  for (let j = 0; j < reach.length; j++) {
    const r = reach[j];
    if (!(r > 0)) continue;
    total += r;
    const g = groupOf(j), a = acc.get(g) ?? { w: 0, s: 0 };
    a.w += r; for (const k of pick) a.s += r * strategy[k][j];
    acc.set(g, a);
  }
  return [...acc.entries()].map(([group, a]) => ({ group, share: a.w / total, freq: a.s / a.w })).sort((x, y) => y.share - x.share);
}

// ------------------------------------------------------------------ range painting

/**
 * Truth per class (169): the reach-weighted average frequency of the `pick` actions over the
 * hands of each class. For chart spots pass per-combo arrays (length 1326) with reach 1.
 * `hands` maps hand index → combo id (identity for charts). Classes with no reach get NaN.
 */
export function classTruth(strategy: ArrayLike<number>[], reach: ArrayLike<number>, pick: number[], hands?: ArrayLike<number>): number[] {
  const w = new Float64Array(169), s = new Float64Array(169);
  for (let j = 0; j < reach.length; j++) {
    const r = reach[j];
    if (!(r > 0)) continue;
    const [row, col] = classOfCombo(hands ? hands[j] : j);
    const i = row * 13 + col;
    w[i] += r;
    for (const a of pick) s[i] += r * strategy[a][j];
  }
  return Array.from(w, (x, i) => (x > 0 ? s[i] / x : NaN));
}

/** Chart truth: per-combo action arrays (length 1326). */
export const chartClassTruth = (actions: ArrayLike<number>[], pick: number[]) => classTruth(actions, new Float32Array(NUM_COMBOS).fill(1), pick);

export type Diff = 'correct' | 'include' | 'exclude' | 'mixed' | 'none';
export interface PaintScore {
  /** Combo-weighted overlap in [0, 1] over the union of painted and true classes. */
  score: number;
  /** Combos painted that should be excluded / left out that belong. */
  extra: number;
  missing: number;
  diff: Diff[];
  grade: Grade;
  /** Largest misses by combo count. */
  worst: { cls: number; kind: 'include' | 'exclude'; combos: number }[];
}

/**
 * Scores a painted grid (0/1 per class) against class truth frequencies.
 * Mixed classes (truth 30–70%) count as correct either way. Otherwise the error is |painted − truth|
 * weighted by combos; the denominator is the combos of every class painted or played (> 0), so
 * scores don't inflate with the size of the empty part of the grid. Symmetric in painted ↔ truth
 * for pure (0/1) truths.
 */
export function scorePaint(painted: ArrayLike<number>, truth: ArrayLike<number>, mixedLo = conf().drills.paintMixed[0], mixedHi = conf().drills.paintMixed[1], grades = conf().drills.paintGrades): PaintScore {
  let err = 0, denom = 0, extra = 0, missing = 0;
  const diff: Diff[] = [], worst: PaintScore['worst'] = [];
  for (let i = 0; i < 169; i++) {
    const t = Number.isFinite(truth[i]) ? truth[i] : 0, p = painted[i] > 0.5 ? 1 : 0, n = CLASS_SIZE[i];
    if (!p && t <= 0) { diff.push('none'); continue; }
    denom += n;
    if (t >= mixedLo && t <= mixedHi) { diff.push('mixed'); continue; }
    const e = Math.abs(p - t);
    err += e * n;
    if (p && t < mixedLo) { extra += n * e; diff.push(e > 0.5 ? 'exclude' : 'correct'); if (e > 0.5) worst.push({ cls: i, kind: 'exclude', combos: n }); }
    else if (!p && t > mixedHi) { missing += n * e; diff.push(e > 0.5 ? 'include' : 'correct'); if (e > 0.5) worst.push({ cls: i, kind: 'include', combos: n }); }
    else diff.push('correct');
  }
  const score = denom ? 1 - err / denom : 1;
  const grade: Grade = score >= grades[0] ? 'optimal' : score >= grades[1] ? 'acceptable' : score >= grades[2] ? 'minor' : score >= grades[3] ? 'moderate' : 'major';
  return { score, extra: Math.round(extra), missing: Math.round(missing), diff, grade, worst: worst.sort((a, b) => b.combos - a.combos).slice(0, 5) };
}
