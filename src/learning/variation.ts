// Solver-validated scenario variations and contrast pairs (issue #22). Pure: RNG injected, no DOM.
// A variation is used only when its concept predicate holds on the solver/chart output.
import { CLASS_COMBOS, NUM_COMBOS, classOfCombo, className, COMBO_C1, COMBO_C2 } from '../engine/cards';
import { resolveSpot, type ChartSpot } from '../data/charts';
import { DEFAULTS, type VariationConfig, type VariationKind } from './config';
import { boardTexture, stackBand, textureCode } from './features';
import type { Rng } from './rng';
import { allowedFor } from './assessment';

// ------------------------------------------------------------------ variation kind

/**
 * Samples a variation kind for a review pick. Exact repeats only in Review Mistakes mode or the
 * first review after a critical miss; contrast pairs only right after a normal (near/concept) variation.
 */
export function sampleKind(rng: Rng, opts: { allowExact: boolean; lastKind?: VariationKind | null }, cfg: VariationConfig = DEFAULTS.variation): VariationKind {
  const allowed = (Object.keys(cfg.shares) as VariationKind[]).filter((k) =>
    cfg.shares[k] > 0 && (k !== 'exact' || opts.allowExact) && (k !== 'contrast' || opts.lastKind === 'near' || opts.lastKind === 'concept'));
  const total = allowed.reduce((a, k) => a + cfg.shares[k], 0);
  let r = rng() * total;
  for (const k of allowed) { r -= cfg.shares[k]; if (r <= 0) return k; }
  return allowed[allowed.length - 1] ?? 'near';
}

// ------------------------------------------------------------------ concept predicates

/** What predicates see: solver/chart output for the hero's combo before the answer. */
export interface PredicateInput {
  kind: 'preflop' | 'postflop' | 'pushfold';
  actions: { kind: string; freq: number }[];
  facing?: boolean;
  spr?: number | null;
  /** Combo frequency minus same-class average, per action (blockers). */
  comboVsClass?: number[] | null;
  icm?: { icmFreq: number; chipFreq: number };
  spotId?: string;
  heroPos?: string;
}
export interface PredicateResult { ok: boolean; evidence: string }

const pct = (x: number) => `${Math.round(x * 100)}%`;
const fold = (i: PredicateInput) => i.actions.filter((a) => a.kind === 'fold').reduce((s, a) => s + a.freq, 0);
const agg = (i: PredicateInput) => i.actions.filter((a) => a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin').reduce((s, a) => s + a.freq, 0);

const PREDICATES: Record<string, (i: PredicateInput) => PredicateResult> = {
  'post.blockers': (i) => {
    const g = i.comboVsClass ? Math.max(0, ...i.comboVsClass.map(Math.abs)) : 0;
    return { ok: g >= 0.25, evidence: `combo differs from its class by ${pct(g)}` };
  },
  'post.overcall': (i) => ({ ok: !!i.facing && fold(i) >= 0.6, evidence: `solver folds ${pct(fold(i))}` }),
  'post.overfold': (i) => ({ ok: !!i.facing && 1 - fold(i) >= 0.6, evidence: `solver continues ${pct(1 - fold(i))}` }),
  'post.pot_odds': (i) => ({ ok: !!i.facing, evidence: i.facing ? 'facing a bet' : 'not facing a bet' }),
  'post.spr': (i) => ({ ok: i.spr != null && i.spr <= 2.5, evidence: `SPR ${i.spr?.toFixed(1) ?? '?'}` }),
  'post.cbet': (i) => ({ ok: !i.facing, evidence: i.facing ? 'facing a bet' : 'checked to hero' }),
  'post.value_bet': (i) => ({ ok: !i.facing && agg(i) >= 0.6, evidence: `solver bets ${pct(agg(i))}` }),
  'post.underbluff': (i) => ({ ok: !i.facing && agg(i) >= 0.6, evidence: `solver bets ${pct(agg(i))}` }),
  'post.overbluff': (i) => ({ ok: !i.facing && agg(i) <= 0.4, evidence: `solver checks ${pct(1 - agg(i))}` }),
  'post.bet_sizing': (i) => ({ ok: i.actions.filter((a) => a.kind === 'bet' || a.kind === 'raise').length >= 2 && agg(i) >= 0.3, evidence: `${pct(agg(i))} aggression across sizes` }),
  'icm.call': (i) => ({ ok: !!i.icm, evidence: i.icm ? `ICM ${pct(i.icm.icmFreq)} vs chip EV ${pct(i.icm.chipFreq)}` : 'no ICM data' }),
  'icm.risk_premium': (i) => {
    const d = i.icm ? Math.abs(i.icm.icmFreq - i.icm.chipFreq) : 0;
    return { ok: d >= 0.5, evidence: `ICM and chip EV disagree by ${pct(d)}` };
  },
  'icm.overcall': (i) => ({ ok: !!i.icm, evidence: 'overcall node' }),
  'icm.push': (i) => ({ ok: !!i.icm, evidence: 'shove node' }),
  'pf.blind_defense': (i) => ({ ok: i.heroPos === 'BB' || i.heroPos === 'SB', evidence: `hero in the ${i.heroPos}` }),
  'pf.open_range': (i) => ({ ok: !!i.spotId?.startsWith('rfi-'), evidence: `spot ${i.spotId}` }),
  'pf.position': (i) => ({ ok: !!i.spotId?.startsWith('rfi-'), evidence: `spot ${i.spotId}` }),
  'pf.3bet': (i) => ({ ok: !!i.spotId?.includes('-vs-'), evidence: `spot ${i.spotId}` }),
  'pf.call_vs_open': (i) => ({ ok: !!i.spotId?.includes('-vs-'), evidence: `spot ${i.spotId}` }),
};

/** Does the scenario still test `concept`? Concepts without a predicate hold by default. */
export function holds(concept: string, input: PredicateInput, cfg: VariationConfig = DEFAULTS.variation): PredicateResult {
  if (input.kind === 'postflop' && input.spr != null && input.spr < cfg.minSpr) return { ok: false, evidence: `SPR ${input.spr.toFixed(2)} below ${cfg.minSpr}` };
  const p = PREDICATES[concept];
  return p ? p(input) : { ok: true, evidence: 'no predicate for this concept' };
}
export const hasPredicate = (concept: string) => concept in PREDICATES;

/** The action the solver/chart plays most: the "correct action class" contrast pairs must change. */
export function correctAction(actions: { kind: string; freq: number }[]): string {
  let best = actions[0];
  for (const a of actions) if (a.freq > best.freq) best = a;
  return best.kind === 'bet' || best.kind === 'allin' ? 'raise' : best.kind === 'check' ? 'call' : best.kind;
}

/** Generate → validate → retry, falling back after `maxTries`. */
export function generateValidated<T>(make: (attempt: number) => T | null, validate: (x: T) => PredicateResult, cfg: VariationConfig = DEFAULTS.variation):
  { value: T; evidence: string; attempts: number } | { value: null; attempts: number; rejected: string[] } {
  const rejected: string[] = [];
  for (let i = 0; i < cfg.maxTries; i++) {
    const x = make(i);
    if (x === null) { rejected.push('no candidate'); continue; }
    const v = validate(x);
    if (v.ok) return { value: x, evidence: v.evidence, attempts: i + 1 };
    rejected.push(v.evidence);
  }
  return { value: null, attempts: cfg.maxTries, rejected };
}

// ------------------------------------------------------------------ preflop

export interface PreflopScenario { spotId: string; combo: number; handClass: string; key: string; familyKey: string; correct: string }

const classIndex = (combo: number) => { const [r, c] = classOfCombo(combo); return r * 13 + c; };
const classType = (i: number) => { const r = Math.floor(i / 13), c = i % 13; return r === c ? 'pair' : r < c ? 'suited' : 'offsuit'; };
/** Classes next to `i` on the 13×13 grid with the same type (pair / suited / offsuit). */
export function neighbourClasses(i: number, radius = 1): number[] {
  const r = Math.floor(i / 13), c = i % 13, out: number[] = [];
  for (let dr = -radius; dr <= radius; dr++) for (let dc = -radius; dc <= radius; dc++) {
    const rr = r + dr, cc = c + dc;
    if ((dr || dc) && rr >= 0 && rr < 13 && cc >= 0 && cc < 13 && classType(rr * 13 + cc) === classType(i)) out.push(rr * 13 + cc);
  }
  return out;
}

export function preflopScenario(spot: ChartSpot, combo: number, resolved = resolveSpot(spot)): PreflopScenario {
  const [r, c] = classOfCombo(combo);
  const cls = className(r, c);
  return { spotId: spot.id, combo, handClass: cls, key: `${spot.id}:${combo}`, familyKey: `preflop:${spot.id}:${cls}`, correct: correctAction(chartActions(spot, combo, resolved)) };
}

export function chartActions(spot: ChartSpot, combo: number, resolved = resolveSpot(spot)) {
  return [...spot.actions.map((_, i) => ({ kind: i === 0 ? 'raise' : 'call', freq: resolved.actions[i][combo] })), { kind: 'fold', freq: resolved.fold[combo] }];
}

/** Spots that test the same concept as `spot` (other positions of the same spot type). */
function relatedSpots(spot: ChartSpot, charts: ChartSpot[]) {
  const rfi = spot.id.startsWith('rfi-');
  return charts.filter((s) => s.id !== spot.id && (rfi ? s.id.startsWith('rfi-') : !s.id.startsWith('rfi-') && (s.hero === spot.hero || s.villain === spot.villain)));
}

const pickOne = <T>(xs: T[], rng: Rng): T | null => (xs.length ? xs[Math.floor(rng() * xs.length)] : null);
const comboOf = (cls: number, rng: Rng) => pickOne(CLASS_COMBOS[cls], rng)!;

/**
 * Generates a preflop variation of `orig` for `concept`:
 * - near: same spot, same or neighbouring hand class, same correct action, new combo;
 * - concept: a related spot (same spot type), same hand class; the concept predicate must hold;
 * - contrast: same spot (or a related one) with a neighbouring class whose correct action differs;
 * - exact: the original scenario.
 */
export function preflopVariation(orig: PreflopScenario, kind: VariationKind, concept: string, charts: ChartSpot[], rng: Rng, cfg: VariationConfig = DEFAULTS.variation, source: 'training' | 'assessment' = 'training') {
  const spot = charts.find((s) => s.id === orig.spotId);
  if (!spot) return null;
  if (kind === 'exact') return { value: orig, evidence: 'exact repeat', attempts: 1 };
  const res = new Map<string, ReturnType<typeof resolveSpot>>();
  const resolved = (s: ChartSpot) => { let r = res.get(s.id); if (!r) { r = resolveSpot(s); res.set(s.id, r); } return r; };
  const ci = classIndex(orig.combo);
  const related = relatedSpots(spot, charts);
  const make = (attempt: number): PreflopScenario | null => {
    if (kind === 'near') {
      const cls = attempt < 3 ? ci : pickOne(neighbourClasses(ci), rng) ?? ci;
      return preflopScenario(spot, comboOf(cls, rng), resolved(spot));
    }
    if (kind === 'concept') {
      const s = pickOne(related, rng);
      return s ? preflopScenario(s, comboOf(ci, rng), resolved(s)) : null;
    }
    // contrast: widen the neighbourhood with each attempt; half the time try a related spot with the same class
    const s = attempt % 2 === 1 && related.length ? pickOne(related, rng)! : spot;
    const cls = s === spot ? pickOne(neighbourClasses(ci, 1 + Math.floor(attempt / 2)), rng) : ci;
    return cls === null ? null : preflopScenario(s, comboOf(cls, rng), resolved(s));
  };
  const validate = (x: PreflopScenario): PredicateResult => {
    if (x.key === orig.key) return { ok: false, evidence: 'same exact scenario' };
    if (!allowedFor(source, x.familyKey)) return { ok: false, evidence: 'family belongs to the other (training / assessment) partition' };
    if (kind === 'near' && x.correct !== orig.correct) return { ok: false, evidence: `correct action changed (${x.correct})` };
    if (kind === 'contrast' && x.correct === orig.correct) return { ok: false, evidence: `correct action unchanged (${x.correct})` };
    const s = charts.find((c) => c.id === x.spotId)!;
    const p = holds(concept, { kind: 'preflop', actions: chartActions(s, x.combo, resolved(s)), spotId: s.id, heroPos: s.hero }, cfg);
    return p.ok ? { ok: true, evidence: kind === 'contrast' ? `${x.handClass} in ${s.name}: ${x.correct} (was ${orig.correct}); ${p.evidence}` : p.evidence } : p;
  };
  return generateValidated(make, validate, cfg);
}

// ------------------------------------------------------------------ push/fold

export interface PushFoldParams { presetId: string; node: string; stacks: [number, number, number]; heroSeat: number }
const BAND: Record<string, [number, number]> = { s: [5, 7], m: [8, 12], l: [13, 18], x: [19, 25] };

/** New stacks for the same preset and node: the hero's stack stays in its band (near) or moves to another band (concept). */
export function pushfoldParams(orig: PushFoldParams, kind: VariationKind, rng: Rng): PushFoldParams {
  const band = stackBand(orig.stacks[orig.heroSeat]);
  const bands = Object.keys(BAND);
  const target = kind === 'concept' ? bands.filter((b) => b !== band)[Math.floor(rng() * (bands.length - 1))] : band;
  const [lo, hi] = BAND[target];
  const st = () => 5 + Math.round(rng() * 20);
  const stacks: [number, number, number] = kind === 'exact' ? [...orig.stacks] : [st(), st(), st()];
  if (kind !== 'exact') stacks[orig.heroSeat] = lo + Math.round(rng() * (hi - lo));
  return { ...orig, stacks };
}

/** A class to deal at a solved node: near keeps the action, contrast flips it (vs `origAct`), with ICM vs chip frequencies per class. */
export function pushfoldClass(icm: ArrayLike<number>, origClass: number, origAct: 'act' | 'fold', kind: VariationKind, rng: Rng): number | null {
  const act = (i: number) => (icm[i] >= 0.5 ? 'act' : 'fold');
  if (kind === 'exact') return origClass;
  const near = [origClass, ...neighbourClasses(origClass), ...neighbourClasses(origClass, 2)];
  const pool = near.filter((i) => (kind === 'contrast' ? act(i) !== origAct : act(i) === origAct));
  return pickOne([...new Set(pool)], rng);
}

// ------------------------------------------------------------------ postflop boards

/**
 * A new board with the same texture class (paired/monotone/two-tone/rainbow/connected + high card),
 * avoiding `dead` cards and the original board itself. Null if none found.
 */
export function sameTextureBoard(board: number[], rng: Rng, dead: number[] = [], tries = 2000): number[] | null {
  const want = textureCode(boardTexture(board));
  const blocked = new Set(dead);
  const key = (b: number[]) => [...b].sort((x, y) => x - y).join(',');
  const origKey = key(board);
  for (let t = 0; t < tries; t++) {
    const b: number[] = [];
    while (b.length < board.length) {
      const c = Math.floor(rng() * 52);
      if (!blocked.has(c) && !b.includes(c)) b.push(c);
    }
    if (textureCode(boardTexture(b)) === want && key(b) !== origKey) return b;
  }
  return null;
}

/** Combo indices that don't collide with `cards` (valid-deck guard). */
export const liveCombos = (cards: number[]) => {
  const out: number[] = [];
  for (let k = 0; k < NUM_COMBOS; k++) if (!cards.includes(COMBO_C1[k]) && !cards.includes(COMBO_C2[k])) out.push(k);
  return out;
};

/** A random board of `len` cards whose texture code is `code` (e.g. "K-2c"), or null. */
export function boardForTexture(code: string, len: number, rng: Rng, dead: number[] = [], tries = 5000): number[] | null {
  const blocked = new Set(dead);
  for (let t = 0; t < tries; t++) {
    const b: number[] = [];
    while (b.length < len) { const c = Math.floor(rng() * 52); if (!blocked.has(c) && !b.includes(c)) b.push(c); }
    if (textureCode(boardTexture(b)) === code) return b;
  }
  return null;
}
