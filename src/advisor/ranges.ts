/*
 * Hand-class rankings and ranges built from a percentage of hands, used to turn tracked frequencies
 * (VPIP, PFR, shove %, call-shove %) into ranges.
 */
import { CLASS_COMBOS, classOfCombo } from '../engine/cards';
import { classEquity } from '../engine/pushfold';
import { emptyRange, type Range } from '../engine/range';

const N = 169;
let order: number[] | null = null;
/** Hand classes from strongest to weakest, by all-in equity against a random hand. */
export function classOrder(): number[] {
  if (order) return order;
  const total = CLASS_COMBOS.reduce((a, c) => a + c.length, 0), score = new Float64Array(N);
  for (let i = 0; i < N; i++) { let s = 0; for (let j = 0; j < N; j++) s += classEquity(i, j) * CLASS_COMBOS[j].length; score[i] = s / total; }
  order = [...Array(N).keys()].sort((a, b) => score[b] - score[a]);
  return order;
}

/** Class weights (0..1) for the strongest `pct` of hands by combos (the boundary class partially). */
export function topClasses(pct: number, skipPct = 0): Float32Array {
  const w = new Float32Array(N), total = 1326;
  let lo = skipPct * total, hi = Math.max(lo, pct * total), acc = 0;
  for (const c of classOrder()) {
    const n = CLASS_COMBOS[c].length, a = acc, b = acc + n;
    const inside = Math.max(0, Math.min(b, hi) - Math.max(a, lo));
    if (inside > 0) w[c] = inside / n;
    acc = b;
    if (acc >= hi) break;
  }
  return w;
}

/** Expands class weights to a 1326-combo range. */
export function classesToRange(w: Float32Array): Range {
  const r = emptyRange();
  for (let c = 0; c < N; c++) if (w[c] > 0) for (const k of CLASS_COMBOS[c]) r[k] = w[c];
  return r;
}

export const classIndexOf = (combo: number) => { const [r, c] = classOfCombo(combo); return r * 13 + c; };

/** Share of all hands in a class-weight vector. */
export const share = (w: Float32Array) => w.reduce((a, x, i) => a + x * CLASS_COMBOS[i].length, 0) / 1326;

/** Equity of class h against a class-weighted range (all-in preflop). */
export function equityVs(h: number, w: Float32Array): number {
  let s = 0, t = 0;
  for (let j = 0; j < N; j++) if (w[j] > 0) { const n = w[j] * CLASS_COMBOS[j].length; s += n * classEquity(h, j); t += n; }
  return t > 0 ? s / t : 0.5;
}
