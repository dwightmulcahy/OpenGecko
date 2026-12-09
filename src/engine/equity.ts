import { COMBO_C1, COMBO_C2, NUM_COMBOS } from './cards';
import { evaluate } from './evaluator';
import type { Range } from './range';

export interface EquityResult {
  equity: number[];
  win: number[];
  tie: number[];
  /** Per-combo equity (index = combo id), NaN where combo is impossible. Exact 2-player mode only. */
  perHand?: Float32Array[];
  exact: boolean;
  samples?: number;
}

function liveCombos(range: Range, dead: number[]) {
  const ks: number[] = [];
  for (let k = 0; k < NUM_COMBOS; k++) {
    if (range[k] > 0 && !dead.includes(COMBO_C1[k]) && !dead.includes(COMBO_C2[k])) ks.push(k);
  }
  return ks;
}

/** Exact 2-player range-vs-range equity with card removal. Needs board of 3-5 cards. */
export function exactEquity2(a: Range, b: Range, board: number[], dead: number[] = []): EquityResult {
  if (board.length < 3) throw new Error('exactEquity2 needs a flop');
  const known = [...board, ...dead];
  const players = [liveCombos(a, known), liveCombos(b, known)];
  const weights = [a, b];
  const deck: number[] = [];
  for (let c = 0; c < 52; c++) if (!known.includes(c)) deck.push(c);
  const need = 5 - board.length;
  const completions: number[][] = [];
  if (need === 0) completions.push([]);
  else if (need === 1) for (const c of deck) completions.push([c]);
  else for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) completions.push([deck[i], deck[j]]);

  const win = [new Float64Array(NUM_COMBOS), new Float64Array(NUM_COMBOS)];
  const tie = [new Float64Array(NUM_COMBOS), new Float64Array(NUM_COMBOS)];
  const tot = [new Float64Array(NUM_COMBOS), new Float64Array(NUM_COMBOS)];
  const seven = new Uint8Array(7);
  const str = [new Int32Array(NUM_COMBOS), new Int32Array(NUM_COMBOS)];
  const cLess = new Float64Array(52), cLe = new Float64Array(52), cAll = new Float64Array(52);

  for (const comp of completions) {
    const full = [...board, ...comp];
    for (let i = 0; i < 5; i++) seven[i + 2] = full[i];
    const live: number[][] = [[], []];
    for (let p = 0; p < 2; p++) {
      for (const k of players[p]) {
        const c1 = COMBO_C1[k], c2 = COMBO_C2[k];
        if (comp.includes(c1) || comp.includes(c2)) continue;
        seven[0] = c1; seven[1] = c2;
        str[p][k] = evaluate(seven, 7);
        live[p].push(k);
      }
      live[p].sort((x, y) => str[p][x] - str[p][y]);
    }
    for (let p = 0; p < 2; p++) {
      const o = 1 - p, opp = live[o], wo = weights[o];
      cLess.fill(0); cLe.fill(0); cAll.fill(0);
      let sAll = 0;
      for (const k of opp) { const w = wo[k]; sAll += w; cAll[COMBO_C1[k]] += w; cAll[COMBO_C2[k]] += w; }
      let i = 0, j = 0, sLess = 0, sLe = 0;
      for (const h of live[p]) {
        const s = str[p][h];
        while (i < opp.length && str[o][opp[i]] < s) { const k = opp[i++], w = wo[k]; sLess += w; cLess[COMBO_C1[k]] += w; cLess[COMBO_C2[k]] += w; }
        while (j < opp.length && str[o][opp[j]] <= s) { const k = opp[j++], w = wo[k]; sLe += w; cLe[COMBO_C1[k]] += w; cLe[COMBO_C2[k]] += w; }
        const c1 = COMBO_C1[h], c2 = COMBO_C2[h];
        const same = wo[h]; // identical combo: counted in both card sums, has equal strength
        const less = sLess - cLess[c1] - cLess[c2];
        const le = sLe - cLe[c1] - cLe[c2] + same;
        const all = sAll - cAll[c1] - cAll[c2] + same;
        win[p][h] += less; tie[p][h] += le - less; tot[p][h] += all;
      }
    }
  }
  const res: EquityResult = { equity: [0, 0], win: [0, 0], tie: [0, 0], perHand: [], exact: true };
  for (let p = 0; p < 2; p++) {
    const per = new Float32Array(NUM_COMBOS).fill(NaN);
    let W = 0, T = 0, N = 0;
    for (const h of players[p]) {
      if (tot[p][h] <= 0) continue;
      const w = weights[p][h];
      per[h] = (win[p][h] + tie[p][h] / 2) / tot[p][h];
      W += w * win[p][h]; T += w * tie[p][h]; N += w * tot[p][h];
    }
    res.perHand!.push(per);
    res.win[p] = N ? W / N : 0; res.tie[p] = N ? T / N : 0;
    res.equity[p] = res.win[p] + res.tie[p] / 2;
  }
  return res;
}

/** Monte Carlo equity for 2-6 players. */
export function monteCarloEquity(ranges: Range[], board: number[], dead: number[] = [], samples = 200_000, seed = 12345): EquityResult {
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const known = [...board, ...dead];
  const n = ranges.length;
  const pools = ranges.map((r) => {
    const ks = liveCombos(r, known);
    const cum = new Float64Array(ks.length);
    let acc = 0;
    ks.forEach((k, i) => { acc += r[k]; cum[i] = acc; });
    if (!ks.length) throw new Error('A range has no live combos');
    return { ks, cum, total: acc };
  });
  const pick = (p: number) => {
    const { ks, cum, total } = pools[p];
    const x = rnd() * total;
    let lo = 0, hi = ks.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < x) lo = mid + 1; else hi = mid; }
    return ks[lo];
  };
  const win = new Float64Array(n), tie = new Float64Array(n), eq = new Float64Array(n);
  const used = new Uint8Array(52);
  const seven = new Uint8Array(7);
  const hands = new Int32Array(n), vals = new Int32Array(n);
  let done = 0, attempts = 0;
  while (done < samples && attempts < samples * 50) {
    attempts++;
    used.fill(0);
    for (const c of known) used[c] = 1;
    let ok = true;
    for (let p = 0; p < n && ok; p++) {
      const k = pick(p);
      if (used[COMBO_C1[k]] || used[COMBO_C2[k]]) ok = false;
      else { used[COMBO_C1[k]] = used[COMBO_C2[k]] = 1; hands[p] = k; }
    }
    if (!ok) continue;
    for (let i = 0; i < board.length; i++) seven[2 + i] = board[i];
    for (let i = board.length; i < 5; i++) {
      let c: number;
      do { c = (rnd() * 52) | 0; } while (used[c]);
      used[c] = 1; seven[2 + i] = c;
    }
    let best = -1, nb = 0;
    for (let p = 0; p < n; p++) {
      seven[0] = COMBO_C1[hands[p]]; seven[1] = COMBO_C2[hands[p]];
      vals[p] = evaluate(seven, 7);
      if (vals[p] > best) { best = vals[p]; nb = 1; } else if (vals[p] === best) nb++;
    }
    for (let p = 0; p < n; p++) if (vals[p] === best) {
      if (nb === 1) win[p]++; else tie[p]++;
      eq[p] += 1 / nb;
    }
    done++;
  }
  if (!done) throw new Error('Ranges are fully blocked by each other or the board');
  return {
    equity: [...eq].map((x) => x / done), win: [...win].map((x) => x / done), tie: [...tie].map((x) => x / done),
    exact: false, samples: done,
  };
}

export function computeEquity(ranges: Range[], board: number[], dead: number[] = [], samples = 200_000): EquityResult {
  if (ranges.length === 2 && board.length >= 3) return exactEquity2(ranges[0], ranges[1], board, dead);
  return monteCarloEquity(ranges, board, dead, samples);
}
