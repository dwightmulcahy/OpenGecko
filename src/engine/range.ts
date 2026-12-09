import { CLASS_COMBOS, COMBO_C1, COMBO_C2, NUM_COMBOS, RANKS, className, comboIndex, cardFromString } from './cards';

/** A range is a weight in [0,1] for each of the 1326 combos. */
export type Range = Float32Array;
export const emptyRange = (): Range => new Float32Array(NUM_COMBOS);

const R = (ch: string) => {
  const i = RANKS.indexOf(ch.toUpperCase());
  if (i < 0) throw new Error(`Bad rank '${ch}'`);
  return i;
};

function setClass(range: Range, hi: number, lo: number, kind: 'p' | 's' | 'o' | '', w: number) {
  // hi/lo are ranks (0 = '2')
  const row = 12 - hi, col = 12 - lo;
  const cells: number[] = [];
  if (hi === lo) cells.push(row * 13 + row);
  else {
    if (kind !== 'o') cells.push(row * 13 + col); // suited: row<col
    if (kind !== 's') cells.push(col * 13 + row);
  }
  for (const cell of cells) for (const k of CLASS_COMBOS[cell]) range[k] = w;
}

/**
 * Parses standard range syntax: "AA,KK:0.5,AKs,AQo+,22+,A2s-A5s,KTs+,T9,JJ-88,AsKs".
 * Weight suffix ":w" (0..1). Later tokens overwrite earlier ones.
 */
export function parseRange(text: string): Range {
  const range = emptyRange();
  for (const raw of text.split(/[,\s]+/)) {
    const tok = raw.trim();
    if (!tok) continue;
    let [body, wStr] = tok.split(':');
    const w = wStr === undefined ? 1 : Number(wStr);
    if (!(w >= 0 && w <= 1)) throw new Error(`Bad weight in '${tok}'`);
    // Specific combo e.g. AsKd
    if (/^[2-9TJQKA][cdhs][2-9TJQKA][cdhs]$/i.test(body)) {
      const k = comboIndex(cardFromString(body.slice(0, 2)), cardFromString(body.slice(2)));
      if (k < 0) throw new Error(`Bad combo '${tok}'`);
      range[k] = w;
      continue;
    }
    const dash = body.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)-([2-9TJQKA])([2-9TJQKA])([so]?)$/i);
    if (dash) {
      const [, a1, b1, k1, a2, b2] = dash;
      const kind = (k1.toLowerCase() as 's' | 'o' | '');
      if (a1 === b1 && a2 === b2) { // pair range JJ-88
        const [lo, hi] = [R(a1), R(a2)].sort((x, y) => x - y);
        for (let r = lo; r <= hi; r++) setClass(range, r, r, 'p', w);
      } else {
        if (R(a1) !== R(a2)) throw new Error(`Range '${tok}' must share first rank`);
        const [lo, hi] = [R(b1), R(b2)].sort((x, y) => x - y);
        for (let r = lo; r <= hi; r++) setClass(range, R(a1), r, kind, w);
      }
      continue;
    }
    const m = body.match(/^([2-9TJQKA])([2-9TJQKA])([so]?)(\+?)$/i);
    if (!m) throw new Error(`Cannot parse '${tok}'`);
    const [, a, b, k, plus] = m;
    const kind = k.toLowerCase() as 's' | 'o' | '';
    let hi = R(a), lo = R(b);
    if (hi < lo) [hi, lo] = [lo, hi];
    if (hi === lo) {
      if (kind) throw new Error(`Pairs have no suit modifier: '${tok}'`);
      for (let r = lo; r <= (plus ? 12 : lo); r++) setClass(range, r, r, 'p', w);
    } else {
      for (let r = lo; r <= (plus ? hi - 1 : lo); r++) setClass(range, hi, r, kind, w);
    }
  }
  return range;
}

/** Serializes a range to class tokens (with ":w" when needed) plus specific combos. */
export function rangeToString(range: Range): string {
  const out: string[] = [];
  for (let row = 0; row < 13; row++) {
    for (let col = 0; col < 13; col++) {
      const combos = CLASS_COMBOS[row * 13 + col];
      const w0 = range[combos[0]];
      const uniform = combos.every((k) => Math.abs(range[k] - w0) < 1e-4);
      if (uniform) {
        if (w0 > 0) out.push(className(row, col) + (w0 < 0.9999 ? ':' + +w0.toFixed(3) : ''));
      } else {
        for (const k of combos) if (range[k] > 0) {
          const c1 = COMBO_C1[k], c2 = COMBO_C2[k];
          const txt = RANKS[c1 >> 2] + 'cdhs'[c1 & 3] + RANKS[c2 >> 2] + 'cdhs'[c2 & 3];
          out.push(txt + (range[k] < 0.9999 ? ':' + +range[k].toFixed(3) : ''));
        }
      }
    }
  }
  return out.join(',');
}

/** Average weight of a 13x13 cell. */
export function cellWeight(range: Range, row: number, col: number): number {
  const combos = CLASS_COMBOS[row * 13 + col];
  let s = 0;
  for (const k of combos) s += range[k];
  return s / combos.length;
}

export function setCell(range: Range, row: number, col: number, w: number) {
  for (const k of CLASS_COMBOS[row * 13 + col]) range[k] = w;
}

/** Combo count (sum of weights), optionally excluding combos blocked by dead cards. */
export function comboCount(range: Range, dead: number[] = []): number {
  let s = 0;
  for (let k = 0; k < NUM_COMBOS; k++) {
    if (range[k] > 0 && !dead.includes(COMBO_C1[k]) && !dead.includes(COMBO_C2[k])) s += range[k];
  }
  return s;
}
