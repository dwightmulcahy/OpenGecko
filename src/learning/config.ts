/**
 * Learning engine parameters. Every tunable number lives here (see issue #29); modules read
 * from a LearningConfig rather than hard-coding constants.
 */
export interface LearningConfig {
  /** Full decision records kept per profile; older ones are summarised. */
  maxDecisions: number;
  /** Structured-log ring buffer size. */
  logSize: number;
  tagger: TaggerConfig;
  grading: GradingConfig;
  leaks: LeakConfig;
  mastery: MasteryConfig;
  schedule: ScheduleConfig;
  selection: SelectionConfig;
  variation: VariationConfig;
  assessment: AssessmentConfig;
  adaptive: { enabled: boolean };
  feedback: FeedbackConfig;
  session: { length: number; structured: boolean; warmup: number; closeReviews: number; workedBelowConfidence: number; helpBelowMastery: number };
  focus: { format: 'any' | 'cash' | 'tournament' };
  difficulty: { challengeStart: number; challengeStep: number; challengeStepAfter: number };
  patterns: { window: number; minCostly: number; minDirection: number; showEvery: number };
  drills: { freqGradePts: [number, number, number]; paintMixed: [number, number]; paintGrades: [number, number, number, number]; tagWeight: number };
}

/** Feedback and metacognition (issues #24, #26, #28). */
export interface FeedbackConfig {
  detail: 'short' | 'standard' | 'full';
  confidencePrompt: boolean;
  /** Share of eligible decisions that get a "why" question first (0 = off). */
  predictExplainRate: number;
  /** Minimum truth margin for a "why" question. */
  whyMargin: number;
  hints: boolean;
}

/** Held-out assessment pool (issue #23). */
export interface AssessmentConfig {
  /** Share of every generator's family space reserved for assessment. */
  heldOutShare: number;
  /** Salt for the partition hash; bump to re-draw the pool. */
  poolVersion: string;
  size: number;
  everyDays: number;
  everyDecisions: number;
  /** Training decisions before the first (baseline) assessment is offered. */
  baselineAfter: number;
  /** Transfer gap (training − unseen quality) that triggers a warning. */
  gapWarning: number;
  minSamples: number;
  bootstrap: number;
}

export type VariationKind = 'exact' | 'near' | 'concept' | 'contrast';

/** Scenario variations (issue #22). */
export interface VariationConfig {
  /** Shares of review picks by variation kind. */
  shares: Record<VariationKind, number>;
  /** Generation attempts before falling back to a pool scenario. */
  maxTries: number;
  /** Postflop scenarios with SPR below this are rejected. */
  minSpr: number;
  /** Background turn variations: cache cap (bytes), solver iterations, target exploitability (% pot), idle poll (ms). */
  cacheBytes: number;
  bgIterations: number;
  bgTargetPct: number;
  bgPollMs: number;
  bgQueue: number;
  /** Streets whose 3-way reviews are solved in the background (issue #62): turn and flop trees take tens of seconds. */
  bg3wayStreets: ('flop' | 'turn' | 'river')[];
  /** Most decisions stored from one background 3-way turn/flop solve (first street only). */
  bg3wayMaxDecisions: number;
}

export type Bucket = 'weak' | 'partial' | 'new' | 'mastered' | 'challenge';
export type BucketWeights = Record<Bucket, number>;

/** Two-stage weighted selection (issue #21). */
export interface SelectionConfig {
  buckets: BucketWeights;
  /** Stage-2 priority weights. */
  priority: { severity: number; errorRate: number; mastery: number; overdue: number; importance: number; novelty: number };
  temperature: number;
  /** Max share of one concept in the last `window` picks. */
  maxConceptShare: number;
  window: number;
  maxRun: number;
  noRepeatKey: number;
  noRepeatFamily: number;
  /** A concept unseen for this many picks is served next. */
  starveAfter: number;
  coverageBonus: number;
  /** Pulls the bucket draw back toward the configured mix (0 = none). */
  mixCorrection: number;
  /** Recent decisions per concept used for severity / error rate / recent major mistakes. */
  recent: number;
  weakMastery: number;
  masteredAbove: number;
  newConfidence: number;
  /** EMA rate for adapting bucket weights between sessions. */
  adaptRate: number;
}

/** Spaced repetition by concept (issue #20). */
export interface ScheduleConfig {
  /** Hand-count steps: [min, max] unrelated training decisions. */
  handSteps: [number, number][];
  /** Day steps after the hand steps. */
  daySteps: number[];
  easeStart: number;
  easeMin: number;
  easeMax: number;
  /** Mixed-strategy reviews are judged over this many decisions (3–5). */
  mixedWindow: number;
  /** Frequency at which a second action makes a spot "mixed". */
  mixedFreq: number;
  /** Max history entries kept per item. */
  historySize: number;
  /** Review intensity: intervals are divided by this (1.4 = reviews come sooner). */
  frequencyMultiplier: number;
}

/** Concept mastery (issue #19). */
export interface MasteryConfig {
  priorAlpha: number;
  priorBeta: number;
  /** Recency half-life in days. */
  halfLifeDays: number;
  /** Loss at which a decision's quality reaches 0. */
  zeroQualityLoss: number;
  /** Extra weight on critical errors. */
  criticalWeight: number;
  /** Distinct families needed for full variety. */
  varietyFamilies: number;
  /** Gap (days) after which an exposure counts as a retention review (0.75 = next-day sessions count). */
  retentionGapDays: number;
  retentionPrior: number;
  retentionReviewsFor90: number;
  transferWeight: number;
  leakPenalty: number;
  /** Pull toward the prior per `decayPeriodDays` without practice. */
  decayPerPeriod: number;
  decayPeriodDays: number;
  /** n_eff scale in confidence = 1 − 1/sqrt(1 + n_eff/k). */
  confidenceK: number;
}

/** Grading thresholds (issue #18). Losses are normalised (share of pot / average stack). */
export interface GradingConfig {
  /** Base tolerance; the effective one is max(tolerance, 2 × exploitability). */
  tolerance: number;
  minor: number;
  moderate: number;
  major: number;
  /** A chosen action the solver plays at least this often is acceptable. */
  mixedFreq: number;
  /** Exploitability (share of pot) above which decisions are unscorable. */
  maxExploitability: number;
  /** EV differences below this (share of pot) are solver noise. */
  precision: number;
  /** Preflop charts: frequency shortfall × this = approximate loss. */
  chartLossScale: number;
  nutEquity: number;
  deadEquity: number;
}

/** Frequency-leak detection (issue #18). */
export interface LeakConfig {
  minSamples: number;
  /** Minimum |player rate − solver rate|. */
  minGap: number;
  alpha: number;
}

/** Concept-tagger thresholds (issue #17). Frequencies and equities are 0–1. */
export interface TaggerConfig {
  /** A decision keeps tags with at least this weight… */
  minWeight: number;
  /** …and at most this many. */
  maxTags: number;
  /** Normalised EV loss above which an answer counts as a miss. */
  missLoss: number;
  /** Solver frequency that makes an action "the solver's play". */
  solverPlay: number;
  /** Blocker effect: combo frequency vs same-class average. */
  blockerGap: number;
  bluffEquity: number;
  valueEquity: number;
  /** Share of the solver's aggressive frequency that makes a size "the" size. */
  sizeShare: number;
  rangeGap: number;
  nutGap: number;
  lowSpr: number;
  /** ICM vs chip EV frequency gap that counts as disagreement. */
  icmGap: number;
  riskPremium: number;
}

export const DEFAULTS: LearningConfig = {
  maxDecisions: 3000,
  logSize: 500,
  tagger: {
    minWeight: 0.3, maxTags: 3, missLoss: 0.01, solverPlay: 0.6, blockerGap: 0.25, bluffEquity: 0.35, valueEquity: 0.6,
    sizeShare: 0.7, rangeGap: 0.1, nutGap: 0.08, lowSpr: 2.5, icmGap: 0.25, riskPremium: 0.05,
  },
  grading: {
    tolerance: 0.005, minor: 0.02, moderate: 0.05, major: 0.12, mixedFreq: 0.1, maxExploitability: 0.02,
    precision: 1e-4, chartLossScale: 0.015, nutEquity: 0.99, deadEquity: 0.001,
  },
  leaks: { minSamples: 12, minGap: 0.15, alpha: 0.05 },
  mastery: {
    priorAlpha: 2, priorBeta: 2, halfLifeDays: 60, zeroQualityLoss: 0.12, criticalWeight: 1.5, varietyFamilies: 6,
    retentionGapDays: 0.75, retentionPrior: 5, retentionReviewsFor90: 3, transferWeight: 0.25, leakPenalty: 10,
    decayPerPeriod: 0.1, decayPeriodDays: 30, confidenceK: 8,
  },
  schedule: {
    handSteps: [[3, 7], [10, 20], [30, 50]], daySteps: [1, 3, 7, 14, 30, 60, 90],
    easeStart: 2.3, easeMin: 1.3, easeMax: 2.8, mixedWindow: 3, mixedFreq: 0.2, historySize: 20, frequencyMultiplier: 1,
  },
  selection: {
    buckets: { weak: 0.4, partial: 0.25, new: 0.2, mastered: 0.1, challenge: 0.05 },
    priority: { severity: 0.3, errorRate: 0.2, mastery: 0.15, overdue: 0.15, importance: 0.1, novelty: 0.1 },
    temperature: 0.35, maxConceptShare: 0.25, window: 20, maxRun: 2, noRepeatKey: 50, noRepeatFamily: 8, starveAfter: 40,
    coverageBonus: 0.1, mixCorrection: 10, recent: 20, weakMastery: 40, masteredAbove: 80, newConfidence: 0.4, adaptRate: 0.3,
  },
  variation: { shares: { exact: 0.1, near: 0.4, concept: 0.35, contrast: 0.15 }, maxTries: 8, minSpr: 0.5, cacheBytes: 200e6, bgIterations: 400, bgTargetPct: 1, bgPollMs: 10_000, bgQueue: 3, bg3wayStreets: ['river', 'turn'], bg3wayMaxDecisions: 40 },
  assessment: { heldOutShare: 0.15, poolVersion: 'v1', size: 30, everyDays: 7, everyDecisions: 300, baselineAfter: 20, gapWarning: 0.15, minSamples: 8, bootstrap: 1000 },
  adaptive: { enabled: true },
  feedback: { detail: 'standard', confidencePrompt: true, predictExplainRate: 1 / 6, whyMargin: 0.1, hints: true },
  session: { length: 20, structured: true, warmup: 2, closeReviews: 2, workedBelowConfidence: 0.2, helpBelowMastery: 40 },
  focus: { format: 'any' },
  difficulty: { challengeStart: 0.5, challengeStep: 0.1, challengeStepAfter: 3 },
  patterns: { window: 50, minCostly: 3, minDirection: 8, showEvery: 20 },
  drills: { freqGradePts: [5, 10, 20], paintMixed: [0.3, 0.7], paintGrades: [0.9, 0.8, 0.65, 0.5], tagWeight: 0.3 },
};

/** Fills gaps from DEFAULTS and clamps numbers to sane ranges. */
type DeepPartial<T> = { [K in keyof T]?: T[K] extends unknown[] ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type LearningConfigInput = DeepPartial<LearningConfig>;

/** Documented range of every numeric setting (used for clamping and the Advanced settings UI). */
export interface SettingSpec { path: string; label: string; min: number; max: number; step: number; issue: number; integer?: boolean }
export const SETTINGS: SettingSpec[] = [
  { path: 'maxDecisions', label: 'Decision records kept', min: 100, max: 10_000, step: 100, issue: 16, integer: true },
  { path: 'logSize', label: 'Log size', min: 10, max: 5000, step: 10, issue: 16, integer: true },
  { path: 'selection.buckets.weak', label: 'Bucket mix: weak', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.buckets.partial', label: 'Bucket mix: partial', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.buckets.new', label: 'Bucket mix: new', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.buckets.mastered', label: 'Bucket mix: mastered', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.buckets.challenge', label: 'Bucket mix: challenge', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.temperature', label: 'Softmax temperature', min: 0.05, max: 2, step: 0.05, issue: 21 },
  { path: 'selection.adaptRate', label: 'Bucket mix adaptation rate (0 = off)', min: 0, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.maxConceptShare', label: 'Max concept share per window', min: 0.1, max: 1, step: 0.05, issue: 21 },
  { path: 'selection.noRepeatKey', label: 'No exact repeat within (hands)', min: 1, max: 500, step: 1, issue: 21, integer: true },
  { path: 'selection.noRepeatFamily', label: 'No family repeat within (hands)', min: 1, max: 100, step: 1, issue: 21, integer: true },
  { path: 'selection.starveAfter', label: 'Starvation floor after (hands)', min: 5, max: 500, step: 1, issue: 21, integer: true },
  { path: 'schedule.frequencyMultiplier', label: 'Review frequency multiplier', min: 0.5, max: 2, step: 0.1, issue: 20 },
  { path: 'schedule.easeStart', label: 'Starting ease', min: 1.3, max: 2.8, step: 0.1, issue: 20 },
  { path: 'schedule.easeMin', label: 'Minimum ease', min: 1, max: 2.8, step: 0.1, issue: 20 },
  { path: 'schedule.easeMax', label: 'Maximum ease', min: 1.3, max: 4, step: 0.1, issue: 20 },
  { path: 'grading.tolerance', label: 'EV tolerance (share of pot)', min: 0, max: 0.05, step: 0.001, issue: 18 },
  { path: 'grading.minor', label: 'Minor error up to (share of pot)', min: 0.005, max: 0.1, step: 0.005, issue: 18 },
  { path: 'grading.moderate', label: 'Moderate error up to', min: 0.01, max: 0.2, step: 0.005, issue: 18 },
  { path: 'grading.major', label: 'Major error up to', min: 0.02, max: 0.5, step: 0.01, issue: 18 },
  { path: 'leaks.minSamples', label: 'Frequency leak: minimum sample', min: 5, max: 100, step: 1, issue: 18, integer: true },
  { path: 'leaks.minGap', label: 'Frequency leak: minimum gap', min: 0.05, max: 0.5, step: 0.01, issue: 18 },
  { path: 'leaks.alpha', label: 'Frequency leak: significance level', min: 0.001, max: 0.2, step: 0.001, issue: 18 },
  { path: 'mastery.priorAlpha', label: 'Mastery prior α', min: 0.5, max: 10, step: 0.5, issue: 19 },
  { path: 'mastery.priorBeta', label: 'Mastery prior β', min: 0.5, max: 10, step: 0.5, issue: 19 },
  { path: 'mastery.halfLifeDays', label: 'Recency half-life (days)', min: 7, max: 365, step: 1, issue: 19 },
  { path: 'mastery.decayPerPeriod', label: 'Decay per 30 days', min: 0, max: 0.5, step: 0.01, issue: 19 },
  { path: 'mastery.varietyFamilies', label: 'Families needed for variety', min: 1, max: 20, step: 1, issue: 19, integer: true },
  { path: 'mastery.retentionReviewsFor90', label: 'Spaced reviews needed above 90', min: 0, max: 20, step: 1, issue: 19, integer: true },
  { path: 'difficulty.challengeStepAfter', label: 'Challenge: step up after good answers', min: 1, max: 10, step: 1, issue: 21, integer: true },
  { path: 'feedback.predictExplainRate', label: '"Why" question rate', min: 0, max: 1, step: 0.05, issue: 26 },
  { path: 'feedback.whyMargin', label: '"Why" minimum truth margin', min: 0.05, max: 0.5, step: 0.01, issue: 26 },
  { path: 'session.length', label: 'Session length (hands)', min: 10, max: 50, step: 5, issue: 28, integer: true },
  { path: 'patterns.showEvery', label: 'Show a pattern at most every (hands)', min: 1, max: 200, step: 1, issue: 24, integer: true },
  { path: 'drills.tagWeight', label: 'Range drill weight in mastery', min: 0, max: 1, step: 0.05, issue: 27 },
];

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
function merge<T>(base: T, over: unknown): T {
  if (!isObj(over) || !isObj(base)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in out)) continue; // unknown keys are dropped
    const b = out[k];
    if (isObj(b)) out[k] = merge(b, v);
    else if (Array.isArray(b)) out[k] = Array.isArray(v) && v.length === b.length && v.every((x, i) => typeof x === typeof b[i]) ? v : b;
    else out[k] = typeof v === typeof b ? v : b;
  }
  return out as T;
}
const getPath = (o: unknown, path: string) => path.split('.').reduce<unknown>((x, k) => (isObj(x) ? x[k] : undefined), o);
function setPath(o: Record<string, unknown>, path: string, v: unknown) {
  const ks = path.split('.'); let x = o;
  for (const k of ks.slice(0, -1)) x = x[k] as Record<string, unknown>;
  x[ks[ks.length - 1]] = v;
}

/**
 * Fills gaps from DEFAULTS, drops unknown or wrongly-typed values and clamps every numeric
 * setting to its documented range. Never throws: anything unreadable gives the defaults.
 */
export function resolveConfig(partial: LearningConfigInput | unknown = {}): LearningConfig {
  const c = merge(structuredClone(DEFAULTS), partial) as LearningConfig & Record<string, unknown>;
  for (const s of SETTINGS) {
    const v = getPath(c, s.path) as number;
    const ok = typeof v === 'number' && Number.isFinite(v);
    let x = ok ? Math.min(s.max, Math.max(s.min, v)) : (getPath(DEFAULTS, s.path) as number);
    if (s.integer) x = Math.round(x);
    setPath(c, s.path, x);
  }
  if (c.schedule.easeMin > c.schedule.easeMax) [c.schedule.easeMin, c.schedule.easeMax] = [c.schedule.easeMax, c.schedule.easeMin];
  c.schedule.easeStart = Math.min(c.schedule.easeMax, Math.max(c.schedule.easeMin, c.schedule.easeStart));
  const mix = c.selection.buckets, sum = Object.values(mix).reduce((a, b) => a + b, 0);
  if (sum <= 0) c.selection.buckets = { ...DEFAULTS.selection.buckets };
  else for (const k of Object.keys(mix) as (keyof typeof mix)[]) mix[k] = mix[k] / sum;
  if (!['short', 'standard', 'full'].includes(c.feedback.detail)) c.feedback.detail = DEFAULTS.feedback.detail;
  if (!['any', 'cash', 'tournament'].includes(c.focus.format)) c.focus.format = DEFAULTS.focus.format;
  return c;
}

/** Review intensity presets (simple settings): frequency multiplier and a bucket-mix shift. */
export type Intensity = 'light' | 'normal' | 'intense';
export function intensityPreset(i: Intensity): LearningConfigInput {
  const b = DEFAULTS.selection.buckets;
  if (i === 'light') return { schedule: { frequencyMultiplier: 0.7 }, selection: { buckets: { ...b, weak: b.weak - 0.1, partial: b.partial + 0.05, mastered: b.mastered + 0.05 } } };
  if (i === 'intense') return { schedule: { frequencyMultiplier: 1.4 }, selection: { buckets: { ...b, weak: b.weak + 0.1, new: b.new - 0.05, mastered: b.mastered - 0.05 } } };
  return { schedule: { frequencyMultiplier: 1 }, selection: { buckets: { ...b } } };
}

// ------------------------------------------------------------------ active config
let active: LearningConfig = DEFAULTS;
/** The config engine modules read by default (the player's settings once loaded). */
export const cfg = (): LearningConfig => active;
export function setActiveConfig(c: LearningConfig) { active = c; }
