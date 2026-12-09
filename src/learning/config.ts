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
};

/** Fills gaps from DEFAULTS and clamps numbers to sane ranges. */
export type LearningConfigInput = Partial<Omit<LearningConfig, 'tagger'>> & { tagger?: Partial<TaggerConfig> };

export function resolveConfig(partial: LearningConfigInput = {}): LearningConfig {
  const c = { ...DEFAULTS, ...partial, tagger: { ...DEFAULTS.tagger, ...partial.tagger } };
  const clamp = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  c.maxDecisions = Math.round(clamp(c.maxDecisions, 100, 10_000, DEFAULTS.maxDecisions));
  c.logSize = Math.round(clamp(c.logSize, 10, 5000, DEFAULTS.logSize));
  return c;
}
