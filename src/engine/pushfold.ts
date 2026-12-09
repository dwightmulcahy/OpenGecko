/*
 * 3-handed push/fold equilibrium (BTN, SB, BB) under chip EV or ICM.
 * Strategies are per hand class (169). Solved by fictitious play over best responses.
 * The BB may overcall a BTN shove that the SB called (3-way all-in, with side pots). 3-way pot
 * equity is estimated from the three pairwise equities (product model), which is accurate enough
 * for this rare, very tight node.
 */
import { CLASS_COMBOS } from './cards';
import { icm } from './icm';
import { EQUITY_B64, PAIRS_B64 } from '../data/preflopEquity';

const N = 169;
function decode<T extends Uint8Array | Uint16Array>(b64: string, ctor: new (b: ArrayBuffer) => T): T {
  const bin = atob(b64), u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new ctor(u8.buffer);
}
let EQ: Float32Array | null = null, PAIRS: Uint8Array | null = null;
function tables() {
  if (!EQ) {
    const q = decode(EQUITY_B64, Uint16Array);
    EQ = Float32Array.from(q, (x) => x / 65535);
    PAIRS = decode(PAIRS_B64, Uint8Array);
  }
  return { EQ: EQ!, PAIRS: PAIRS! };
}
/** All-in equity of class i against class j (0..1). */
export const classEquity = (i: number, j: number) => tables().EQ[i * N + j];
const COMBOS = CLASS_COMBOS.map((c) => c.length);

export type PFNode = 'btnPush' | 'sbCallVsBtn' | 'bbCallVsBtn' | 'sbPush' | 'bbCallVsSb' | 'bbOvercall';
export const PF_NODES: PFNode[] = ['btnPush', 'sbCallVsBtn', 'bbCallVsBtn', 'sbPush', 'bbCallVsSb', 'bbOvercall'];
export const PF_NODE_INFO: Record<PFNode, { hero: 0 | 1 | 2; act: 'Push' | 'Call'; label: string }> = {
  btnPush: { hero: 0, act: 'Push', label: 'BTN first in' },
  sbCallVsBtn: { hero: 1, act: 'Call', label: 'SB vs BTN shove' },
  bbCallVsBtn: { hero: 2, act: 'Call', label: 'BB vs BTN shove' },
  sbPush: { hero: 1, act: 'Push', label: 'SB first in' },
  bbCallVsSb: { hero: 2, act: 'Call', label: 'BB vs SB shove' },
  bbOvercall: { hero: 2, act: 'Call', label: 'BB vs BTN shove and SB call' },
};

export interface PFConfig {
  stacks: [number, number, number]; payouts: number[]; mode: 'icm' | 'chip'; sb?: number; bb?: number;
  /** Let the BB overcall (3-way all-ins). Default true. */
  overcalls?: boolean;
}
export interface PFResult {
  strategy: Record<PFNode, Float32Array>;           // probability of Push/Call per class
  ev: Record<PFNode, [Float32Array, Float32Array]>; // [EV of fold, EV of push/call] per class
  /** Equity needed to call (break-even), per calling node. */
  required: Partial<Record<PFNode, number>>;
}

export function solvePushFold(cfg: PFConfig, iterations = 400): PFResult {
  const { EQ, PAIRS } = tables();
  const S = cfg.stacks, sb = Math.min(cfg.sb ?? 0.5, S[1]), bb = Math.min(cfg.bb ?? 1, S[2]);
  const value = (st: number[]) => (cfg.mode === 'chip' ? st.slice() : icm(st, cfg.payouts));
  const posted = [0, sb, bb];

  // Final stacks for each outcome.
  const walk = (winner: number, losers: number[]) => {
    const st = S.slice();
    for (const l of losers) { st[l] -= posted[l]; st[winner] += posted[l]; }
    return st;
  };
  const allin = (w: number, l: number, dead: number) => {
    const e = Math.min(S[w], S[l]);
    const st = S.slice();
    st[w] += e; st[l] -= e;
    st[dead] -= posted[dead]; st[w] += posted[dead];
    return st;
  };
  // 3-way all-in: everyone puts in up to the second-largest stack; main pot 3×smallest,
  // side pot between the two larger stacks. Values memoised by (main winner, side winner).
  const order = [0, 1, 2].sort((a, b) => S[a] - S[b]);
  const [small, mid, big] = order;
  const cap = S[mid];
  const tri3: Record<string, number[]> = {};
  const triValue = (wMain: number, wSide: number) => {
    const key = `${wMain}${wSide}`;
    if (!tri3[key]) {
      const st = S.map((x) => x - Math.min(x, cap));
      st[wMain] += 3 * S[small];
      st[wSide] += 2 * (cap - S[small]);
      tri3[key] = value(st);
    }
    return tri3[key];
  };
  /** Expected values of a 3-way all-in from pairwise equities e01, e02, e12 (row player wins). */
  const threeWay = (e01: number, e02: number, e12: number) => {
    const a = e01 * e02, b = (1 - e01) * e12, c = (1 - e02) * (1 - e12);
    const t = a + b + c || 1;
    const pMain = [a / t, b / t, c / t];
    const pair = (x: number, y: number) => { // P(x beats y)
      const [lo, hi] = x < y ? [x, y] : [y, x];
      const e = lo === 0 ? (hi === 1 ? e01 : e02) : e12;
      return x === lo ? e : 1 - e;
    };
    const out = [0, 0, 0];
    for (let w = 0; w < 3; w++) {
      if (!pMain[w]) continue;
      const sides = w === small ? [[mid, pair(mid, big)], [big, 1 - pair(mid, big)]] as const : [[w, 1]] as const;
      for (const [sw, ps] of sides) {
        const v = triValue(w, sw);
        for (let k = 0; k < 3; k++) out[k] += pMain[w] * ps * v[k];
      }
    }
    return out;
  };
  const overcalls = cfg.overcalls !== false;

  const V = {
    btnWalk: value(walk(0, [1, 2])),
    btnBeatsSb: value(allin(0, 1, 2)), sbBeatsBtn: value(allin(1, 0, 2)),
    btnBeatsBb: value(allin(0, 2, 1)), bbBeatsBtn: value(allin(2, 0, 1)),
    sbSteal: value(walk(1, [2])), bbWalk: value(walk(2, [1])),
    sbBeatsBb: value(allin(1, 2, 0)), bbBeatsSb: value(allin(2, 1, 0)),
  };

  const strat = Object.fromEntries(PF_NODES.map((n) => [n, new Float32Array(N).fill(0.5)])) as Record<PFNode, Float32Array>;
  if (!overcalls) strat.bbOvercall.fill(0);
  const ev = Object.fromEntries(PF_NODES.map((n) => [n, [new Float32Array(N), new Float32Array(N)]])) as Record<PFNode, [Float32Array, Float32Array]>;

  /** P(opponent continues) and hero equity vs the continuing range, given hero class h. */
  const vs = (h: number, s: Float32Array) => {
    let w = 0, c = 0, e = 0;
    for (let j = 0; j < N; j++) {
      const pw = PAIRS[h * N + j];
      if (!pw) continue;
      w += pw;
      const x = pw * s[j];
      c += x; e += x * EQ[h * N + j];
    }
    return { q: w ? c / w : 0, e: c ? e / c : 0.5 };
  };
  /** Range-vs-range aggregate: P(B continues | A acted) and A's equity when called. */
  const agg = (a: Float32Array, b: Float32Array) => {
    let wa = 0, cont = 0, eq = 0;
    for (let i = 0; i < N; i++) {
      const ai = COMBOS[i] * a[i];
      if (!ai) continue;
      wa += ai;
      const r = vs(i, b);
      cont += ai * r.q; eq += ai * r.q * r.e;
    }
    return { pA: wa / 1326, q: wa ? cont / wa : 0, e: cont ? eq / cont : 0.5 };
  };
  const mix = (p: number, a: number[], b: number[]) => a.map((x, k) => p * x + (1 - p) * b[k]);

  const evaluate = () => {
    // Subgame values that don't depend on the deciding player's own hand
    const sbVsBb = agg(strat.sbPush, strat.bbCallVsSb);       // after BTN folds
    const btnVsBb = agg(strat.btnPush, strat.bbCallVsBtn);    // after BTN shoves, SB folds
    const subgameAfterBtnFold = mix(1 - sbVsBb.pA, V.bbWalk,
      mix(1 - sbVsBb.q, V.sbSteal, mix(sbVsBb.e, V.sbBeatsBb, V.bbBeatsSb)));
    const afterSbFoldVsBtn = mix(1 - btnVsBb.q, V.btnWalk, mix(btnVsBb.e, V.btnBeatsBb, V.bbBeatsBtn));
    // BTN shoves, SB calls: the BB overcalls with probability qOC (range level)
    const btnVsSbCall = agg(strat.btnPush, strat.sbCallVsBtn).e;
    const btnVsOc = agg(strat.btnPush, strat.bbOvercall).e;
    const sbCallVsOc = agg(strat.sbCallVsBtn, strat.bbOvercall).e;
    const qOC = overcalls ? agg(strat.bbOvercall, strat.bbOvercall).pA : 0;

    for (let h = 0; h < N; h++) {
      // BTN
      {
        const s1 = vs(h, strat.sbCallVsBtn), b1 = vs(h, strat.bbCallVsBtn);
        const oc = vs(h, strat.bbOvercall);
        const sbCalled = mix(qOC, threeWay(s1.e, oc.e, sbCallVsOc), mix(s1.e, V.btnBeatsSb, V.sbBeatsBtn));
        const bbStage = mix(b1.q, mix(b1.e, V.btnBeatsBb, V.bbBeatsBtn), V.btnWalk);
        ev.btnPush[1][h] = mix(s1.q, sbCalled, bbStage)[0];
        ev.btnPush[0][h] = subgameAfterBtnFold[0];
      }
      // SB facing BTN shove
      {
        const r = vs(h, strat.btnPush);
        const oc = vs(h, strat.bbOvercall);
        ev.sbCallVsBtn[1][h] = mix(qOC, threeWay(1 - r.e, btnVsOc, oc.e), mix(r.e, V.sbBeatsBtn, V.btnBeatsSb))[1];
        ev.sbCallVsBtn[0][h] = afterSbFoldVsBtn[1];
      }
      // BB facing BTN shove (SB folded)
      {
        const r = vs(h, strat.btnPush);
        ev.bbCallVsBtn[1][h] = mix(r.e, V.bbBeatsBtn, V.btnBeatsBb)[2];
        ev.bbCallVsBtn[0][h] = V.btnWalk[2];
      }
      // BB facing BTN shove and SB call: overcall (3-way) or fold
      {
        const b = vs(h, strat.btnPush), sCall = vs(h, strat.sbCallVsBtn);
        ev.bbOvercall[1][h] = threeWay(btnVsSbCall, 1 - b.e, 1 - sCall.e)[2];
        ev.bbOvercall[0][h] = mix(btnVsSbCall, V.btnBeatsSb, V.sbBeatsBtn)[2];
      }
      // SB first in
      {
        const r = vs(h, strat.bbCallVsSb);
        ev.sbPush[1][h] = mix(r.q, mix(r.e, V.sbBeatsBb, V.bbBeatsSb), V.sbSteal)[1];
        ev.sbPush[0][h] = V.bbWalk[1];
      }
      // BB facing SB shove
      {
        const r = vs(h, strat.sbPush);
        ev.bbCallVsSb[1][h] = mix(r.e, V.bbBeatsSb, V.sbBeatsBb)[2];
        ev.bbCallVsSb[0][h] = V.sbSteal[2];
      }
    }
  };

  for (let t = 1; t <= iterations; t++) {
    evaluate();
    const step = 1 / (t + 1);
    for (const n of PF_NODES) {
      if (n === 'bbOvercall' && !overcalls) continue;
      const s = strat[n], [f, a] = ev[n];
      for (let h = 0; h < N; h++) s[h] += ((a[h] > f[h] ? 1 : 0) - s[h]) * step;
    }
  }
  evaluate();
  // Break-even equity for calls: (V_fold - V_lose) / (V_win - V_lose)
  const req = (fold: number, win: number, lose: number) => (fold - lose) / (win - lose);
  const required: PFResult['required'] = {
    sbCallVsBtn: req(ev.sbCallVsBtn[0][0], V.sbBeatsBtn[1], V.btnBeatsSb[1]),
    bbCallVsBtn: req(V.btnWalk[2], V.bbBeatsBtn[2], V.btnBeatsBb[2]),
    bbCallVsSb: req(V.sbSteal[2], V.bbBeatsSb[2], V.sbBeatsBb[2]),
  };
  return { strategy: strat, ev, required };
}

/** Share of all hands (by combos) that take the push/call action. */
export const rangeShare = (s: Float32Array) => s.reduce((a, x, i) => a + x * COMBOS[i], 0) / 1326;
