/**
 * Learning engine parameters. Every tunable number lives here (see issue #29); modules read
 * from a LearningConfig rather than hard-coding constants.
 */
export interface LearningConfig {
  /** Full decision records kept per profile; older ones are summarised. */
  maxDecisions: number;
  /** Structured-log ring buffer size. */
  logSize: number;
}

export const DEFAULTS: LearningConfig = {
  maxDecisions: 3000,
  logSize: 500,
};

/** Fills gaps from DEFAULTS and clamps numbers to sane ranges. */
export function resolveConfig(partial: Partial<LearningConfig> = {}): LearningConfig {
  const c = { ...DEFAULTS, ...partial };
  const clamp = (x: unknown, lo: number, hi: number, d: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  c.maxDecisions = Math.round(clamp(c.maxDecisions, 100, 10_000, DEFAULTS.maxDecisions));
  c.logSize = Math.round(clamp(c.logSize, 10, 5000, DEFAULTS.logSize));
  return c;
}
