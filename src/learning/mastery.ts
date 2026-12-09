// Per-concept mastery 0–100 with confidence, gates and decay (issue #19). Pure and deterministic:
// pass `now` explicitly. Formulas are documented in docs/learning/mastery.md.
import { DEFAULTS, type MasteryConfig } from './config';
import type { Leak } from './leaks';
import type { DecisionRecord } from './types';
import { whyAccuracy } from './metacognition';

const DAY = 86_400_000;

export type MasteryLevel = 'weakness' | 'developing' | 'intermediate' | 'proficient' | 'advanced' | 'mastered';
export const LEVEL_LABEL: Record<MasteryLevel, string> = {
  weakness: 'Significant weakness', developing: 'Developing', intermediate: 'Intermediate', proficient: 'Proficient', advanced: 'Advanced', mastered: 'Mastered',
};
export type ConfidenceLabel = 'low' | 'medium' | 'high';

export interface Evidence { id: string; t: number; weight: number; recency: number; quality: number; first: boolean; familyKey: string; grade?: string; assessment?: boolean }

export interface Mastery {
  concept: string;
  score: number;
  confidence: number;
  confidenceLabel: ConfidenceLabel;
  level: MasteryLevel;
  /** Breakdown for explainMastery and the dashboard. */
  terms: {
    p: number; pFamiliar: number; transfer: number; variety: number; retention: number; retentionReviews: number;
    leakPenalty: number; nEff: number; decay: number; daysSincePractice: number | null; families: number; decisions: number;
    gates: string[];
  };
}

/** Quality of one decision in [0, 1]: 1 for optimal/acceptable, 0 for critical, else 1 − L/0.12. */
export function quality(d: Pick<DecisionRecord, 'grade' | 'evLossNorm'> & { confidence?: DecisionRecord['confidence']; hint?: true }, cfg: MasteryConfig = DEFAULTS.mastery): number {
  if (d.grade === 'optimal' || d.grade === 'acceptable') return d.confidence === 1 || d.hint ? 0.6 : 1; // a correct guess or hinted answer counts as 3 of 5
  if (d.grade === 'critical') return 0;
  const L = d.evLossNorm ?? cfg.zeroQualityLoss / 2;
  return 1 - Math.min(1, Math.max(0, L) / cfg.zeroQualityLoss);
}

export function levelOf(score: number, mastered: boolean): MasteryLevel {
  if (score > 95) return mastered ? 'mastered' : 'advanced';
  return score > 80 ? 'advanced' : score > 60 ? 'proficient' : score > 40 ? 'intermediate' : score > 20 ? 'developing' : 'weakness';
}
export const confidenceLabel = (c: number): ConfidenceLabel => (c < 0.4 ? 'low' : c <= 0.7 ? 'medium' : 'high');

/** Decisions that count as evidence for `concept`, oldest first. */
export function evidenceFor(concept: string, decisions: DecisionRecord[], now: number, cfg: MasteryConfig = DEFAULTS.mastery): Evidence[] {
  const out: Evidence[] = [];
  for (const d of decisions) {
    if (d.migrated || d.worked || !d.grade || d.grade === 'unscorable') continue; // worked examples show the answer first
    const tag = d.concepts.find((t) => t.id === concept);
    if (!tag) continue;
    const age = Math.max(0, now - d.t) / DAY;
    const critical = d.grade === 'critical';
    out.push({
      id: d.id, t: d.t, weight: tag.weight * (critical ? cfg.criticalWeight : 1), recency: 0.5 ** (age / cfg.halfLifeDays),
      quality: quality(d, cfg), first: d.priorEncounters === 0 || d.source === 'assessment', familyKey: d.scenario.familyKey, grade: d.grade,
      ...(d.source === 'assessment' ? { assessment: true } : {}),
    });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Beta-smoothed mean of qualities with a prior of strength `k` centred on `center`. */
function smoothed(ev: Evidence[], center: number, k: number) {
  let a = center * k, b = (1 - center) * k;
  for (const e of ev) { const w = e.weight * e.recency; a += w * e.quality; b += w * (1 - e.quality); }
  return a / (a + b);
}

export function computeMastery(concept: string, decisions: DecisionRecord[], opts: { now: number; leaks?: Leak[]; cfg?: MasteryConfig }): Mastery {
  const cfg = opts.cfg ?? DEFAULTS.mastery, now = opts.now;
  const all = evidenceFor(concept, decisions, now, cfg);
  // assessment answers (unseen spots) feed only the transfer term T, never the training estimates
  const ev = all.filter((e) => !e.assessment);
  const prior = cfg.priorAlpha / (cfg.priorAlpha + cfg.priorBeta), k0 = cfg.priorAlpha + cfg.priorBeta;
  const p = smoothed(ev, prior, k0);
  // familiar vs first-encounter (transfer) quality, each shrunk toward the overall estimate
  const pFamiliar = smoothed(ev.filter((e) => !e.first), p, k0);
  const transfer = smoothed(all.filter((e) => e.first), p, k0);
  // variety
  const families = new Set(ev.map((e) => e.familyKey)).size;
  const variety = Math.min(1, families / cfg.varietyFamilies);
  // retention: exposures at least `retentionGapDays` after the previous exposure to this concept
  let retSum = 0, retN = 0;
  for (let i = 1; i < ev.length; i++) {
    if ((ev[i].t - ev[i - 1].t) / DAY >= cfg.retentionGapDays) { retSum += ev[i].quality; retN++; }
  }
  const retention = (retSum + cfg.retentionPrior * p) / (retN + cfg.retentionPrior);
  // decay toward the prior for time without practice
  const last = ev.length ? ev[ev.length - 1].t : null;
  const daysSince = last === null ? null : Math.max(0, now - last) / DAY;
  const decay = daysSince === null ? 1 : (1 - cfg.decayPerPeriod) ** (daysSince / cfg.decayPeriodDays);
  let blend = (1 - cfg.transferWeight) * pFamiliar + cfg.transferWeight * transfer;
  // predict-then-explain accuracy for this concept (issue #26): weight 0.15 once 8+ answers exist
  const why = whyAccuracy(decisions, concept);
  if (why.n >= 8) blend = 0.85 * blend + 0.15 * why.accuracy;
  const decayed = prior + (blend - prior) * decay;
  // gates
  let raw = 100 * decayed;
  const gates: string[] = [];
  if (variety < 1 && raw > 80) { raw = 80; gates.push(`capped at 80: ${families}/${cfg.varietyFamilies} spot families seen`); }
  if (retN < cfg.retentionReviewsFor90 && raw > 90) { raw = 90; gates.push(`capped at 90: ${retN}/${cfg.retentionReviewsFor90} spaced reviews`); }
  const conceptLeaks = (opts.leaks ?? []).filter((l) => l.concept === concept);
  const leakPenalty = conceptLeaks.length * cfg.leakPenalty;
  const score = Math.round(Math.min(100, Math.max(0, raw - leakPenalty)) * 10) / 10;
  // confidence from the effective sample size, decayed and capped by variety
  let sw = 0, sw2 = 0;
  for (const e of ev) { const w = e.weight * e.recency; sw += w; sw2 += w * w; }
  const nEff = sw2 > 0 ? (sw * sw) / sw2 : 0;
  const confidence = Math.min(variety, 1 - 1 / Math.sqrt(1 + (nEff * decay) / cfg.confidenceK));
  const mastered = confidence > 0.7 && variety >= 1 && retention >= 0.85 && retN >= cfg.retentionReviewsFor90;
  return {
    concept, score, confidence: +confidence.toFixed(4), confidenceLabel: confidenceLabel(confidence), level: levelOf(score, mastered),
    terms: {
      p, pFamiliar, transfer, variety, retention, retentionReviews: retN, leakPenalty, nEff, decay, daysSincePractice: daysSince,
      families, decisions: ev.length, gates,
    },
  };
}

/** Mastery for every concept that has evidence. */
export function computeAllMastery(decisions: DecisionRecord[], opts: { now: number; leaks?: Leak[]; cfg?: MasteryConfig }): Map<string, Mastery> {
  // group once: each concept only scans its own decisions (tagged with it, or a "why" answer about it)
  const byConcept = new Map<string, DecisionRecord[]>();
  const add = (id: string, d: DecisionRecord) => { const l = byConcept.get(id); if (!l) byConcept.set(id, [d]); else if (l[l.length - 1] !== d) l.push(d); };
  for (const d of decisions) { for (const t of d.concepts) add(t.id, d); if (d.why) add(d.why.concept, d); }
  const ids = [...new Set(decisions.flatMap((d) => d.concepts.map((t) => t.id)))].sort();
  return new Map(ids.map((id) => [id, computeMastery(id, byConcept.get(id) ?? [], opts)]));
}

export interface MasteryExplanation extends Mastery {
  /** The five decisions that moved the score most (weight × recency × distance from the estimate). */
  top: (Evidence & { influence: number })[];
  lines: string[];
}

export function explainMastery(concept: string, decisions: DecisionRecord[], opts: { now: number; leaks?: Leak[]; cfg?: MasteryConfig }): MasteryExplanation {
  const m = computeMastery(concept, decisions, opts);
  const ev = evidenceFor(concept, decisions, opts.now, opts.cfg);
  const top = ev.map((e) => ({ ...e, influence: e.weight * e.recency * Math.abs(e.quality - m.terms.p) }))
    .sort((a, b) => b.influence - a.influence || b.t - a.t).slice(0, 5);
  const t = m.terms, pc = (x: number) => `${Math.round(x * 100)}%`;
  const lines = [
    `Quality ${pc(t.p)} over ${t.decisions} decisions (familiar ${pc(t.pFamiliar)}, first encounters ${pc(t.transfer)})`,
    `Variety ${t.families} families (${pc(t.variety)}); retention ${pc(t.retention)} over ${t.retentionReviews} spaced reviews`,
    `Confidence ${pc(m.confidence)} (${m.confidenceLabel}), effective sample ${t.nEff.toFixed(1)}`,
    ...(t.decay < 0.999 ? [`Decayed ×${t.decay.toFixed(2)}: ${Math.round(t.daysSincePractice ?? 0)} days without practice`] : []),
    ...(t.leakPenalty ? [`−${t.leakPenalty} for open frequency leaks`] : []),
    ...t.gates,
  ];
  return { ...m, top, lines };
}
