// Data-backed feedback for one decision (issue #24). Every sentence is built from fields of the
// decision record or solver output passed in; nothing is free-form.
import { CONCEPT_BY_ID } from './concepts';
import { GRADE_LABEL } from './grading';
import type { DecisionRecord } from './types';

export type DetailLevel = 'short' | 'standard' | 'full';
export interface Alternative { label: string; freq: number | null; ev: number | null; diff: number | null }
export interface Feedback { header: string; mix: string; why: string[]; alternatives: Alternative[]; flips: string[] }

const pct = (x: number, digits = 0) => `${(x * 100).toFixed(digits)}%`;
const name = (id: string) => CONCEPT_BY_ID.get(id)?.name ?? id;

/** "Call 60%, Fold 40%" from solver frequencies (actions above 0.5%). */
export const mixText = (d: Pick<DecisionRecord, 'actions'>) =>
  d.actions.filter((a) => (a.freq ?? 0) >= 0.005).sort((a, b) => (b.freq ?? 0) - (a.freq ?? 0)).map((a) => `${a.label} ${pct(a.freq ?? 0)}`).join(', ');

/** Actions ordered by EV (or frequency when EVs are unknown), with the EV difference to the best. */
export function alternatives(d: Pick<DecisionRecord, 'actions'>): Alternative[] {
  const evs = d.actions.map((a) => a.ev).filter((x): x is number => x !== null);
  const best = evs.length === d.actions.length ? Math.max(...evs) : null;
  return d.actions.map((a) => ({ label: a.label, freq: a.freq, ev: a.ev, diff: best !== null && a.ev !== null ? a.ev - best : null }))
    .sort((a, b) => (best !== null ? b.ev! - a.ev! : (b.freq ?? 0) - (a.freq ?? 0)));
}

/** Push/fold re-evaluation at another hero stack: the ICM frequency of the same class there. */
export interface StackFlipInput { stack: number; freq: number }

/** Only flips that can be computed from the record (and optional re-solves) are returned. */
export function flips(d: DecisionRecord, extra: { stackAlternatives?: StackFlipInput[] } = {}): string[] {
  const out: string[] = [];
  const s = d.spot, chosen = d.actions[d.chosen];
  const fold = d.actions.find((a) => a.kind === 'fold'), call = d.actions.find((a) => a.kind === 'call');
  // call/fold: pot odds vs hero equity
  if (s.facingBb > 0 && s.potOdds !== null && s.heroEquity !== null && fold && call) {
    const need = s.potOdds, have = s.heroEquity;
    if (have < need) out.push(`With ≥ ${pct(need)} equity (+${pct(need - have)}), calling breaks even: you need ${s.facingBb} to win ${+(s.potBb + s.facingBb).toFixed(2)} bb.`);
    else out.push(`Your ${pct(have)} equity beats the ${pct(need)} price; below ${pct(need)} calling loses${(fold.freq ?? 0) >= 0.5 ? ', and the solver still folds because that equity is hard to realize' : ''}.`);
  }
  // blockers: this combo vs the other combos of its class
  if (s.comboVsClass && s.handClass) {
    let bi = 0;
    s.comboVsClass.forEach((g, i) => { if (Math.abs(g) > Math.abs(s.comboVsClass![bi])) bi = i; });
    const g = s.comboVsClass[bi], f = d.actions[bi]?.freq;
    if (Math.abs(g) >= 0.25 && f !== null && f !== undefined) {
      out.push(`Without your exact cards, other ${s.handClass} combos play ${d.actions[bi].label} ${pct(f - g)} (this combo ${pct(f)}): card removal changes the answer.`);
    }
  }
  // push/fold: ICM vs chip EV, and other stack depths (re-solved by the caller)
  if (s.icm && chosen) {
    const act = d.actions[1]?.label ?? 'shove';
    const icmYes = s.icm.icmFreq >= 0.5, chipYes = s.icm.chipFreq >= 0.5;
    if (icmYes !== chipYes) out.push(`Without the payout structure (chip EV) this is ${chipYes ? `a ${act.toLowerCase()}` : 'a fold'} (${pct(s.icm.chipFreq)} ${act.toLowerCase()}); ICM makes it ${icmYes ? `a ${act.toLowerCase()}` : 'a fold'} (${pct(s.icm.icmFreq)}).`);
    const heroStack = s.icm.stacks[['BTN', 'SB', 'BB'].indexOf(s.heroPos)] ?? null;
    for (const alt of extra.stackAlternatives ?? []) {
      if ((alt.freq >= 0.5) !== icmYes) {
        out.push(`At ${alt.stack} bb instead of ${heroStack ?? '?'} bb this is ${alt.freq >= 0.5 ? `a ${act.toLowerCase()}` : 'a fold'} (${pct(alt.freq)} ${act.toLowerCase()} under ICM).`);
        break;
      }
    }
  }
  return out;
}

export function buildFeedback(d: DecisionRecord, extra: { stackAlternatives?: StackFlipInput[] } = {}): Feedback {
  const grade = d.grade ? GRADE_LABEL[d.grade] : 'Ungraded';
  const loss = d.evLossNorm === null ? '' : d.evApprox ? ` · ${pct(d.evLossNorm, 1)} (approx., from chart frequencies)`
    : d.scenario.kind === 'pushfold' ? ` · ${pct(d.evLossBb === null ? 0 : d.evLossBb / 100, 2)} of the prize pool`
    : ` · ${pct(d.evLossNorm, 1)} of the pot (${(d.evLossBb ?? 0).toFixed(2)} bb)`;
  return {
    header: `${grade}${loss}`,
    mix: `Solver: ${mixText(d)}`,
    why: d.concepts.map((t) => `${name(t.id)}: ${t.evidence}`),
    alternatives: alternatives(d),
    flips: flips(d, extra),
  };
}

/** The lines to show at a detail level: short = header + main concept; standard adds all concepts and flips; full adds alternatives. */
export function feedbackLines(f: Feedback, level: DetailLevel): string[] {
  if (level === 'short') return [f.header, ...f.why.slice(0, 1)];
  const lines = [f.header, f.mix, ...f.why, ...f.flips.map((x) => `What would change it: ${x}`)];
  if (level === 'full') lines.push(...f.alternatives.map((a) => `${a.label}: ${a.freq === null ? '–' : pct(a.freq)}${a.diff === null ? '' : a.diff === 0 ? ' (best EV)' : ` (${a.diff.toFixed(2)} vs best)`}`));
  return lines;
}
