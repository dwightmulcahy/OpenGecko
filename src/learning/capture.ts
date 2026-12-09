// Builds DecisionRecords from what the trainer knows at answer time (issue #16). Pure: no DOM.
import { hash32, newId, type Rng } from './rng';
import { boardTexture, lineShape, madeHand, potOdds, stackBand, streetOfBoard, textureCode } from './features';
import { retag, TAGGER_VERSION } from './tagger';
import { gradeRecord, normalizedLoss, toLegacy } from './grading';
import type { ActionRecord, ConceptTag, DecisionRecord, Grade, LegacyGrade, ScenarioKind, SpotFeatures, TrainingMode } from './types';

export interface CaptureInput {
  kind: ScenarioKind;
  mode?: TrainingMode;
  hint?: boolean;
  worked?: boolean;
  /** Range / frequency drills: grade and concept tags set by the drill (not the tagger). */
  grade?: Grade;
  concepts?: ConceptTag[];
  confidence?: DecisionRecord['confidence'];
  why?: DecisionRecord['why'];
  source?: 'training' | 'assessment';
  assessmentId?: string;
  selection?: DecisionRecord['selection'];
  sessionId: string;
  /** Exact scenario identity (same spot, same combo). */
  key: string;
  /** Pieces of the coarser "same idea" key; see familyKey(). */
  family: string[];
  variationOf?: string;
  variation?: DecisionRecord['scenario']['variation'];
  spot: Partial<SpotFeatures> & Pick<SpotFeatures, 'heroPos' | 'heroCards' | 'handClass'>;
  actions: ActionRecord[];
  chosen: number;
  /** Overrides the derived legacy grade (tests); normally computed from the six-level grade. */
  legacyGrade?: LegacyGrade;
  /** Pot (bb) used to normalise postflop EV loss; push/fold losses are already a pool share. */
  normPot?: number;
  decisionMs: number | null;
  priorEncounters: number;
  solver: DecisionRecord['solver'];
  t?: number;
  rng?: Rng;
}

export const familyKey = (kind: ScenarioKind, parts: string[]) => `${kind}:${parts.join(':')}`;

/** Postflop family: street, hero seat, line shape and board texture (not exact cards). */
export const postflopFamily = (street: string, heroPos: string, line: string[], board: number[]) =>
  [street, heroPos, lineShape(line), textureCode(boardTexture(board))];

/** Push/fold family: preset, node and stack band. */
export const pushfoldFamily = (preset: string, node: string, effStackBb: number) => [preset, node, stackBand(effStackBb)];

/** Best EV minus chosen EV; null when EVs are unknown (preflop charts carry frequencies only). */
export function evLoss(actions: ActionRecord[], chosen: number): number | null {
  const evs = actions.map((a) => a.ev).filter((x): x is number => x !== null && Number.isFinite(x));
  const mine = actions[chosen]?.ev;
  if (!evs.length || mine === null || mine === undefined || !Number.isFinite(mine)) return null;
  return Math.max(0, Math.max(...evs) - mine);
}

export function buildDecision(c: CaptureInput): DecisionRecord {
  const d = buildUntagged(c);
  if (isRangeDrill(d) && c.grade) {
    d.grade = c.grade; d.legacyGrade = toLegacy(c.grade); d.concepts = c.concepts ?? []; d.taggerVersion = TAGGER_VERSION;
    return d;
  }
  refreshDecision(d);
  if (c.legacyGrade) d.legacyGrade = c.legacyGrade;
  return d;
}

/** (Re)computes the grade and concept tags, e.g. after equity features arrive. */
export const isRangeDrill = (d: Pick<DecisionRecord, 'scenario'>) => d.scenario.kind === 'range' || d.scenario.kind === 'frequency';

export function refreshDecision(d: DecisionRecord) {
  if (d.migrated || isRangeDrill(d)) return d;
  const g = gradeRecord(d);
  d.grade = g.grade;
  d.legacyGrade = toLegacy(g.grade);
  retag(d, undefined, true);
  return d;
}

function buildUntagged(c: CaptureInput): DecisionRecord {
  const board = c.spot.board ?? [];
  const street = c.spot.street ?? streetOfBoard(board);
  const potBb = c.spot.potBb ?? 0, facingBb = c.spot.facingBb ?? 0;
  const loss = evLoss(c.actions, c.chosen);
  const players = c.spot.players ?? (c.kind === 'pushfold' ? 3 : 2);
  const norm = normalizedLoss(c.kind, c.actions, c.chosen, { pot: c.normPot, players });
  const spot: SpotFeatures = {
    format: c.kind === 'pushfold' ? 'tournament' : 'cash',
    street, villainPos: null, players, effStackBb: 0, spr: null, line: [],
    texture: boardTexture(board), potOdds: potOdds(facingBb, potBb), madeHand: madeHand(c.spot.heroCards, board),
    heroEquity: null, rangeEquity: null, nutShare: null, comboVsClass: null,
    ...c.spot, board, potBb, facingBb,
  };
  return {
    id: newId(c.rng, c.t), t: c.t ?? Date.now(), sessionId: c.sessionId, mode: c.mode ?? 'random', source: c.source ?? 'training', ...(c.assessmentId ? { assessmentId: c.assessmentId } : {}),
    scenario: { kind: c.kind, key: c.key, familyKey: familyKey(c.kind, c.family), ...(c.variationOf ? { variationOf: c.variationOf } : {}), ...(c.variation ? { variation: c.variation } : {}) },
    spot, actions: c.actions, chosen: c.chosen, evLossBb: loss, evLossNorm: norm.loss, ...(norm.approx ? { evApprox: true as const } : {}), legacyGrade: c.legacyGrade ?? 'good',
    concepts: [], ...(c.selection ? { selection: c.selection } : {}), ...(c.confidence ? { confidence: c.confidence } : {}), ...(c.hint ? { hint: true as const } : {}), ...(c.worked ? { worked: true as const } : {}), ...(c.why ? { why: c.why } : {}), decisionMs: c.decisionMs, priorEncounters: c.priorEncounters, solver: c.solver,
  };
}

/**
 * Per action: the hero combo's frequency minus the reach-weighted average of the other combos
 * of the same class. Large gaps mean card removal (blockers) changed the play (used by #17).
 * `strategy[a][j]`, `reach[j]` and `cls[j]` are indexed by hand j; `hi` is the hero's hand.
 */
export function comboVsClass(strategy: ArrayLike<number>[], reach: ArrayLike<number>, cls: ArrayLike<number>, hi: number): number[] | null {
  let w = 0;
  const sums = strategy.map(() => 0);
  for (let j = 0; j < reach.length; j++) {
    if (j === hi || cls[j] !== cls[hi] || !(reach[j] > 0)) continue;
    w += reach[j];
    strategy.forEach((s, a) => { sums[a] += reach[j] * s[j]; });
  }
  if (w <= 0) return null;
  return strategy.map((s, a) => +(s[hi] - sums[a] / w).toFixed(4));
}

/** Reach-weighted share of a range whose per-combo equity is at least `nut`. */
export function nutShare(perHand: ArrayLike<number>, weights: ArrayLike<number>, nut = 0.85): number | null {
  let w = 0, top = 0;
  for (let k = 0; k < weights.length; k++) {
    const e = perHand[k];
    if (!(weights[k] > 0) || !Number.isFinite(e)) continue;
    w += weights[k];
    if (e >= nut) top += weights[k];
  }
  return w > 0 ? +(top / w).toFixed(4) : null;
}

/** Stable fingerprint of a solver configuration for DecisionRecord.solver.configHash. */
export const configHash = (cfg: unknown) => hash32(JSON.stringify(cfg ?? null));
