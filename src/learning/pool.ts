// Spot buckets and client-only comparison against a reference (issue #6). Pure; nothing here sends
// data anywhere. Aggregates hold counts only: no hands, ids, times or names.
import type { DecisionRecord } from './types';

export type PotType = 'SRP' | '3BP' | '4BP+' | 'ICM';
export type NodeType = 'open' | 'vs-open' | 'push' | 'call' | 'overcall' | 'first-in' | 'facing-bet' | 'facing-raise';
export interface Bucket { position: string; potType: PotType; street: string; node: NodeType }

const AGG = new Set(['bet', 'raise', 'allin']);
const scored = (d: DecisionRecord) => !d.migrated && !d.worked && d.source === 'training' && !!d.grade && d.grade !== 'unscorable' && d.chosen >= 0 && d.actions.length > 0;

/** Pot type from stack-to-pot ratio at the start of the hand (same thresholds as the trainer). */
export function potTypeOf(d: DecisionRecord): PotType {
  if (d.scenario.kind === 'pushfold') return 'ICM';
  if (d.scenario.kind === 'preflop') return 'SRP'; // chart spots: unopened or facing a single raise
  const spr = d.spot.potBb > 0 ? d.spot.effStackBb / d.spot.potBb : 99;
  return spr > 8 ? 'SRP' : spr > 2.5 ? '3BP' : '4BP+';
}

/** Standard bucket for a decision: position × pot type × street × node type. Null for range drills. */
export function bucketOf(d: DecisionRecord): Bucket | null {
  const k = d.scenario.kind;
  if (k === 'range' || k === 'frequency') return null;
  let node: NodeType;
  if (k === 'preflop') node = d.spot.spotId?.startsWith('rfi-') ? 'open' : 'vs-open';
  else if (k === 'pushfold') node = d.spot.icm?.node === 'bbOvercall' ? 'overcall' : /Push$/.test(d.spot.icm?.node ?? '') ? 'push' : 'call';
  else {
    const raises = d.spot.line.filter((l) => /\b(Raise|All-in)\b/.test(l)).length;
    node = d.spot.facingBb > 0 ? (raises > 0 ? 'facing-raise' : 'facing-bet') : 'first-in';
  }
  return { position: d.spot.heroPos || '?', potType: potTypeOf(d), street: d.spot.street, node };
}
export const bucketKey = (b: Bucket) => `${b.position}|${b.potType}|${b.street}|${b.node}`;
export const bucketLabel = (key: string) => { const [p, t, s, n] = key.split('|'); return `${p} · ${t} · ${s} · ${n.replace('-', ' ')}`; };

// ------------------------------------------------------------------ action-frequency stats

export type StatId = 'cbet' | 'foldToCbet' | 'checkRaise' | 'raiseFirstIn' | 'defendVsOpen' | 'pushFreq' | 'callShove';
export const STAT_LABEL: Record<StatId, string> = {
  cbet: 'Flop bet when checked to (c-bet)', foldToCbet: 'Fold to flop bet', checkRaise: 'Check-raise', raiseFirstIn: 'Open raise (preflop)',
  defendVsOpen: 'Defend vs open (preflop)', pushFreq: 'Shove (push/fold)', callShove: 'Call a shove (push/fold)',
};

const isFlopFirstBet = (d: DecisionRecord) => d.spot.street === 'flop' && d.spot.facingBb > 0 && d.spot.line.filter((l) => /\b(Bet|Raise|All-in)\b/.test(l)).length === 1;
/**
 * The stats a decision counts toward, each with its "yes" action group (one decision can feed
 * several, e.g. facing a flop bet after checking is both a fold-to-c-bet and a check-raise chance).
 * - c-bet: flop, not facing a bet, only checks before → yes = bet
 * - fold to c-bet: flop, facing the first bet of the street → yes = fold
 * - check-raise: facing a bet after the hero checked on this street → yes = raise
 */
export function statsOf(d: DecisionRecord): { id: StatId; yes: (kind: string) => boolean }[] {
  const k = d.scenario.kind, s = d.spot;
  if (k === 'preflop') return [s.spotId?.startsWith('rfi-') ? { id: 'raiseFirstIn', yes: (x) => x !== 'fold' } : { id: 'defendVsOpen', yes: (x) => x !== 'fold' }];
  if (k === 'pushfold') return [/Push$/.test(s.icm?.node ?? '') ? { id: 'pushFreq', yes: (x) => x !== 'fold' } : { id: 'callShove', yes: (x) => x !== 'fold' }];
  if (k !== 'postflop') return [];
  const streetLine = s.line.slice(s.line.map((l) => /^(Flop|Turn|River) /.test(l)).lastIndexOf(true) + 1);
  const out: { id: StatId; yes: (kind: string) => boolean }[] = [];
  if (s.facingBb > 0) {
    if (isFlopFirstBet(d)) out.push({ id: 'foldToCbet', yes: (x) => x === 'fold' });
    if (streetLine.some((l) => l.startsWith(`${s.heroPos} Check`))) out.push({ id: 'checkRaise', yes: (x) => AGG.has(x) });
  } else if (s.street === 'flop' && streetLine.every((l) => /\bCheck\b/.test(l))) out.push({ id: 'cbet', yes: (x) => AGG.has(x) });
  return out;
}

// ------------------------------------------------------------------ aggregates

/** Counts per bucket and stat. Solver columns hold the GTO frequency summed over the same decisions. */
export interface BucketAgg { n: number; correct: number; lossSum: number; lossN: number }
export interface StatAgg { n: number; yes: number; solverYes: number }
export interface PoolAggregate {
  format: 'opengecko-stats'; version: 1;
  /** Free-text label chosen by whoever exported it (default "Anonymous"). */
  label: string;
  players: number;
  decisions: number;
  buckets: Record<string, BucketAgg>;
  stats: Partial<Record<StatId, StatAgg>>;
}

/** The player's anonymous aggregate (counts only). */
export function aggregate(decisions: DecisionRecord[], label = 'Anonymous'): PoolAggregate {
  const out: PoolAggregate = { format: 'opengecko-stats', version: 1, label, players: 1, decisions: 0, buckets: {}, stats: {} };
  for (const d of decisions) {
    if (!scored(d)) continue;
    const b = bucketOf(d);
    if (!b) continue;
    out.decisions++;
    const k = bucketKey(b), a = (out.buckets[k] ??= { n: 0, correct: 0, lossSum: 0, lossN: 0 });
    a.n++;
    if (d.grade === 'optimal' || d.grade === 'acceptable') a.correct++;
    if (d.evLossNorm !== null && !d.evApprox) { a.lossSum += d.evLossNorm; a.lossN++; }
    for (const st of statsOf(d)) {
      const s = (out.stats[st.id] ??= { n: 0, yes: 0, solverYes: 0 });
      s.n++;
      if (st.yes(d.actions[d.chosen].kind)) s.yes++;
      s.solverYes += d.actions.reduce((t, a2) => t + (st.yes(a2.kind) ? a2.freq ?? 0 : 0), 0);
    }
  }
  return out;
}

/** Merges aggregates (a study group's pool). */
export function mergeAggregates(list: PoolAggregate[], label = 'Pool'): PoolAggregate {
  const out: PoolAggregate = { format: 'opengecko-stats', version: 1, label, players: 0, decisions: 0, buckets: {}, stats: {} };
  for (const p of list) {
    out.players += p.players; out.decisions += p.decisions;
    for (const [k, a] of Object.entries(p.buckets)) {
      const o = (out.buckets[k] ??= { n: 0, correct: 0, lossSum: 0, lossN: 0 });
      o.n += a.n; o.correct += a.correct; o.lossSum += a.lossSum; o.lossN += a.lossN;
    }
    for (const [k, s] of Object.entries(p.stats) as [StatId, StatAgg][]) {
      const o = (out.stats[k] ??= { n: 0, yes: 0, solverYes: 0 });
      o.n += s.n; o.yes += s.yes; o.solverYes += s.solverYes;
    }
  }
  return out;
}

const nonNegInt = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
/** Validates an imported stats file; throws a readable error. Unknown keys are dropped. */
export function parseAggregate(text: string): PoolAggregate {
  let j: unknown;
  try { j = JSON.parse(text); } catch { throw new Error('Not a JSON file'); }
  const o = j as Partial<PoolAggregate>;
  if (!o || o.format !== 'opengecko-stats' || o.version !== 1) throw new Error('Not an OpenGecko stats export (format/version)');
  const buckets: Record<string, BucketAgg> = {};
  for (const [k, a] of Object.entries(o.buckets ?? {})) {
    if (k.split('|').length !== 4 || !a || ![a.n, a.correct, a.lossSum, a.lossN].every(nonNegInt) || a.correct > a.n || a.lossN > a.n) throw new Error(`Bad bucket ${k}`);
    buckets[k] = { n: a.n, correct: a.correct, lossSum: a.lossSum, lossN: a.lossN };
  }
  const stats: Partial<Record<StatId, StatAgg>> = {};
  for (const [k, s] of Object.entries(o.stats ?? {})) {
    if (!(k in STAT_LABEL)) continue;
    if (!s || ![s.n, s.yes, s.solverYes].every(nonNegInt) || s.yes > s.n || s.solverYes > s.n + 1e-6) throw new Error(`Bad stat ${k}`);
    stats[k as StatId] = { n: s.n, yes: s.yes, solverYes: s.solverYes };
  }
  return { format: 'opengecko-stats', version: 1, label: typeof o.label === 'string' ? o.label.slice(0, 60) : 'Imported', players: nonNegInt(o.players) ? o.players! : 1,
    decisions: nonNegInt(o.decisions) ? o.decisions! : 0, buckets, stats };
}

/** The solver as a reference: the GTO frequencies of the player's own decisions (accuracy 100%, loss 0). */
export function solverReference(mine: PoolAggregate): PoolAggregate {
  const buckets: Record<string, BucketAgg> = {};
  for (const [k, a] of Object.entries(mine.buckets)) buckets[k] = { n: a.n, correct: a.n, lossSum: 0, lossN: a.lossN };
  const stats: Partial<Record<StatId, StatAgg>> = {};
  for (const [k, s] of Object.entries(mine.stats) as [StatId, StatAgg][]) stats[k] = { n: s.n, yes: s.solverYes, solverYes: s.solverYes };
  return { ...mine, label: 'GTO (solver)', buckets, stats };
}

// ------------------------------------------------------------------ comparison

export interface BucketRow { key: string; label: string; n: number; refN: number; accuracy: number; refAccuracy: number; loss: number | null; refLoss: number | null; dAccuracy: number; dLoss: number | null; z: number; flagged: boolean }
export interface StatRow { id: StatId; label: string; n: number; refN: number; rate: number; refRate: number; solverRate: number; delta: number; z: number; flagged: boolean }

/** Two-proportion z statistic. */
export function zTwoProp(k1: number, n1: number, k2: number, n2: number): number {
  if (!n1 || !n2) return 0;
  const p = (k1 + k2) / (n1 + n2), se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se > 0 ? (k1 / n1 - k2 / n2) / se : 0;
}

/**
 * Per-bucket and per-stat deltas (you − reference). A row is flagged as a big gap when both sides
 * have ≥ `minN` decisions and |z| ≥ `zFlag` (accuracy for buckets, rate for stats). Rows are
 * sorted by the size of the gap weighted by evidence. Against the solver reference, buckets are
 * not flagged (its accuracy is 100% by definition); only action frequencies are.
 */
export function compare(mine: PoolAggregate, ref: PoolAggregate, opts: { minN?: number; zFlag?: number; flagBuckets?: boolean } = {}) {
  const minN = opts.minN ?? 10, zFlag = opts.zFlag ?? 2, flagBuckets = opts.flagBuckets ?? true;
  const buckets: BucketRow[] = Object.entries(mine.buckets).filter(([k]) => ref.buckets[k]).map(([key, a]) => {
    const r = ref.buckets[key];
    const accuracy = a.correct / a.n, refAccuracy = r.correct / r.n;
    const loss = a.lossN ? a.lossSum / a.lossN : null, refLoss = r.lossN ? r.lossSum / r.lossN : null;
    const z = zTwoProp(a.correct, a.n, r.correct, r.n);
    return { key, label: bucketLabel(key), n: a.n, refN: r.n, accuracy, refAccuracy, loss, refLoss, dAccuracy: accuracy - refAccuracy,
      dLoss: loss !== null && refLoss !== null ? loss - refLoss : null, z, flagged: flagBuckets && a.n >= minN && r.n >= minN && Math.abs(z) >= zFlag };
  }).sort((x, y) => Math.abs(y.dAccuracy) * Math.sqrt(Math.min(y.n, y.refN)) - Math.abs(x.dAccuracy) * Math.sqrt(Math.min(x.n, x.refN)));
  const stats: StatRow[] = (Object.entries(mine.stats) as [StatId, StatAgg][]).filter(([k]) => ref.stats[k]).map(([id, s]) => {
    const r = ref.stats[id]!;
    const z = zTwoProp(s.yes, s.n, r.yes, r.n);
    return { id, label: STAT_LABEL[id], n: s.n, refN: r.n, rate: s.yes / s.n, refRate: r.yes / r.n, solverRate: s.solverYes / s.n, delta: s.yes / s.n - r.yes / r.n, z,
      flagged: s.n >= minN && r.n >= minN && Math.abs(z) >= zFlag };
  });
  return { buckets, stats, gaps: [...buckets.filter((b) => b.flagged).map((b) => b.label), ...stats.filter((s) => s.flagged).map((s) => s.label)] };
}
