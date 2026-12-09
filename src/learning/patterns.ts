// Recurring-pattern detection across decisions (issue #24). Messages are shown only after an answer,
// at most once per 20 decisions per pattern, and never hint at what comes next.
import { CONCEPT_BY_ID } from './concepts';
import { cfg as conf, type LeakConfig } from './config';
import { isMissGrade, severity } from './grading';
import { binomialTwoSided, bucketConcept, detectLeaks, leakBucket } from './leaks';
import type { DecisionRecord, Grade } from './types';

export type PatternKind = 'frequency' | 'costly' | 'direction';
export interface Pattern { id: string; kind: PatternKind; concept: string; familyKey?: string; message: string; strength: number }

const name = (id: string) => CONCEPT_BY_ID.get(id)?.name ?? id;
const scored = (d: DecisionRecord) => !d.migrated && d.source === 'training' && !!d.grade && d.grade !== 'unscorable';

/** Readable decision class from a family key, e.g. "postflop:river:BB:Bet:K-r" → "river spots in the BB facing Bet". */
export function familyText(familyKey: string): string {
  const [kind, a, b, c] = familyKey.split(':');
  if (kind === 'postflop') return `${a} spots in the ${b}${c && c !== 'start' ? ` after ${c.replace(/>/g, ', ')}` : ''}`;
  if (kind === 'preflop') return `${b} in ${a.startsWith('rfi-') ? `${a.slice(4).toUpperCase()} opens` : `${a.replace('-vs-', ' vs ').toUpperCase()} opens`}`;
  if (kind === 'pushfold') return `${b} push/fold spots (${a})`;
  return familyKey;
}

/** Directional concept pairs tested with a sign test across all their misses. */
const DIRECTIONS: [string, string, string, string][] = [
  ['post.overfold', 'post.overcall', 'fold too often', 'call too often'],
  ['post.overbluff', 'post.underbluff', 'bluff too often', 'give up too often'],
];

export function detectPatterns(decisions: DecisionRecord[], cfg: { leaks?: LeakConfig; window?: number; minCostly?: number; minDirection?: number; alpha?: number } = {}): Pattern[] {
  const pc = conf().patterns;
  const window = cfg.window ?? pc.window, minCostly = cfg.minCostly ?? pc.minCostly, minDirection = cfg.minDirection ?? pc.minDirection, alpha = cfg.alpha ?? conf().leaks.alpha;
  const ds = decisions.filter(scored);
  const out: Pattern[] = [];
  // 1. frequency leaks (binomial, from grading)
  for (const l of detectLeaks(ds, cfg.leaks ?? conf().leaks)) {
    out.push({
      id: `freq|${l.concept}|${l.familyKey}|${l.group}`, kind: 'frequency', concept: l.concept, familyKey: l.familyKey, strength: 1 - l.pValue,
      message: `Over your last ${l.n} ${familyText(l.familyKey)} (${name(l.concept)}), you ${l.group === 'fold' ? 'folded' : l.group === 'passive' ? 'checked or called' : 'bet or raised'} ${Math.round(l.playerRate * 100)}%; the solver does ~${Math.round(l.solverRate * 100)}%.`,
    });
  }
  // 2. repeated costly misses: ≥ 3 moderate-or-worse in one bucket within the last 50 decisions
  const recent = ds.slice(-window), buckets = new Map<string, DecisionRecord[]>();
  for (const d of recent) {
    if (!isMissGrade(d.grade!) || severity(d.grade as Grade) < severity('moderate')) continue;
    const k = leakBucket(d);
    if (!k) continue;
    const l = buckets.get(k); if (l) l.push(d); else buckets.set(k, [d]);
  }
  for (const [familyKey, list] of buckets) {
    if (list.length < minCostly) continue;
    const concept = bucketConcept(list);
    const pf = list[0].scenario.kind === 'pushfold';
    const lost = list.reduce((s, d) => s + (d.evLossBb ?? 0), 0);
    out.push({
      id: `costly|${familyKey}`, kind: 'costly', concept, familyKey, strength: list.length / window,
      message: `${list.length} costly mistakes in ${familyText(familyKey)} (${name(concept)}) in your last ${recent.length} hands, ${pf ? `${lost.toFixed(2)}% of the prize pool` : `${lost.toFixed(2)} bb`} lost in total.`,
    });
  }
  // 3. systematic direction across a concept pair (sign test over misses tagged with either side)
  for (const [a, b, ta, tb] of DIRECTIONS) {
    let na = 0, nb = 0;
    for (const d of ds) {
      if (!isMissGrade(d.grade!)) continue;
      const ids = d.concepts.map((t) => t.id);
      if (ids.includes(a)) na++; else if (ids.includes(b)) nb++;
    }
    const n = na + nb;
    if (n < minDirection) continue;
    const p = binomialTwoSided(na, n, 0.5);
    if (p >= alpha) continue;
    const more = na > nb ? [a, ta, na] as const : [b, tb, nb] as const;
    out.push({ id: `dir|${a}|${b}`, kind: 'direction', concept: more[0], strength: 1 - p,
      message: `You tend to ${more[1]}: ${more[2]} of your last ${n} mistakes in these spots went that way (${name(more[0])}).` });
  }
  return out.sort((x, y) => y.strength - x.strength);
}

/**
 * The pattern to show after the current answer: one related to this decision's concepts if any,
 * not shown in the last `gap` decisions. `shown` maps pattern id → decision count when last shown.
 */
export function nextPattern(patterns: Pattern[], d: DecisionRecord, shown: Record<string, number>, decisionCount: number, gap = conf().patterns.showEvery): Pattern | null {
  const tags = new Set(d.concepts.map((t) => t.id));
  const fresh = patterns.filter((p) => decisionCount - (shown[p.id] ?? -Infinity) >= gap);
  return fresh.find((p) => tags.has(p.concept)) ?? null;
}
