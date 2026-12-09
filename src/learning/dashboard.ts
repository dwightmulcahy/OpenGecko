// Read API for the learning dashboard (issue #25): one pure function turns a profile into every
// panel's data. The UI only renders this model.
import { CONCEPT_BY_ID } from './concepts';
import { cfg as conf } from './config';
import { isMissGrade, severity } from './grading';
import { assessmentResults, trainingVsUnseen, type AssessmentResult, type Interval } from './assessment';
import { detectLeaks, bucketConcept, leakBucket } from './leaks';
import { computeAllMastery, evidenceFor, explainMastery, quality, type Mastery, type MasteryLevel } from './mastery';
import { dueItems } from './scheduler';
import type { Rng } from './rng';
import type { DecisionRecord, Grade, LearningProfile } from './types';

const DAY = 86_400_000;
const STREETS = ['preflop', 'flop', 'turn', 'river'] as const;
const POSITIONS = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'] as const;

export interface Rate { value: number; n: number }
export interface ConceptRow {
  concept: string; name: string; score: number; confidence: number; level: MasteryLevel;
  /** Score change over the trend window (null without enough evidence then). */
  trend: number | null; decisions: number; enoughData: boolean;
}
export interface MistakeRow { familyKey: string; concept: string; count: number; evLost: number; unit: 'bb' | '% pool' | 'pot' }
export interface SessionRow { id: string; start: number; mode: string; decisions: number; accuracy: number; loss: number | null }
export interface WeekPoint { week: number; training: Rate | null; unseen: Rate | null }

export interface DashboardModel {
  overview: {
    mastery: { value: number; lo: number; hi: number; n: number } | null;
    recentLoss: Rate | null;
    assessment: Interval | null;
    transferGap: { value: number; warning: boolean } | null;
    reviewsDue: number;
    decisions: number;
  };
  concepts: ConceptRow[];
  heatmap: { position: string; street: string; quality: Rate | null }[];
  byStreet: { street: string; accuracy: Rate | null }[];
  byFormat: { format: string; accuracy: Rate | null }[];
  /** Weekly mean normalised EV loss, training and unseen kept apart. */
  lossOverTime: WeekPoint[];
  frequentMistakes: MistakeRow[];
  expensiveMistakes: MistakeRow[];
  improving: ConceptRow[];
  declining: ConceptRow[];
  retention: Rate | null;
  upcomingReviews: { day: number; count: number }[];
  sessions: SessionRow[];
  assessments: AssessmentResult[];
  leaks: number;
}

const scored = (d: DecisionRecord) => !d.migrated && !!d.grade && d.grade !== 'unscorable';
const good = (g: Grade | 'unscorable' | undefined) => g === 'optimal' || g === 'acceptable';
const rate = (xs: number[]): Rate | null => (xs.length ? { value: xs.reduce((a, b) => a + b, 0) / xs.length, n: xs.length } : null);

export function buildDashboard(p: LearningProfile, now: number, rng: Rng, opts: { trendDays?: number; minConfidence?: number } = {}): DashboardModel {
  const trendDays = opts.trendDays ?? 14, minConf = opts.minConfidence ?? 0.4;
  const all = p.decisions.filter(scored);
  const training = all.filter((d) => d.source === 'training'), unseen = all.filter((d) => d.source === 'assessment');
  const leaks = detectLeaks(training);
  const mastery = computeAllMastery(p.decisions, { now, leaks });
  const past = p.decisions.filter((d) => d.t <= now - trendDays * DAY);
  const masteryThen = past.length ? computeAllMastery(past, { now: now - trendDays * DAY }) : new Map<string, Mastery>();

  const concepts: ConceptRow[] = [...mastery.values()].map((m) => {
    const then = masteryThen.get(m.concept);
    return {
      concept: m.concept, name: CONCEPT_BY_ID.get(m.concept)?.name ?? m.concept, score: m.score, confidence: m.confidence, level: m.level,
      trend: then && then.confidence >= minConf / 2 ? +(m.score - then.score).toFixed(1) : null, decisions: m.terms.decisions, enoughData: m.confidence >= minConf,
    };
  }).filter((r) => r.decisions > 0).sort((a, b) => a.score - b.score);

  // overall mastery: decision-weighted mean with a band from per-concept confidence
  const weighted = concepts.filter((c) => c.decisions);
  const W = weighted.reduce((s, c) => s + c.decisions, 0);
  const overall = W ? weighted.reduce((s, c) => s + c.score * c.decisions, 0) / W : null;
  const meanConf = W ? weighted.reduce((s, c) => s + c.confidence * c.decisions, 0) / W : 0;
  const halfBand = (1 - meanConf) * 25;

  const tvu = trainingVsUnseen(p.decisions);
  const assessments = assessmentResults(p.decisions, rng, { ...conf().assessment, bootstrap: 400 }); // dashboard: fewer resamples, same intervals to ±1 pt
  const lastAssessment = assessments.length ? assessments[assessments.length - 1].quality : null;

  // position × street heatmap and accuracy breakdowns (training only)
  const heatmap = POSITIONS.flatMap((position) => STREETS.map((street) => ({
    position, street, quality: rate(training.filter((d) => d.spot.heroPos === position && d.spot.street === street).map((d) => quality(d))),
  })));
  const byStreet = STREETS.map((street) => ({ street, accuracy: rate(training.filter((d) => d.spot.street === street).map((d) => Number(good(d.grade)))) }));
  const byFormat = (['cash', 'tournament'] as const).map((format) => ({ format, accuracy: rate(training.filter((d) => d.spot.format === format).map((d) => Number(good(d.grade)))) }));

  // weekly loss, training vs unseen never mixed
  const start = all.length ? Math.min(...all.map((d) => d.t)) : now;
  const weeks = Math.max(1, Math.ceil((now - start + 1) / (7 * DAY)));
  const lossOverTime: WeekPoint[] = Array.from({ length: Math.min(weeks, 52) }, (_, i) => {
    const w = weeks - Math.min(weeks, 52) + i, lo = start + w * 7 * DAY, hi = lo + 7 * DAY;
    const inWeek = (ds: DecisionRecord[]) => rate(ds.filter((d) => d.t >= lo && d.t < hi && d.evLossNorm !== null && !d.evApprox).map((d) => d.evLossNorm!));
    return { week: lo, training: inWeek(training), unseen: inWeek(unseen) };
  });

  // mistakes by bucket (decision family)
  const byBucket = new Map<string, DecisionRecord[]>();
  for (const d of training) {
    if (!isMissGrade(d.grade!) || severity(d.grade as Grade) < severity('minor')) continue;
    const k = leakBucket(d); if (!k) continue;
    const l = byBucket.get(k); if (l) l.push(d); else byBucket.set(k, [d]);
  }
  const rows: MistakeRow[] = [...byBucket.entries()].map(([familyKey, ds]) => {
    const pf = ds[0].scenario.kind === 'pushfold', pre = ds[0].scenario.kind === 'preflop';
    return { familyKey, concept: bucketConcept(ds), count: ds.length, unit: pf ? '% pool' : pre ? 'pot' : 'bb',
      evLost: +ds.reduce((s, d) => s + (pre ? d.evLossNorm ?? 0 : d.evLossBb ?? 0), 0).toFixed(2) };
  });
  const frequentMistakes = [...rows].sort((a, b) => b.count - a.count || b.evLost - a.evLost).slice(0, 8);
  const expensiveMistakes = rows.filter((r) => r.unit === 'bb').sort((a, b) => b.evLost - a.evLost).slice(0, 8);

  const trended = concepts.filter((c) => c.trend !== null && c.enoughData);
  const improving = trended.filter((c) => c.trend! > 0).sort((a, b) => b.trend! - a.trend!).slice(0, 5);
  const declining = trended.filter((c) => c.trend! < 0).sort((a, b) => a.trend! - b.trend!).slice(0, 5);

  // retention: reviews made on day steps (history entries at step ≥ number of hand steps)
  const dayReviews = (p.schedule ?? []).flatMap((it) => it.history.filter((hh) => hh.step >= 3).map((hh) => Number(hh.q >= 4)));
  const retention = rate(dayReviews);

  // upcoming reviews per day for 14 days (hand-step items count as today)
  const upcoming = Array.from({ length: 14 }, (_, day) => ({ day: now + day * DAY, count: 0 }));
  for (const it of p.schedule ?? []) {
    const due = it.dueHand !== null ? now : it.dueAt ?? now;
    const day = Math.max(0, Math.floor((due - now) / DAY));
    if (day < 14) upcoming[day].count++;
  }

  // sessions
  const sess = new Map<string, DecisionRecord[]>();
  for (const d of training) { const l = sess.get(d.sessionId); if (l) l.push(d); else sess.set(d.sessionId, [d]); }
  const sessions: SessionRow[] = [...sess.entries()].map(([id, ds]) => {
    const modes = new Map<string, number>();
    for (const d of ds) modes.set(d.mode, (modes.get(d.mode) ?? 0) + 1);
    const losses = ds.filter((d) => d.evLossNorm !== null && !d.evApprox).map((d) => d.evLossNorm!);
    return { id, start: Math.min(...ds.map((d) => d.t)), mode: [...modes.entries()].sort((a, b) => b[1] - a[1])[0][0], decisions: ds.length,
      accuracy: ds.filter((d) => good(d.grade)).length / ds.length, loss: losses.length ? losses.reduce((a, b) => a + b, 0) / losses.length : null };
  }).sort((a, b) => b.start - a.start).slice(0, 20);

  return {
    overview: {
      mastery: overall === null ? null : { value: +overall.toFixed(1), lo: Math.max(0, +(overall - halfBand).toFixed(1)), hi: Math.min(100, +(overall + halfBand).toFixed(1)), n: training.length },
      recentLoss: rate(training.filter((d) => d.evLossNorm !== null && !d.evApprox).slice(-100).map((d) => d.evLossNorm!)),
      assessment: lastAssessment,
      transferGap: Number.isFinite(tvu.gap) ? { value: tvu.gap, warning: tvu.warning } : null,
      reviewsDue: dueItems(p, now).length,
      decisions: training.length,
    },
    concepts, heatmap, byStreet, byFormat, lossOverTime, frequentMistakes, expensiveMistakes, improving, declining, retention,
    upcomingReviews: upcoming, sessions, assessments, leaks: leaks.length,
  };
}

/** Concept drill-down: the mastery explanation and exactly the decisions behind it (newest first). */
export function drilldown(concept: string, p: LearningProfile, now: number) {
  const explanation = explainMastery(concept, p.decisions, { now, leaks: detectLeaks(p.decisions.filter((d) => d.source === 'training')) });
  const ids = new Set(evidenceFor(concept, p.decisions, now).map((e) => e.id));
  const decisions = p.decisions.filter((d) => ids.has(d.id)).reverse();
  return { explanation, decisions, families: [...new Set(decisions.map((d) => d.scenario.familyKey))].sort() };
}
