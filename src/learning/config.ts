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
    easeStart: 2.3, easeMin: 1.3, easeMax: 2.8, mixedWindow: 3, mixedFreq: 0.2, historySize: 20,
  },
  selection: {
    buckets: { weak: 0.4, partial: 0.25, new: 0.2, mastered: 0.1, challenge: 0.05 },
    priority: { severity: 0.3, errorRate: 0.2, mastery: 0.15, overdue: 0.15, importance: 0.1, novelty: 0.1 },
    temperature: 0.35, maxConceptShare: 0.25, window: 20, maxRun: 2, noRepeatKey: 50, noRepeatFamily: 8, starveAfter: 40,
    coverageBonus: 0.1, mixCorrection: 10, recent: 20, weakMastery: 40, masteredAbove: 80, newConfidence: 0.4, adaptRate: 0.3,
  },
  variation: { shares: { exact: 0.1, near: 0.4, concept: 0.35, contrast: 0.15 }, maxTries: 8, minSpr: 0.5 },
  assessment: { heldOutShare: 0.15, poolVersion: 'v1', size: 30, everyDays: 7, everyDecisions: 300, baselineAfter: 20, gapWarning: 0.15, minSamples: 8, bootstrap: 1000 },
};

/** Fills gaps from DEFAULTS and clamps numbers to sane ranges. */
export type LearningConfigInput = Partial<Omit<LearningConfig, 'tagger' | 'grading' | 'leaks' | 'mastery' | 'schedule' | 'selection' | 'variation' | 'assessment'>> & {
  tagger?: Partial<TaggerConfig>; grading?: Partial<GradingConfig>; leaks?: Partial<LeakConfig>; mastery?: Partial<MasteryConfig>; schedule?: Partial<ScheduleConfig>; selection?: Partial<SelectionConfig>; variation?: Partial<VariationConfig>; assessment?: Partial<AssessmentConfig>;
};

export function resolveConfig(partial: LearningConfigInput = {}): LearningConfig {
  const c = {
    ...DEFAULTS, ...partial, tagger: { ...DEFAULTS.tagger, ...partial.tagger }, grading: { ...DEFAULTS.grading, ...partial.grading }, leaks: { ...DEFAULTS.leaks, ...partial.leaks },
    mastery: { ...DEFAULTS.mastery, ...partial.mastery },
    schedule: { ...DEFAULTS.schedule, ...partial.schedule },
    selection: { ...DEFAULTS.selection, ...partial.selection },
    variation: { ...DEFAULTS.variation, ...partial.variation },
    assessment: { ...DEFAULTS.assessment, ...partial.assessment },
  };
  const clamp = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  c.maxDecisions = Math.round(clamp(c.maxDecisions, 100, 10_000, DEFAULTS.maxDecisions));
  c.logSize = Math.round(clamp(c.logSize, 10, 5000, DEFAULTS.logSize));
  return c;
}
