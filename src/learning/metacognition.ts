// Confidence ratings and predict-then-explain ("why") questions (issue #26). Pure.
import type { DecisionRecord, SpotFeatures } from './types';
import { cfg as conf } from './config';

export type Confidence = 1 | 2 | 3;
export const CONFIDENCE_LABEL: Record<Confidence, string> = { 1: 'Guess', 2: 'Fairly sure', 3: 'Certain' };
/** Probability each rating stands for, used by the Brier score. */
export const CONFIDENCE_PROB: Record<Confidence, number> = { 1: 0.4, 2: 0.7, 3: 0.95 };

const correctGrade = (d: Pick<DecisionRecord, 'grade'>) => d.grade === 'optimal' || d.grade === 'acceptable';

export interface CalibrationRow { confidence: Confidence; label: string; n: number; accuracy: number | null; expected: number }
/**
 * Accuracy within each confidence level (the calibration curve) and the Brier score:
 * mean over rated decisions of (p(rating) − correct)², with p = 0.4 / 0.7 / 0.95. Lower is better.
 */
export function calibration(decisions: DecisionRecord[]): { rows: CalibrationRow[]; brier: number | null; n: number; overconfident: boolean | null } {
  const rated = decisions.filter((d) => d.confidence && d.grade && d.grade !== 'unscorable' && d.source === 'training');
  const rows = ([1, 2, 3] as Confidence[]).map((c) => {
    const ds = rated.filter((d) => d.confidence === c);
    return { confidence: c, label: CONFIDENCE_LABEL[c], n: ds.length, accuracy: ds.length ? ds.filter(correctGrade).length / ds.length : null, expected: CONFIDENCE_PROB[c] };
  });
  const brier = rated.length ? rated.reduce((s, d) => s + (CONFIDENCE_PROB[d.confidence as Confidence] - Number(correctGrade(d))) ** 2, 0) / rated.length : null;
  const sure = rows[2];
  return { rows, brier, n: rated.length, overconfident: sure.n >= 5 && sure.accuracy !== null ? sure.accuracy < sure.expected - 0.15 : null };
}

/** Wrong answers given with certainty: the misconceptions most worth fixing. */
export const confidentMiss = (d: Pick<DecisionRecord, 'confidence' | 'grade'>) => d.confidence === 3 && !!d.grade && !correctGrade(d as DecisionRecord) && d.grade !== 'unscorable';
/** Correct answers that were guesses count as half-correct (quality capped at 3 of 5). */
export const luckyGuess = (d: Pick<DecisionRecord, 'confidence' | 'grade'>) => d.confidence === 1 && correctGrade(d as DecisionRecord);

// ------------------------------------------------------------------ why questions

export interface WhyInput {
  spot: Pick<SpotFeatures, 'facingBb' | 'potOdds' | 'heroEquity' | 'rangeEquity' | 'comboVsClass'>;
  actions: { label: string; kind: string; freq: number | null }[];
}
export interface WhyQuestion { template: string; concept: string; text: string; options: string[]; truth: number; margin: number; explain: string }

const AGG = new Set(['bet', 'raise', 'allin']);
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Templates: each returns a question only when its truth is computable from solver data and
 * unambiguous (margin ≥ `minMargin`, 10% by default).
 */
export const WHY_TEMPLATES: { id: string; concept: string; make: (i: WhyInput, minMargin: number) => WhyQuestion | null }[] = [
  { id: 'pot_odds', concept: 'post.pot_odds', make: (i, m) => {
    const { facingBb, potOdds, heroEquity } = i.spot;
    if (!(facingBb > 0) || potOdds === null || heroEquity === null) return null;
    const margin = Math.abs(heroEquity - potOdds);
    if (margin < m) return null;
    return { template: 'pot_odds', concept: 'post.pot_odds', text: 'Is calling profitable on pot odds alone?', options: ['Yes', 'No'], truth: heroEquity >= potOdds ? 0 : 1, margin,
      explain: `Your equity is ${pct(heroEquity)} against a ${pct(potOdds)} price.` };
  } },
  { id: 'value_bluff', concept: 'post.value_bet', make: (i, m) => {
    const eq = i.spot.heroEquity;
    const agg = i.actions.filter((a) => AGG.has(a.kind)).reduce((s, a) => s + (a.freq ?? 0), 0);
    if (i.spot.facingBb > 0 || eq === null || agg < 0.5) return null;
    const margin = Math.abs(eq - 0.5);
    if (margin < m) return null;
    return { template: 'value_bluff', concept: eq >= 0.5 ? 'post.value_bet' : 'post.bluff_select', text: 'The solver bets here. Is that mainly for value or as a bluff?', options: ['Value', 'Bluff'],
      truth: eq >= 0.5 ? 0 : 1, margin, explain: `Your hand has ${pct(eq)} equity against the calling range: ${eq >= 0.5 ? 'worse hands call' : 'it wins mostly when villain folds'}.` };
  } },
  { id: 'blockers', concept: 'post.blockers', make: (i, m) => {
    const g = i.spot.comboVsClass;
    if (i.spot.facingBb > 0 || !g) return null;
    // the gap on the aggressive actions: betting more than the class means the cards block calls
    const gap = i.actions.reduce((s, a, k) => s + (AGG.has(a.kind) ? g[k] ?? 0 : 0), 0);
    if (Math.abs(gap) < Math.max(0.25, m)) return null;
    return { template: 'blockers', concept: 'post.blockers', text: "Do your exact cards block the villain's calls or their folds?", options: ['Their calls', 'Their folds'],
      truth: gap > 0 ? 0 : 1, margin: Math.abs(gap), explain: `This combo bets ${pct(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than others of its class.` };
  } },
  { id: 'range_adv', concept: 'post.range_adv', make: (i, m) => {
    const r = i.spot.rangeEquity;
    if (!r) return null;
    const margin = Math.abs(r[0] - r[1]);
    if (margin < m) return null;
    return { template: 'range_adv', concept: 'post.range_adv', text: 'Who has the range advantage on this board?', options: ['You', 'Villain'], truth: r[0] > r[1] ? 0 : 1, margin,
      explain: `Range equity: you ${pct(r[0])}, villain ${pct(r[1])}.` };
  } },
];

/** The first computable question, preferring the template for `concept`. */
export function whyQuestion(i: WhyInput, concept?: string, minMargin = conf().feedback.whyMargin): WhyQuestion | null {
  const order = [...WHY_TEMPLATES].sort((a, b) => Number(b.concept === concept) - Number(a.concept === concept));
  for (const t of order) { const q = t.make(i, minMargin); if (q) return q; }
  return null;
}

/** A short note when the "why" was right but the action wrong (or the reverse). */
export function whyNote(q: WhyQuestion, whyCorrect: boolean, actionCorrect: boolean): string | null {
  if (whyCorrect && !actionCorrect) {
    const tail: Record<string, string> = { pot_odds: 'the price was right, but the solver weighs how much of that equity you realize', value_bluff: 'you read the bet right, but the size or line matters too',
      blockers: 'you saw the blocker but still chose the other line: the price matters too', range_adv: 'you saw the range advantage, but this particular hand plays differently' };
    return `Right reasoning (${q.options[q.truth].toLowerCase()}): ${tail[q.template]}.`;
  }
  if (!whyCorrect && actionCorrect) return `Right play, but the reason was ${q.options[q.truth].toLowerCase()}: ${q.explain}`;
  return null;
}

/** "Why" accuracy per concept (for mastery). */
export function whyAccuracy(decisions: DecisionRecord[], concept: string): { n: number; accuracy: number } {
  const ds = decisions.filter((d) => d.why && d.why.concept === concept && d.source === 'training');
  return { n: ds.length, accuracy: ds.length ? ds.filter((d) => d.why!.correct).length / ds.length : 0 };
}
