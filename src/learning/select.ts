// Two-stage weighted scenario selection and training-mode presets (issue #21). Pure: the profile,
// catalog, config and a seeded RNG fully determine a pick. The pick's reason is logged, never shown
// before the answer.
import { CONCEPT_BY_ID } from './concepts';
import { cfg as conf, type Bucket, type BucketWeights, type SelectionConfig } from './config';
import { isMissGrade } from './grading';
import { computeAllMastery, type Mastery } from './mastery';
import type { Leak } from './leaks';
import type { Rng } from './rng';
import { dueItems, overdueRatio } from './scheduler';
import { confidentMiss } from './metacognition';
import type { DecisionRecord, LearningProfile, ScenarioKind, Street, TrainingMode } from './types';

export const BUCKETS: Bucket[] = ['weak', 'partial', 'new', 'mastered', 'challenge'];

/** A kind of decision the trainer can generate, and the concepts it exercises. */
export interface CatalogEntry {
  id: string;
  kind: ScenarioKind;
  format: 'cash' | 'tournament';
  street: Street;
  position?: string;
  concepts: string[];
  /** 0 (easy) … 1 (hard). */
  difficulty: number;
  label: string;
}

/** One past pick (or decision), oldest first. */
export interface PickRecord { concept: string; classId?: string; bucket?: Bucket | 'mode'; key?: string; familyKey?: string; kind?: ScenarioKind; street?: Street; position?: string }

export interface ConceptView {
  mastery: number; confidence: number; seen: number;
  /** Mean normalised loss of recent misses, scaled to 0–1. */
  severity: number;
  /** Smoothed recent miss rate. */
  errorRate: number;
  recentMajor: boolean;
  /** 0 when nothing is due; 0.5–1 for due review items (more overdue → higher). */
  overdue: number;
  dueFamily?: string;
}

export interface SelectState {
  mode: TrainingMode;
  format?: 'cash' | 'tournament' | 'any';
  kind?: ScenarioKind | 'any';
  focusConcept?: string;
  concepts: Map<string, ConceptView>;
  history: PickRecord[];
  weights?: BucketWeights;
  challengeLevel?: number;
  /** Review Mistakes mode: past misses to practise, most urgent first. */
  reviewTargets?: { concept: string; familyKey: string }[];
}

export interface Candidate { concept: string; bucket: Bucket; priority: number; terms: Record<string, number> }

export interface Pick {
  concept: string;
  entry: CatalogEntry;
  bucket: Bucket | 'mode';
  reason: string;
  /** Exact scenario keys / families the generator must avoid. */
  avoidKeys: string[];
  avoidFamilies: string[];
  /** Serve this family when possible (due reviews, Review Mistakes). */
  targetFamily?: string;
  debug: { weights: Partial<Record<Bucket, number>>; candidates: Candidate[] };
}

const NEUTRAL: ConceptView = { mastery: 50, confidence: 0, seen: 0, severity: 0, errorRate: 0.5, recentMajor: false, overdue: 0 };

/** The bucket a concept naturally belongs to. */
export function bucketOf(v: ConceptView, cfg: SelectionConfig = conf().selection): Exclude<Bucket, 'challenge'> {
  if (v.seen === 0) return 'new';
  if (v.recentMajor || (v.mastery <= cfg.weakMastery && v.confidence >= cfg.newConfidence)) return 'weak';
  if (v.confidence < cfg.newConfidence) return 'new';
  return v.mastery > cfg.masteredAbove ? 'mastered' : 'partial';
}

export function priorityOf(concept: string, v: ConceptView, cfg: SelectionConfig = conf().selection) {
  const w = cfg.priority;
  const terms = {
    severity: v.severity, errorRate: v.errorRate, mastery: 1 - v.mastery / 100, overdue: v.overdue,
    importance: CONCEPT_BY_ID.get(concept)?.importance ?? 0.5, novelty: 1 / (1 + v.seen),
  };
  const priority = w.severity * terms.severity + w.errorRate * terms.errorRate + w.mastery * terms.mastery + w.overdue * terms.overdue
    + w.importance * terms.importance + w.novelty * terms.novelty;
  return { priority, terms };
}

function softmaxPick<T>(items: T[], score: (x: T) => number, temperature: number, rng: Rng): T {
  const s = items.map(score), m = Math.max(...s);
  const w = s.map((x) => Math.exp((x - m) / temperature));
  let r = rng() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < items.length; i++) { r -= w[i]; if (r <= 0) return items[i]; }
  return items[items.length - 1];
}
const uniform = <T>(items: T[], rng: Rng) => items[Math.floor(rng() * items.length)];

/** Concepts excluded by the share and run caps. */
export function cappedConcepts(history: PickRecord[], cfg: SelectionConfig = conf().selection): Set<string> {
  const out = new Set<string>();
  const win = history.slice(-(cfg.window - 1)), counts = new Map<string, number>();
  for (const h of win) counts.set(h.concept, (counts.get(h.concept) ?? 0) + 1);
  const maxCount = Math.floor(cfg.maxConceptShare * cfg.window);
  for (const [c, n] of counts) if (n >= maxCount) out.add(c);
  const run = history.slice(-cfg.maxRun);
  if (run.length === cfg.maxRun && run.every((h) => h.concept === run[0].concept)) out.add(run[0].concept);
  return out;
}

/** Picks since each concept was last served (history length if never). */
function distances(history: PickRecord[]) {
  const d = new Map<string, number>();
  for (let i = history.length - 1; i >= 0; i--) if (!d.has(history[i].concept)) d.set(history[i].concept, history.length - 1 - i);
  return d;
}

export function pick(state: SelectState, catalog: CatalogEntry[], cfg: SelectionConfig = conf().selection, rng: Rng): Pick | null {
  const entries = catalog.filter((e) => (!state.format || state.format === 'any' || e.format === state.format) && (!state.kind || state.kind === 'any' || e.kind === state.kind));
  if (!entries.length) return null;
  const view = (c: string) => state.concepts.get(c) ?? NEUTRAL;
  const h = state.history;
  const avoidKeys = h.slice(-(cfg.noRepeatKey - 1)).map((x) => x.key).filter((x): x is string => !!x);
  const avoidFamilies = h.slice(-(cfg.noRepeatFamily - 1)).map((x) => x.familyKey).filter((x): x is string => !!x);
  const result = (concept: string, entry: CatalogEntry, bucket: Pick['bucket'], reason: string, extra: Partial<Pick> = {}): Pick => ({
    concept, entry, bucket, reason, avoidKeys, avoidFamilies, debug: { weights: {}, candidates: [] }, ...extra,
  });
  const chooseEntry = (concept: string, pool = entries) => chooseClass(pool.filter((e) => e.concepts.includes(concept)), h, cfg, rng);

  switch (state.mode) {
    case 'random': {
      const e = uniform(entries, rng);
      return result(uniform(e.concepts, rng), e, 'mode', 'random mode: uniform');
    }
    case 'assessment': {
      // stratified across scenario kinds, no adaptive weighting (held-out sets come with #23)
      const kinds = [...new Set(entries.map((e) => e.kind))];
      const seen = (k: ScenarioKind) => h.filter((x) => x.kind === k).length;
      const least = Math.min(...kinds.map(seen));
      const e = uniform(entries.filter((x) => seen(x.kind) === least), rng);
      return result(uniform(e.concepts, rng), e, 'mode', `assessment: stratified (${e.kind})`);
    }
    case 'review': {
      for (const t of state.reviewTargets ?? []) {
        const kind = t.familyKey.split(':')[0];
        const e = chooseEntry(t.concept, entries.filter((x) => x.kind === kind));
        if (e) return result(t.concept, e, 'mode', `review: ${t.concept} in ${t.familyKey}`, { targetFamily: t.familyKey, avoidKeys: [], avoidFamilies: [] });
      }
      return pick({ ...state, mode: 'adaptive' }, catalog, cfg, rng);
    }
    case 'concept': {
      const c = state.focusConcept;
      const pool = entries.filter((e) => c && e.concepts.includes(c));
      if (!c || !pool.length) return null;
      const last = h[h.length - 1]?.classId;
      const fresh = pool.filter((e) => e.id !== last);
      const e = chooseClass(fresh.length ? fresh : pool, h, cfg, rng)!;
      return result(c, e, 'mode', `concept mode: ${c}`, { targetFamily: view(c).overdue > 0 ? view(c).dueFamily : undefined });
    }
    case 'challenge': {
      const level = state.challengeLevel ?? 0.5;
      const hard = entries.filter((e) => e.difficulty >= level);
      const pool = hard.length ? hard : entries.filter((e) => e.difficulty === Math.max(...entries.map((x) => x.difficulty)));
      const e = softmaxPick(pool, (x) => x.difficulty, cfg.temperature / 2, rng);
      const capped = cappedConcepts(h, cfg);
      const cs = e.concepts.filter((c) => !capped.has(c));
      return result(uniform(cs.length ? cs : e.concepts, rng), e, 'challenge', `challenge: difficulty ${e.difficulty.toFixed(2)} ≥ level ${level.toFixed(2)}`);
    }
    default: break;
  }

  // ---- adaptive / weakness
  const weakness = state.mode === 'weakness';
  const base = weakness ? { weak: 0.7, partial: 0.3, new: 0, mastered: 0, challenge: 0 } : state.weights ?? cfg.buckets;
  const all = [...new Set(entries.flatMap((e) => e.concepts))].sort();
  const capped = cappedConcepts(h, cfg);
  let open = all.filter((c) => !capped.has(c));
  if (!open.length) open = all;

  // starvation: a concept unseen for `starveAfter − 1` picks is served now
  const dist = distances(h);
  const starved = open.map((c) => [c, dist.get(c) ?? h.length] as const).filter(([, d]) => d >= cfg.starveAfter - 1);
  if (starved.length) {
    const most = Math.max(...starved.map(([, d]) => d));
    const c = uniform(starved.filter(([, d]) => d === most).map(([x]) => x), rng);
    const e = chooseEntry(c)!;
    return result(c, e, bucketOf(view(c), cfg), `starvation: ${c} unseen for ${most} picks`);
  }

  // stage 1: bucket draw, empty buckets pass their weight on; nudged toward the configured mix
  const members: Record<Bucket, string[]> = { weak: [], partial: [], new: [], mastered: [], challenge: [] };
  for (const c of open) members[bucketOf(view(c), cfg)].push(c);
  const level = state.challengeLevel ?? Math.max(0.5, mean(open.map((c) => view(c).mastery)) / 100);
  // challenge: concepts the player has some footing in, with classes at or above their level
  members.challenge = open.filter((c) => view(c).seen > 0 && view(c).confidence >= cfg.newConfidence && view(c).mastery > cfg.weakMastery
    && entries.some((e) => e.concepts.includes(c) && e.difficulty >= level));
  const recent = h.slice(-200).filter((x) => x.bucket && x.bucket !== 'mode');
  const weights: Partial<Record<Bucket, number>> = {};
  for (const b of BUCKETS) {
    if (!members[b].length || !base[b]) continue;
    const realized = recent.length ? recent.filter((x) => x.bucket === b).length / recent.length : base[b];
    weights[b] = base[b] * Math.exp(cfg.mixCorrection * (base[b] - realized));
  }
  const live = BUCKETS.filter((b) => weights[b]);
  if (!live.length) { // e.g. weakness mode with nothing weak or partial yet
    const c = uniform(open, rng);
    return result(c, chooseEntry(c)!, bucketOf(view(c), cfg), 'fallback: no bucket has candidates');
  }
  let r = rng() * live.reduce((a, b) => a + weights[b]!, 0);
  let bucket = live[live.length - 1];
  for (const b of live) { r -= weights[b]!; if (r <= 0) { bucket = b; break; } }

  // stage 2: concept by softmax over priority (+ coverage bonus), then a class within it
  const covered = coverage(h.slice(-cfg.window));
  const candidates: Candidate[] = members[bucket].map((c) => {
    const v = view(c);
    const pr = priorityOf(c, v, cfg);
    let priority = pr.priority, terms: Record<string, number> = pr.terms;
    if (weakness) { priority = (1 - v.mastery / 100) * (0.5 + v.severity); terms = { ...terms, weakness: priority }; }
    if (bucket === 'challenge') { const d = Math.max(...entries.filter((e) => e.concepts.includes(c)).map((e) => e.difficulty)); priority += d; terms = { ...terms, difficulty: d }; }
    const bonus = entries.some((e) => e.concepts.includes(c) && deficit(e, covered)) ? cfg.coverageBonus : 0;
    return { concept: c, bucket, priority: priority + bonus, terms: { ...terms, coverage: bonus } };
  }).sort((a, b) => b.priority - a.priority);
  const chosen = softmaxPick(candidates, (x) => x.priority, cfg.temperature, rng);
  const pool = bucket === 'challenge' ? entries.filter((e) => e.difficulty >= level) : entries;
  const e = chooseEntry(chosen.concept, pool) ?? chooseEntry(chosen.concept)!;
  const v = view(chosen.concept);
  return result(chosen.concept, e, bucket, `${bucket}: ${chosen.concept} (priority ${chosen.priority.toFixed(2)})`, {
    targetFamily: v.overdue > 0 ? v.dueFamily : undefined, debug: { weights, candidates: candidates.slice(0, 10) },
  });
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function coverage(h: PickRecord[]) {
  return { streets: new Set(h.map((x) => x.street)), positions: new Set(h.map((x) => x.position)), kinds: new Set(h.map((x) => x.kind)) };
}
const deficit = (e: CatalogEntry, c: ReturnType<typeof coverage>) => !c.kinds.has(e.kind) || !c.streets.has(e.street) || (!!e.position && !c.positions.has(e.position));

/** A class among `pool`: uniform, with a bonus for streets/positions/kinds missing from the window and against the last class. */
function chooseClass(pool: CatalogEntry[], h: PickRecord[], cfg: SelectionConfig, rng: Rng): CatalogEntry | null {
  if (!pool.length) return null;
  const covered = coverage(h.slice(-cfg.window));
  const last = h[h.length - 1]?.classId;
  return softmaxPick(pool, (e) => (deficit(e, covered) ? cfg.coverageBonus : 0) - (e.id === last ? cfg.coverageBonus : 0), cfg.temperature, rng);
}

/** Challenge difficulty level: starts at 0.5 and steps up 0.1 after every 3 good answers in a row in challenge mode. */
export function challengeLevel(decisions: DecisionRecord[], start = conf().difficulty.challengeStart, step = conf().difficulty.challengeStep, after = conf().difficulty.challengeStepAfter): number {
  let streak = 0;
  for (let i = decisions.length - 1; i >= 0; i--) {
    const d = decisions[i];
    if (d.mode !== 'challenge') continue;
    if (d.grade === 'optimal' || d.grade === 'acceptable') streak++; else break;
  }
  return Math.min(1, start + step * Math.floor(streak / after));
}

/**
 * Slowly adapts the bucket weights between sessions (EMA): high mean mastery shifts 10 points from
 * Weak to Challenge and New; a session error rate above 40% shifts 10 points from Challenge and New to Partial.
 */
export function adaptWeights(current: BucketWeights, stats: { meanMastery: number; errorRate: number }, cfg: SelectionConfig = conf().selection): BucketWeights {
  const target = { ...cfg.buckets };
  if (stats.meanMastery > 70) {
    const m = Math.min(0.1, target.weak);
    target.weak -= m; target.challenge += m / 2; target.new += m / 2;
  }
  if (stats.errorRate > 0.4) {
    const fromC = Math.min(0.05, target.challenge), fromN = Math.min(0.05, target.new);
    target.challenge -= fromC; target.new -= fromN; target.partial += fromC + fromN;
  }
  const next = {} as BucketWeights;
  for (const b of BUCKETS) next[b] = current[b] + cfg.adaptRate * (target[b] - current[b]);
  const sum = BUCKETS.reduce((a, b) => a + next[b], 0);
  for (const b of BUCKETS) next[b] = +(next[b] / sum).toFixed(4);
  return next;
}

/** Per-concept views (mastery, recent errors, due reviews) from a profile. */
export function conceptViews(p: LearningProfile, now: number, cfg: SelectionConfig = conf().selection, leaks?: Leak[]): Map<string, ConceptView> {
  const mastery: Map<string, Mastery> = computeAllMastery(p.decisions, { now, leaks });
  const byConcept = new Map<string, DecisionRecord[]>();
  for (const d of p.decisions) {
    if (!d.grade || d.grade === 'unscorable' || d.source === 'assessment') continue; // unseen-spot answers stay out of bucket stats
    for (const t of d.concepts) { const l = byConcept.get(t.id); if (l) l.push(d); else byConcept.set(t.id, [d]); }
  }
  const clock = { now, hand: p.handClock ?? 0 };
  const due = dueItems(p, now);
  const out = new Map<string, ConceptView>();
  for (const [c, m] of mastery) {
    const all = byConcept.get(c) ?? [], recent = all.slice(-cfg.recent);
    const misses = recent.filter((d) => isMissGrade(d.grade!));
    const item = due.find((it) => it.concept === c);
    out.set(c, {
      mastery: m.score, confidence: m.confidence, seen: all.length,
      // confident misses ("Certain" but wrong) weigh 1.5× — misconceptions are worth fixing first
      severity: misses.length ? mean(misses.map((d) => Math.min(1, ((d.evLossNorm ?? 0.06) / 0.12) * (confidentMiss(d) ? 1.5 : 1)))) : 0,
      errorRate: (misses.length + 1) / (recent.length + 2),
      recentMajor: recent.slice(-5).some((d) => d.grade === 'major' || d.grade === 'critical'),
      overdue: item ? 0.5 + 0.5 * Math.min(1, Math.max(0, overdueRatio(item, clock) - 1)) : 0,
      ...(item ? { dueFamily: item.familyKey } : {}),
    });
  }
  return out;
}

/** Pick history from stored decisions (selection metadata when present, else the primary concept). */
export function historyOf(decisions: DecisionRecord[], n = 200): PickRecord[] {
  return decisions.filter((d) => !d.migrated && d.source !== 'assessment').slice(-n).map((d) => ({
    concept: d.selection?.concept ?? d.concepts.find((t) => t.primary)?.id ?? '',
    classId: d.selection?.classId, bucket: d.selection?.bucket, key: d.scenario.key, familyKey: d.scenario.familyKey,
    kind: d.scenario.kind, street: d.spot.street, position: d.spot.heroPos,
  }));
}

/** Review Mistakes targets: scheduled items (due first, then most lapsed), as concept + family. */
export function reviewTargets(p: LearningProfile, now: number) {
  const due = new Set(dueItems(p, now).map((it) => it.key));
  return (p.schedule ?? []).slice().sort((a, b) => Number(due.has(b.key)) - Number(due.has(a.key)) || b.lapses - a.lapses || (a.lastQuality ?? 0) - (b.lastQuality ?? 0))
    .map((it) => ({ concept: it.concept, familyKey: it.familyKey }));
}
