// Learning engine data model (issue #16). Pure data: no DOM, no storage.

/** Six-level grade (issue #18); `unscorable` is stored separately as grade: 'unscorable'. */
export type Grade = 'optimal' | 'acceptable' | 'minor' | 'moderate' | 'major' | 'critical';
export type LegacyGrade = 'perfect' | 'good' | 'inaccuracy' | 'mistake';
export type TrainingMode = 'adaptive' | 'weakness' | 'review' | 'concept' | 'assessment' | 'random' | 'challenge';
/** `range` and `frequency` are range-level drills (issue #27): graded directly, tagged by the drill. */
export type ScenarioKind = 'preflop' | 'postflop' | 'pushfold' | 'range' | 'frequency';
export type Street = 'preflop' | 'flop' | 'turn' | 'river';

export interface BoardTexture {
  paired: boolean;
  monotone: boolean;
  twoTone: boolean;
  rainbow: boolean;
  /** At least three cards within a five-rank window (straight possible). */
  connected: boolean;
  /** Highest rank on board, 0 = deuce … 12 = ace. */
  highCard: number;
}

export interface SpotFeatures {
  format: 'cash' | 'tournament';
  street: Street;
  heroPos: string;
  villainPos: string | null;
  players: number;
  effStackBb: number;
  potBb: number;
  spr: number | null;
  board: number[];
  texture: BoardTexture | null;
  /** Actions before this decision, e.g. ["BTN Bet 1.82"]. */
  line: string[];
  facingBb: number;
  /** Equity needed to call (facing / (pot + facing)), null when not facing a bet. */
  potOdds: number | null;
  heroCards: number[];
  /** Preflop class, e.g. "AKs". */
  handClass: string;
  /** Postflop made-hand category, e.g. "Two pair". */
  madeHand: string | null;
  /** Hero's equity against the villain's range at this node (filled asynchronously). */
  heroEquity: number | null;
  /** [hero range, villain range] equity at this node (filled asynchronously). */
  rangeEquity: [number, number] | null;
  /** [hero, villain] reach-weighted share of combos with ≥ 85% equity vs the other range. */
  nutShare: [number, number] | null;
  /** Per action: hero combo's solver frequency minus the average of the other combos in its class. */
  comboVsClass: number[] | null;
  icm?: {
    payouts: number[]; stacks: number[]; node: string; chipFreq: number; icmFreq: number;
    /** Extra equity ICM needs over chip EV to call (two-way calls only). */
    riskPremium?: number | null;
  };
  spotId?: string;
  spotGroup?: string;
}

export interface ActionRecord { label: string; kind: string; amount?: number; freq: number | null; ev: number | null }

export interface ConceptTag { id: string; weight: number; evidence: string; primary?: boolean }

export interface DecisionRecord {
  id: string;
  t: number;
  sessionId: string;
  mode: TrainingMode;
  source: 'training' | 'assessment';
  /** Assessment session id (source 'assessment' only). */
  assessmentId?: string;
  scenario: { kind: ScenarioKind; key: string; familyKey: string; variationOf?: string; variation?: 'exact' | 'near' | 'concept' | 'contrast' | 'fallback' };
  spot: SpotFeatures;
  actions: ActionRecord[];
  chosen: number;
  /** Best EV minus chosen EV in bb (cash) or % of the prize pool (push/fold). */
  evLossBb: number | null;
  /** Loss normalised by pot (or prize-pool share): see issue #18. */
  evLossNorm: number | null;
  grade?: Grade | 'unscorable';
  /** Loss came from chart frequencies, not EVs: kept out of EV trend charts. */
  evApprox?: true;
  legacyGrade: LegacyGrade;
  concepts: ConceptTag[];
  /** What the selector was aiming at when it served this decision (issue #21). */
  selection?: { concept: string; classId: string; bucket: 'weak' | 'partial' | 'new' | 'mastered' | 'challenge' | 'mode'; reason: string };
  /** Tagger version that produced `concepts` (records are re-tagged when it changes). */
  taggerVersion?: number;
  /** Milliseconds from the buttons unlocking to the click (animation excluded). */
  decisionMs: number | null;
  /** Player's confidence before the reveal: 1 Guess, 2 Fairly sure, 3 Certain (issue #26). */
  confidence?: 1 | 2 | 3;
  /** A hint was used: quality capped at 3 of 5 (issue #28). */
  hint?: true;
  /** Served as a worked example (answer shown first): not evidence of skill. */
  worked?: true;
  /** Predict-then-explain question answered before the action. */
  why?: { template: string; concept: string; answer: number; truth: number; correct: boolean };
  /** Earlier decisions with the same familyKey. */
  priorEncounters: number;
  solver: { engine: string; version: string; configHash: string; exploitabilityPct?: number };
  /** Set when a record came from the pre-learning-engine stats. */
  migrated?: true;
}

/** One spaced-repetition item: a (concept, decision family), never a specific hand (issue #20). */
export interface ReviewItem {
  key: string;
  concept: string;
  familyKey: string;
  kind: ScenarioKind;
  /** 0–2 are hand steps, 3+ day steps. */
  step: number;
  ease: number;
  /** Due when the profile's hand clock reaches this (hand steps). */
  dueHand: number | null;
  /** Due at this wall time (day steps). */
  dueAt: number | null;
  /** Length of the current interval: hands for hand steps, milliseconds for day steps. */
  interval: number;
  createdAt: number;
  reps: number;
  lapses: number;
  lastQuality: number | null;
  lastReviewAt: number | null;
  /** Buffered qualities of mixed-strategy reviews, applied together. */
  pending: number[];
  history: { t: number; hand: number; q: number; step: number; ease: number }[];
  /** Last variation kind served for this item (contrast pairs follow a near/concept variation). */
  lastVariation?: 'exact' | 'near' | 'concept' | 'contrast';
  /** FSRS-ready fields (unused by the v1 scheduler). */
  stability: number | null;
  difficulty: number | null;
}

export interface LearningProfile {
  v: 1;
  createdAt: number;
  decisions: DecisionRecord[];
  /** Training decisions answered so far (the clock for hand-step reviews). */
  handClock?: number;
  schedule?: ReviewItem[];
  /** Decisions dropped by the size cap (their effect is summarised per concept later, #19). */
  archivedCount: number;
  settings: Record<string, unknown>;
}
