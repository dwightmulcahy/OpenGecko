// Frequency-leak detection over many decisions (issue #18). A single mixed-strategy choice is never
// a mistake; always taking the 30% line is. Compares how often the player takes each kind of action
// with the solver's average frequency over the same decisions, using an exact two-sided binomial
// test with Holm correction across action kinds.
import { DEFAULTS, type LeakConfig } from './config';
import type { DecisionRecord } from './types';

export type ActionGroup = 'fold' | 'passive' | 'aggressive';
export const groupOf = (kind: string): ActionGroup => (kind === 'fold' ? 'fold' : kind === 'check' || kind === 'call' ? 'passive' : 'aggressive');
const GROUP_TEXT: Record<ActionGroup, string> = { fold: 'fold', passive: 'check/call', aggressive: 'bet/raise' };

function logChoose(n: number, k: number) {
  let s = 0;
  for (let i = 1; i <= k; i++) s += Math.log(n - k + i) - Math.log(i);
  return s;
}

/** Exact two-sided binomial p-value: P(any outcome at most as likely as k | n, p). */
export function binomialTwoSided(k: number, n: number, p: number): number {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  const pmf = (x: number) => Math.exp(logChoose(n, x) + x * Math.log(p) + (n - x) * Math.log(1 - p));
  const pk = pmf(k);
  let total = 0;
  for (let x = 0; x <= n; x++) { const px = pmf(x); if (px <= pk * (1 + 1e-7)) total += px; }
  return Math.min(1, total);
}

/** Holm step-down: returns which hypotheses are rejected at family-wise level alpha. */
export function holm(pValues: number[], alpha: number): boolean[] {
  const order = pValues.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const reject = pValues.map(() => false);
  for (let r = 0; r < order.length; r++) {
    if (order[r][0] > alpha / (order.length - r)) break;
    reject[order[r][1]] = true;
  }
  return reject;
}

export interface Leak {
  /** Bucket: primary concept and decision family. */
  concept: string;
  familyKey: string;
  group: ActionGroup;
  n: number;
  playerRate: number;
  solverRate: number;
  pValue: number;
  message: string;
}

/** Bucket key used for frequency comparisons: the primary concept within one decision family. */
export const leakBucket = (d: DecisionRecord) => {
  const primary = d.concepts.find((t) => t.primary)?.id;
  return primary ? `${primary}|${d.scenario.familyKey}` : null;
};

/** Tests one bucket of comparable decisions. Returns the significant leaks (possibly none). */
export function testBucket(ds: DecisionRecord[], cfg: LeakConfig = DEFAULTS.leaks): Leak[] {
  const n = ds.length;
  if (n < cfg.minSamples) return [];
  const groups: ActionGroup[] = ['fold', 'passive', 'aggressive'];
  const stats = groups.map((g) => {
    let taken = 0, expected = 0, present = false;
    for (const d of ds) {
      if (d.actions.some((a) => groupOf(a.kind) === g)) present = true;
      if (groupOf(d.actions[d.chosen].kind) === g) taken++;
      expected += d.actions.reduce((s, a) => s + (groupOf(a.kind) === g ? a.freq ?? 0 : 0), 0);
    }
    const solverRate = expected / n;
    return { g, present, taken, solverRate, p: present ? binomialTwoSided(taken, n, solverRate) : 1 };
  }).filter((x) => x.present);
  const rejected = holm(stats.map((x) => x.p), cfg.alpha);
  const [concept, familyKey] = (leakBucket(ds[0]) ?? '|').split('|');
  return stats.flatMap((x, i) => {
    const playerRate = x.taken / n;
    if (!rejected[i] || Math.abs(playerRate - x.solverRate) < cfg.minGap) return [];
    return [{
      concept, familyKey, group: x.g, n, playerRate, solverRate: x.solverRate, pValue: x.p,
      message: `you ${GROUP_TEXT[x.g]} ${Math.round(playerRate * 100)}% here; solver ~${Math.round(x.solverRate * 100)}% (${n} hands)`,
    }];
  });
}

/** Finds frequency leaks across all scorable decisions, grouped by (primary concept, family). */
export function detectLeaks(decisions: DecisionRecord[], cfg: LeakConfig = DEFAULTS.leaks): Leak[] {
  const buckets = new Map<string, DecisionRecord[]>();
  for (const d of decisions) {
    if (d.migrated || d.grade === 'unscorable' || d.chosen < 0 || d.actions.some((a) => a.freq === null)) continue;
    const k = leakBucket(d);
    if (!k) continue;
    const list = buckets.get(k);
    if (list) list.push(d); else buckets.set(k, [d]);
  }
  return [...buckets.values()].flatMap((ds) => testBucket(ds, cfg)).sort((a, b) => a.pValue - b.pValue);
}
