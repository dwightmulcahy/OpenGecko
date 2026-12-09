// Six-level grading with normalised EV loss (issue #18). Pure; thresholds come from config.
import { DEFAULTS, type GradingConfig } from './config';
import type { ActionRecord, DecisionRecord, Grade, LegacyGrade, ScenarioKind } from './types';

export const GRADES: Grade[] = ['optimal', 'acceptable', 'minor', 'moderate', 'major', 'critical'];
export const GRADE_LABEL: Record<Grade | 'unscorable', string> = {
  optimal: 'Optimal', acceptable: 'Acceptable', minor: 'Minor error', moderate: 'Moderate error', major: 'Major error', critical: 'Critical error', unscorable: 'Unscored',
};
/** Severity 0 (optimal) … 5 (critical); used to weight misses. */
export const severity = (g: Grade) => GRADES.indexOf(g);
export const isMissGrade = (g: Grade | 'unscorable') => g !== 'unscorable' && severity(g) >= 2;

/** Mapping onto the old four-level grades (stats, rating, history colours). */
export function toLegacy(g: Grade | 'unscorable'): LegacyGrade {
  return g === 'optimal' ? 'perfect' : g === 'acceptable' || g === 'unscorable' ? 'good' : g === 'minor' || g === 'moderate' ? 'inaccuracy' : 'mistake';
}

export interface NormalizedLoss { loss: number | null; approx: boolean }

/**
 * Normalised EV loss L, comparable across spot types:
 * - cash postflop: EV loss (bb) / pot at the decision;
 * - push/fold: prize-pool share lost / the average stack's share (1 / players), with EVs in % of the pool;
 * - preflop charts (no EVs): (max freq − chosen freq) × `chartLossScale`, flagged approximate.
 */
export function normalizedLoss(kind: ScenarioKind, actions: ActionRecord[], chosen: number, opts: { pot?: number; players?: number }, cfg: GradingConfig = DEFAULTS.grading): NormalizedLoss {
  const evs = actions.map((a) => a.ev);
  const mine = evs[chosen];
  const known = evs.filter((x): x is number => x !== null && Number.isFinite(x));
  if (mine !== null && mine !== undefined && Number.isFinite(mine) && known.length === actions.length) {
    const loss = Math.max(0, Math.max(...known) - mine);
    if (kind === 'pushfold') return { loss: loss / 100 * (opts.players ?? 3), approx: false };
    return { loss: opts.pot && opts.pot > 0 ? loss / opts.pot : null, approx: false };
  }
  if (kind === 'preflop' && actions.every((a) => a.freq !== null)) {
    const maxF = Math.max(...actions.map((a) => a.freq!));
    return { loss: Math.max(0, maxF - actions[chosen].freq!) * cfg.chartLossScale, approx: true };
  }
  return { loss: null, approx: false };
}

export interface GradeInput {
  actions: ActionRecord[];
  chosen: number;
  /** Normalised loss; null when unknown. */
  loss: number | null;
  /** Solver exploitability in % of the pot, when known. */
  exploitabilityPct?: number | null;
  /** Hero equity vs the villain's range at this node, for nut-fold / drawing-dead checks. */
  heroEquity?: number | null;
  facing?: boolean;
}

export interface GradeResult { grade: Grade | 'unscorable'; tolerance: number; reason: string }

export function gradeDecision(g: GradeInput, cfg: GradingConfig = DEFAULTS.grading): GradeResult {
  const a = g.actions[g.chosen];
  const expl = g.exploitabilityPct != null && Number.isFinite(g.exploitabilityPct) ? g.exploitabilityPct / 100 : 0;
  const tolerance = Math.max(cfg.tolerance, 2 * expl);
  const done = (grade: GradeResult['grade'], reason: string): GradeResult => ({ grade, tolerance, reason });
  if (!a || a.freq === null || g.actions.some((x) => x.freq === null)) return done('unscorable', 'no solver frequencies');
  if (g.loss === null) return done('unscorable', 'no EV for this decision');
  if (expl > cfg.maxExploitability) return done('unscorable', `solver not converged (${(expl * 100).toFixed(1)}% of pot exploitable)`);
  // indifference: every action within solver precision of the best, yet the solver gives no clear answer
  const evs = g.actions.map((x) => x.ev).filter((x): x is number => x !== null && Number.isFinite(x));
  const maxF = Math.max(...g.actions.map((x) => x.freq ?? 0));
  if (evs.length === g.actions.length && evs.length > 1 && g.loss <= cfg.precision && maxF < 0.5 && (Math.max(...evs) - Math.min(...evs)) <= cfg.precision * Math.max(1, Math.abs(Math.max(...evs)))) {
    return done('unscorable', 'all actions have the same EV within solver precision');
  }
  const f = a.freq;
  // blunders first: folding the nuts or calling drawing dead are critical whatever the frequency rounding says
  if (g.facing && g.heroEquity != null) {
    if (a.kind === 'fold' && g.heroEquity >= cfg.nutEquity && f < 0.5) return done('critical', 'folded the nuts');
    if (a.kind === 'call' && g.heroEquity <= cfg.deadEquity && f < 0.5) return done('critical', 'called drawing dead');
  }
  if (f >= 0.5 || f >= maxF - 1e-9) return done('optimal', f >= 0.5 ? 'the solver mostly plays this' : "the solver's most frequent action");
  if (f >= cfg.mixedFreq || g.loss <= tolerance) return done('acceptable', f >= cfg.mixedFreq ? 'a valid mixed action' : 'within tolerance');
  if (g.loss <= cfg.minor) return done('minor', 'small EV loss');
  if (g.loss <= cfg.moderate) return done('moderate', 'clear EV loss');
  if (g.loss <= cfg.major) return done('major', 'large EV loss');
  return done('critical', 'very large EV loss');
}

/** Grades a stored decision record. */
export function gradeRecord(d: DecisionRecord, cfg: GradingConfig = DEFAULTS.grading): GradeResult {
  return gradeDecision({
    actions: d.actions, chosen: d.chosen, loss: d.evLossNorm, exploitabilityPct: d.solver.exploitabilityPct,
    heroEquity: d.spot.heroEquity, facing: d.spot.facingBb > 0,
  }, cfg);
}
