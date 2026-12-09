// Independent assessment pool and unseen-spot metrics (issue #23). Pure; RNG injected.
import { CONCEPT_BY_ID } from './concepts';
import { DEFAULTS, type AssessmentConfig } from './config';
import { quality } from './mastery';
import type { Rng } from './rng';
import type { CatalogEntry } from './select';
import type { DecisionRecord, Grade } from './types';

const DAY = 86_400_000;

/** FNV-1a → [0, 1). */
function unitHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** True when a family belongs to the held-out assessment partition (deterministic, salted by pool version). Assessment always uses DEFAULTS.assessment, never personal settings. */
export function isHeldOut(familyKey: string, cfg: AssessmentConfig = DEFAULTS.assessment): boolean {
  return unitHash(`${cfg.poolVersion}|${familyKey}`) < cfg.heldOutShare;
}
/** Training generators accept a family only outside the partition; assessment only inside it. */
export const allowedFor = (source: 'training' | 'assessment', familyKey: string, cfg: AssessmentConfig = DEFAULTS.assessment) =>
  isHeldOut(familyKey, cfg) === (source === 'assessment');

/** Target weight of a catalog entry in an assessment: mean taxonomy importance of its concepts (not the player's weaknesses). */
export const entryWeight = (e: CatalogEntry) => e.concepts.reduce((s, c) => s + (CONCEPT_BY_ID.get(c)?.importance ?? 0.5), 0) / Math.max(1, e.concepts.length);

/**
 * Plans an assessment: `size` catalog entries by stratified (systematic) sampling proportional to
 * entryWeight, after a random rotation and shuffle, so each entry appears ≈ its target share.
 */
export function planAssessment(catalog: CatalogEntry[], rng: Rng, cfg: AssessmentConfig = DEFAULTS.assessment): CatalogEntry[] {
  if (!catalog.length) return [];
  const order = catalog.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const w = order.map(entryWeight), total = w.reduce((a, b) => a + b, 0);
  const step = total / cfg.size;
  let next = rng() * step, acc = 0;
  const out: CatalogEntry[] = [];
  for (let i = 0; i < order.length && out.length < cfg.size; i++) {
    acc += w[i];
    while (next < acc && out.length < cfg.size) { out.push(order[i]); next += step; }
  }
  for (let i = out.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [out[i], out[j]] = [out[j], out[i]]; }
  return out;
}

/** Families the player has already met (training or assessment): assessments only use fresh ones. */
export const seenFamilies = (decisions: DecisionRecord[]) => new Set(decisions.map((d) => d.scenario.familyKey));

/** Whether to offer an assessment: a baseline after the first few hands, then every 7 days or 300 training decisions. */
export function assessmentDue(decisions: DecisionRecord[], now: number, cfg: AssessmentConfig = DEFAULTS.assessment): { due: boolean; reason: string } {
  const training = decisions.filter((d) => d.source === 'training' && !d.migrated);
  const last = [...decisions].reverse().find((d) => d.source === 'assessment');
  if (!last) return training.length >= cfg.baselineAfter
    ? { due: true, reason: 'baseline: measure your play on spots you have never trained' }
    : { due: false, reason: `baseline after ${cfg.baselineAfter} training hands` };
  const since = training.filter((d) => d.t > last.t).length;
  const days = (now - last.t) / DAY;
  if (since >= cfg.everyDecisions) return { due: true, reason: `${since} training hands since your last assessment` };
  if (days >= cfg.everyDays && since > 0) return { due: true, reason: `${Math.floor(days)} days since your last assessment` };
  return { due: false, reason: 'next assessment after 7 days or 300 hands' };
}

// ------------------------------------------------------------------ metrics

export interface Interval { mean: number; lo: number; hi: number; n: number }

/** Mean with a 95% bootstrap interval (percentile method, seeded). */
export function bootstrapMean(xs: number[], rng: Rng, iterations = DEFAULTS.assessment.bootstrap): Interval {
  const n = xs.length;
  if (!n) return { mean: NaN, lo: NaN, hi: NaN, n: 0 };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const means: number[] = [];
  for (let b = 0; b < iterations; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += xs[Math.floor(rng() * n)];
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return { mean, lo: means[Math.floor(0.025 * (iterations - 1))], hi: means[Math.ceil(0.975 * (iterations - 1))], n };
}

export interface AssessmentResult {
  id: string;
  t: number;
  decisions: number;
  /** Normalised EV loss per decision (lower is better). */
  loss: Interval;
  quality: Interval;
  grades: Record<Grade, number>;
  meanDecisionMs: number | null;
}

const scored = (d: DecisionRecord) => !!d.grade && d.grade !== 'unscorable' && !d.migrated;

/** One result per assessment session, oldest first. */
export function assessmentResults(decisions: DecisionRecord[], rng: Rng, cfg: AssessmentConfig = DEFAULTS.assessment): AssessmentResult[] {
  const groups = new Map<string, DecisionRecord[]>();
  for (const d of decisions) {
    if (d.source !== 'assessment' || !scored(d)) continue;
    const id = d.assessmentId ?? d.sessionId;
    const g = groups.get(id); if (g) g.push(d); else groups.set(id, [d]);
  }
  return [...groups.entries()].map(([id, ds]) => {
    const grades = { optimal: 0, acceptable: 0, minor: 0, moderate: 0, major: 0, critical: 0 } as Record<Grade, number>;
    for (const d of ds) grades[d.grade as Grade]++;
    const ms = ds.map((d) => d.decisionMs).filter((x): x is number => x !== null);
    return {
      id, t: Math.min(...ds.map((d) => d.t)), decisions: ds.length,
      loss: bootstrapMean(ds.map((d) => d.evLossNorm ?? 0), rng, cfg.bootstrap),
      quality: bootstrapMean(ds.map((d) => quality(d)), rng, cfg.bootstrap),
      grades, meanDecisionMs: ms.length ? Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) : null,
    };
  }).sort((a, b) => a.t - b.t);
}

export interface TransferGap { concept: string; training: number; unseen: number; gap: number; nTraining: number; nUnseen: number; warning: boolean }

/**
 * Per concept: training quality minus unseen (assessment) quality, weighted by tag weight.
 * A gap ≥ `gapWarning` with enough samples on both sides flags likely memorisation.
 */
export function transferGaps(decisions: DecisionRecord[], cfg: AssessmentConfig = DEFAULTS.assessment): TransferGap[] {
  const acc = new Map<string, { tw: number; tq: number; tn: number; uw: number; uq: number; un: number }>();
  for (const d of decisions) {
    if (!scored(d)) continue;
    const q = quality(d);
    for (const t of d.concepts) {
      const a = acc.get(t.id) ?? { tw: 0, tq: 0, tn: 0, uw: 0, uq: 0, un: 0 };
      if (d.source === 'assessment') { a.uw += t.weight; a.uq += t.weight * q; a.un++; } else { a.tw += t.weight; a.tq += t.weight * q; a.tn++; }
      acc.set(t.id, a);
    }
  }
  return [...acc.entries()].filter(([, a]) => a.tn && a.un).map(([concept, a]) => {
    const training = a.tq / a.tw, unseen = a.uq / a.uw;
    return { concept, training, unseen, gap: training - unseen, nTraining: a.tn, nUnseen: a.un,
      warning: training - unseen >= cfg.gapWarning && a.tn >= cfg.minSamples && a.un >= cfg.minSamples };
  }).sort((a, b) => b.gap - a.gap);
}

/** Training vs unseen summary for the dashboard: overall quality on each side and the gap. */
export function trainingVsUnseen(decisions: DecisionRecord[], cfg: AssessmentConfig = DEFAULTS.assessment) {
  const q = (src: string) => { const ds = decisions.filter((d) => d.source === src && scored(d)); return { n: ds.length, quality: ds.length ? ds.reduce((s, d) => s + quality(d), 0) / ds.length : NaN }; };
  const training = q('training'), unseen = q('assessment');
  const gap = training.quality - unseen.quality;
  return { training, unseen, gap, warning: Number.isFinite(gap) && gap >= cfg.gapWarning && training.n >= cfg.minSamples && unseen.n >= cfg.minSamples };
}

/**
 * Chooses a family from `candidates` that the source may use: outside the held-out partition for
 * training; inside it and never seen before for assessment. Null when none qualifies.
 */
export function pickFamily(candidates: string[], source: 'training' | 'assessment', seen: Set<string>, rng: Rng, cfg: AssessmentConfig = DEFAULTS.assessment): string | null {
  const ok = candidates.filter((f) => allowedFor(source, f, cfg) && (source === 'training' || !seen.has(f)));
  return ok.length ? ok[Math.floor(rng() * ok.length)] : null;
}
