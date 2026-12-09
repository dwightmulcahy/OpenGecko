// Coaching helpers for the trainer: plain-English explanations, an Elo-style rating,
// and a review queue that re-serves spots you misplayed.
import { cardsToString } from '../engine/cards';
import { categoryOf, evaluate } from '../engine/evaluator';
import type { Grade } from './store';

// ------------------------------------------------------------ explanations
export interface ExplainInput {
  heroCards: number[];
  board: number[];
  villain: string;              // seat name
  options: { label: string; kind: string; freq: number; ev: number }[];
  chosen: number;
  equity: number | null;        // hero hand vs villain's range at this node (0..1)
  facing: number;               // chips to call (0 if not facing a bet)
  pot: number;                  // total pot, including the bet being faced
  rangeFreqs?: { label: string; freq: number }[]; // whole-range action frequencies
}

const AGGR = new Set(['bet', 'raise', 'allin']);
const p0 = (x: number) => `${Math.round(x * 100)}%`;
const n2 = (x: number) => (Math.round(x * 100) / 100).toString();

/** Short reasons for the solver's choice, built from equity, price and hand class. */
export function explainPostflop(x: ExplainInput): string[] {
  const out: string[] = [];
  const hand = x.board.length >= 3 ? categoryOf(evaluate([...x.heroCards, ...x.board])).toLowerCase() : '';
  const eq = x.equity;
  out.push(`You hold ${cardsToString(x.heroCards)}${hand ? ` (${hand})` : ''}` +
    (eq !== null ? `, with ${p0(eq)} equity against ${x.villain}'s range at this point.` : '.'));
  const potOdds = x.facing > 0 ? x.facing / (x.pot + x.facing) : 0;
  if (x.facing > 0) out.push(`Calling ${n2(x.facing)} to win a pot of ${n2(x.pot)} needs ${p0(potOdds)} equity to break even.`);

  const order = x.options.map((o, i) => ({ ...o, i })).sort((a, b) => b.freq - a.freq);
  const best = order[0];
  out.push('Solver: ' + order.filter((o) => o.freq >= 0.01).map((o) => `${o.label} ${p0(o.freq)}`).join(', ') + '.');

  if (eq !== null) {
    if (AGGR.has(best.kind)) {
      if (eq >= 0.6) out.push('Value: enough worse hands in the villain\'s range continue that betting or raising earns more than checking.');
      else if (eq < 0.4) out.push('Bluff: this hand seldom wins at showdown, so it profits by making better hands fold. Good bluffs block the villain\'s strongest calls and unblock their folds.');
      else out.push('Thin value or protection: the bet charges draws and worse made hands while your hand is still ahead often.');
    } else if (best.kind === 'check') {
      if (eq >= 0.65) out.push('Trap: strong enough to check and let the villain bet their bluffs and thinner value.');
      else if (eq >= 0.35) out.push('Pot control: a medium hand that does well at showdown but gains little by betting, since worse hands fold and better ones call.');
      else out.push('Give up: too weak to bet for value, and other hands in your range make better bluffs.');
    } else if (best.kind === 'call') {
      out.push(eq >= potOdds
        ? `Bluff-catch: ${p0(eq)} beats the ${p0(potOdds)} the price requires, mostly because the villain's betting range contains bluffs.`
        : 'Close call: raw equity is short of the price, but folding too often would let the villain bluff profitably.');
    } else if (best.kind === 'fold') {
      out.push(`Fold: ${p0(eq)} is below the ${p0(potOdds)} needed, and the hand can't improve often enough to make up the difference.`);
    }
  }
  if (best.freq < 0.8) out.push('Mixed spot: the solver splits this hand between actions, so the EV differences between them are small.');
  const chosen = x.options[x.chosen];
  if (chosen.freq < 0.01 && Number.isFinite(best.ev - chosen.ev)) {
    out.push(`${chosen.label} is never played with this hand; it costs ${n2(best.ev - chosen.ev)} versus ${best.label}.`);
  }
  if (x.rangeFreqs?.length) out.push('Your whole range here: ' + x.rangeFreqs.map((r) => `${r.label} ${p0(r.freq)}`).join(', ') + '.');
  return out;
}

export function explainPreflop(hand: string, hero: string, villain: string | undefined,
  options: { label: string; freq: number }[], rangeShare: number[], equity: number | null): string[] {
  const out: string[] = [];
  const best = [...options].sort((a, b) => b.freq - a.freq)[0];
  out.push(`Chart for ${hand}: ` + options.filter((o) => o.freq >= 0.01).map((o) => `${o.label} ${p0(o.freq)}`).join(', ') + '.');
  if (villain) {
    if (equity !== null) out.push(`${hand} has ${p0(equity)} equity against ${villain}'s opening range (all-in, before position and playability).`);
    out.push(`From the ${hero} you continue with ${p0(1 - rangeShare[rangeShare.length - 1])} of hands against a ${villain} open.`);
  } else {
    const behind = ['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
    const left = behind.length - 1 - behind.indexOf(hero);
    out.push(`From the ${hero}, ${left} player${left === 1 ? '' : 's'} still act behind you; the chart opens ${p0(1 - rangeShare[rangeShare.length - 1])} of hands.`);
  }
  if (best.freq < 0.8 && best.freq > 0.2) out.push('This hand is mixed in the chart: either action is fine as long as your overall frequencies are close.');
  return out;
}

// ------------------------------------------------------------------ rating
const KEY_RATING = 'opengecko.rating.v1';
export interface Rating { value: number; history: number[] }
const SCORE: Record<Grade, number> = { perfect: 1, good: 0.75, inaccuracy: 0.3, mistake: 0 };

export function getRating(): Rating {
  try { const r = JSON.parse(localStorage.getItem(KEY_RATING) || ''); if (typeof r.value === 'number') return r; } catch { /* none yet */ }
  return { value: 1200, history: [] };
}

/** Elo update against a fixed 1400-rated "spot": you climb by grading well, faster while new. */
export function rate(grade: Grade): { rating: Rating; delta: number } {
  const r = getRating();
  const expected = 1 / (1 + 10 ** ((1400 - r.value) / 400));
  const k = r.history.length < 30 ? 32 : 16;
  const delta = Math.round(k * (SCORE[grade] - expected));
  const next = { value: r.value + delta, history: [...r.history.slice(-199), r.value + delta] };
  try { localStorage.setItem(KEY_RATING, JSON.stringify(next)); } catch { /* storage unavailable */ }
  return { rating: next, delta };
}

export function resetRating() { try { localStorage.removeItem(KEY_RATING); } catch { /* ignore */ } }

// ------------------------------------------------------------ review queue
/** Misplayed spots come back after a few hands until you get them right. */
export class ReviewQueue<T> {
  private items: { item: T; due: number }[] = [];
  private clock = 0;
  constructor(private key?: string) {
    if (key) try { const s = JSON.parse(localStorage.getItem(key) || '[]'); if (Array.isArray(s)) this.items = s.map((x) => ({ ...x, due: 2 })); } catch { /* none */ }
  }
  private save() { if (this.key) try { localStorage.setItem(this.key, JSON.stringify(this.items.slice(-100))); } catch { /* ignore */ } }
  tick() { this.clock++; }
  add(item: T, delay = 3) { this.items.push({ item, due: this.clock + delay }); this.save(); }
  /** Returns a due item (removing it) or null. */
  take(filter: (t: T) => boolean = () => true): T | null {
    const i = this.items.findIndex((x) => x.due <= this.clock && filter(x.item));
    if (i < 0) return null;
    const [x] = this.items.splice(i, 1);
    this.save();
    return x.item;
  }
  count(filter: (t: T) => boolean = () => true) { return this.items.filter((x) => filter(x.item)).length; }
  clear() { this.items = []; this.save(); }
}
