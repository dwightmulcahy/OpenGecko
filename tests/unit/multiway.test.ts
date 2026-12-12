import { describe, expect, it } from 'vitest';
import { COMBO_C1, COMBO_C2, parseCards } from '../../src/engine/cards';
import { evaluate } from '../../src/engine/evaluator';
import { parseRange } from '../../src/engine/range';
import { MultiwaySolver, sidePots, type MultiwayConfig } from '../../src/engine/multiway';
import { parseSizes } from '../../src/engine/solver';

const sz = (bet: string, raise = '') => ({ bet: parseSizes(bet, false), raise: parseSizes(raise, true) });
function cfg(board: string, r0: string, r1: string, r2: string, extra: Partial<MultiwayConfig> = {}): MultiwayConfig {
  return { board: parseCards(board), ranges: [parseRange(r0), parseRange(r1), parseRange(r2)], startingPot: 30, effectiveStack: 100,
    sizes: [sz('50'), sz('50'), sz('50')], raiseCap: 0, ...extra };
}
type N = { t: number; player?: number; actions?: { label: string }[]; children?: N[]; live?: number; pot?: number };

describe('3-way river solver', () => {
  it('builds a three-player tree: order, folds that continue the hand, street closure', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', 'AA', 'QQ', 'JJ'));
    const root = s.root as N;
    expect(root.player).toBe(0);
    expect(root.actions!.map((a) => a.label)).toEqual(['Check', 'Bet 15']);
    const p1 = root.children![0], p2 = p1.children![0];
    expect([p1.player, p2.player]).toEqual([1, 2]);
    expect(p2.children![0].t).toBe(1); // check-check-check → showdown
    const afterBet = root.children![1];
    expect(afterBet.player).toBe(1);
    expect(afterBet.actions!.map((a) => a.label)).toEqual(['Fold', 'Call']);
    const p1Folds = afterBet.children![0];
    expect(p1Folds.player).toBe(2); // the hand continues with two players
    const bothFold = p1Folds.children![0] as N;
    expect([bothFold.t, bothFold.live]).toEqual([1, 0b001]);
    const callCall = afterBet.children![1].children![1] as N;
    expect([callCall.t, callCall.live, callCall.pot]).toEqual([1, 0b111, 75]); // 30 + 3 × 15
    expect(s.triples).toBe(6 * 6 * 6);
  });

  it('a hand that can never win always folds to a bet (dominated)', () => {
    // board KK J 7 4: player 1 holds 32o (its kicker never plays); both opponents hold AA or QQ
    const s = new MultiwaySolver(cfg('Ks Kd Jc 7h 4s', 'AA,QQ', '32o', 'AA,QQ'));
    s.solve(400, 0.01);
    const walk = (path: number[]): void => {
      const { node, reach, strategy } = s.nodeInfo(path);
      const nd = node as unknown as N;
      if (nd.t !== 0) return;
      if (nd.player === 1 && nd.actions![0].label === 'Fold') {
        const n = s.hands[1].length;
        let fold = 0, tot = 0;
        for (let h = 0; h < n; h++) { tot += reach[1][h]; fold += reach[1][h] * strategy![h]; }
        if (tot > 0) expect(fold / tot).toBeGreaterThan(0.999);
      }
      nd.actions!.forEach((_, a) => walk([...path, a]));
    };
    walk([]);
  });

  it('conserves chips: the three root values sum to zero', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', 'KQ,99,55,QJs', 'AK,KJ,T9s,66', 'AQ,KT,87s,33', { sizes: [sz('50,100'), sz('50', '3x'), sz('75', '3x')], raiseCap: 1 }));
    s.solve(200, 0.5);
    const v = s.rootValues();
    expect(v[0] + v[1] + v[2]).toBeCloseTo(0, 3);
  });

  it('converges and reports exploitability per player', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', 'KQ,99,55,QJs', 'AK,KJ,T9s,66', 'AQ,KT,87s,33', { sizes: [sz('50'), sz('50', '3x'), sz('75', '3x')], raiseCap: 1 }));
    const first = (s.solve(20, 0, undefined, 20)).exploitability;
    const res = s.solve(600, 0.3);
    expect(res.exploitability).toHaveLength(3);
    expect(Math.max(...res.exploitability)).toBeLessThan(Math.max(...first));
    expect(res.exploitabilityPct).toBeLessThan(1);
  });

  it('action EVs are finite for held hands; quads never fold', () => {
    const s = new MultiwaySolver(cfg('7c 7d 7h 2s 3c', '7sAs,7sKs', 'KK,QQ', 'JJ,TT', { sizes: [sz('50'), sz('50'), sz('50')] }));
    s.solve(300, 0.05);
    const evs = s.actionEVs([]);
    expect(evs).toHaveLength(2);
    for (const e of evs) for (const x of e) expect(Number.isFinite(x)).toBe(true);
    // check, check, bet → player 0 faces a bet with quads: never folds
    const { node, reach, strategy } = s.nodeInfo([0, 0, 1]);
    const nd = node as unknown as N;
    expect([nd.player, nd.actions![0].label]).toEqual([0, 'Fold']);
    const n = s.hands[0].length;
    let fold = 0, tot = 0;
    for (let h = 0; h < n; h++) { tot += reach[0][h]; fold += reach[0][h] * strategy![h]; }
    expect(fold / tot).toBeLessThan(0.001);
  });

  it('rejects bad input and reports a memory estimate', () => {
    expect(() => new MultiwaySolver(cfg('Ks9d', 'AA', 'QQ', 'JJ'))).toThrow(/3–5 board cards/);
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h2s', 'AA', 'AA', 'AA'))).toThrow(/compatible/);
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h2s', 'KsKh', 'QQ', 'JJ'))).toThrow(/empty/);
    expect(new MultiwaySolver(cfg('Ks9d5c3h2s', 'AA', 'QQ', 'JJ')).memoryEstimate()).toBeGreaterThan(0);
  });
});

describe('3-way showdown sweep (issue #52)', () => {
  // brute force: enumerate card-disjoint triples
  function brute(s: MultiwaySolver, live: number, inv: [number, number, number], p: number, reach: Float32Array[]) {
    const H = s.hands, pot = inv[0] + inv[1] + inv[2], out = new Float64Array(H[p].length);
    const o1 = (p + 1) % 3, o2 = (p + 2) % 3;
    const cards = (k: number) => [COMBO_C1[k], COMBO_C2[k]];
    const st = (q: number, i: number) => evaluate([...cards(H[q][i]), ...s.cfg.board]);
    for (let h = 0; h < H[p].length; h++) for (let j = 0; j < H[o1].length; j++) for (let k = 0; k < H[o2].length; k++) {
      const cs = [...cards(H[p][h]), ...cards(H[o1][j]), ...cards(H[o2][k])];
      if (new Set(cs).size !== 6) continue;
      const w = reach[o1][j] * reach[o2][k];
      const str: Record<number, number> = { [p]: st(p, h), [o1]: st(o1, j), [o2]: st(o2, k) };
      const lv = [0, 1, 2].filter((q) => live & (1 << q));
      // pay out chip by chip from the bottom: each slice of every player's investment goes to the
      // best live hand among players who put in at least that much (independent of sidePots())
      let u = -inv[p];
      const cuts = [...new Set([0, ...inv, ...lv.map((q) => inv[q])])].sort((x, y) => x - y);
      for (let c = 1; c < cuts.length; c++) {
        const lo = cuts[c - 1], hi = cuts[c];
        const slice = [0, 1, 2].reduce((t, q) => t + Math.max(0, Math.min(inv[q], hi) - lo), 0);
        let elig = lv.filter((q) => inv[q] >= hi);
        if (!elig.length) elig = lv.filter((q) => inv[q] === Math.max(...lv.map((x) => inv[x]))); // folded excess: top live investor
        if (!elig.includes(p)) continue;
        const best = Math.max(...elig.map((q) => str[q])), win = elig.filter((q) => str[q] === best);
        if (elig.length === 1 || win.includes(p)) u += slice / (elig.length === 1 ? 1 : win.length);
      }
      void pot;
      out[h] += w * u;
    }
    return out;
  }
  it('matches triple enumeration for every live set and player, with random reach', () => {
    // overlapping ranges with shared cards and ties (paired board, same hands in several ranges)
    const s = new MultiwaySolver(cfg('Kd9d5c5h2s', 'AK,KQs,99,55,A5s,QJs,T9s', 'KQ,KJs,99,A9s,T9s,JTs,QJs,76s', 'AK,KQs,AQs,T9s,J9s,98s,55'));
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let trial = 0; trial < 3; trial++) {
      const reach = s.hands.map((hs) => Float32Array.from(hs, () => (rnd() < 0.15 ? 0 : rnd())));
      for (const live of [0b111, 0b011, 0b101, 0b110, 0b001, 0b010, 0b100]) for (let p = 0; p < 3; p++) {
        const inv: [number, number, number] = [10 + 5 * trial, 25, 40];
        const got = s.showdownValues(live, inv, p, reach), want = brute(s, live, inv, p, reach);
        for (let h = 0; h < got.length; h++) expect(got[h]).toBeCloseTo(want[h], 2);
      }
    }
  }, 60_000); // brute force over triples: ~5 s on CI runners
  it('counts compatible triples exactly', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', 'AK,QQ', 'AQ,KQ', 'AJ,QJ'));
    const ones = s.hands.map((hs) => new Float32Array(hs.length).fill(1));
    const want = brute(s, 0b001, [0, 0, 0], 0, ones).reduce((a, b) => a + b, 0); // pot 0: each triple counts 0, so count separately
    let n = 0;
    for (const a of s.hands[0]) for (const b of s.hands[1]) for (const c of s.hands[2]) if (new Set([COMBO_C1[a], COMBO_C2[a], COMBO_C1[b], COMBO_C2[b], COMBO_C1[c], COMBO_C2[c]]).size === 6) n++;
    expect(want).toBe(0);
    expect(s.triples).toBe(n);
  });
});

describe('3-way turn (issue #52)', () => {
  type T = { t: number; cards?: number[]; children?: T[]; player?: number; actions?: { label: string }[]; card?: number };
  const turn = () => new MultiwaySolver(cfg('Ks9d5c3h', 'AK,KQs,99,A5s,QJs', 'KQ,KJs,A9s,T9s,JTs', 'AK,AQs,T9s,J9s,98s'));
  it('deals the river after the turn closes: one subtree per unseen card', () => {
    const s = turn(), root = s.root as T;
    const ccc = root.children![0].children![0].children![0];
    expect(ccc.t).toBe(2); // chance
    expect(ccc.cards).toHaveLength(48);
    expect(ccc.children![0].player).toBe(0);
    s.step();
    expect(s.nodeInfo([0, 0, 0, ccc.cards![0]]).board).toHaveLength(5);
    // a fold to one player ends the hand on the turn
    const betFoldFold = root.children![1].children![0].children![0];
    expect(betFoldFold.t).toBe(1);
  });
  it('check-down values match enumeration over triples and river cards', () => {
    // no bets: every hand checks to showdown, so root values are pure equity × pot − investment
    const board = 'Ks9d5c3h', r = ['AK,KQs,99,A5s', 'KQ,KJs,A9s,T9s', 'AK,AQs,T9s,J9s'];
    const s = new MultiwaySolver(cfg(board, r[0], r[1], r[2], { sizes: [sz(''), sz(''), sz('')] }));
    const b = parseCards(board), H = s.hands, want = [0, 0, 0];
    let total = 0;
    for (const a of H[0]) for (const c of H[1]) for (const d of H[2]) {
      const cs = [COMBO_C1[a], COMBO_C2[a], COMBO_C1[c], COMBO_C2[c], COMBO_C1[d], COMBO_C2[d]];
      if (new Set(cs).size !== 6) continue;
      for (let rc = 0; rc < 52; rc++) {
        if (b.includes(rc) || cs.includes(rc)) continue;
        const st = [a, c, d].map((k) => evaluate([COMBO_C1[k], COMBO_C2[k], ...b, rc])), best = Math.max(...st), win = st.filter((x) => x === best).length;
        total++;
        for (let q = 0; q < 3; q++) want[q] += (st[q] === best ? 30 / win : 0) - 10;
      }
    }
    s.step();
    const got = s.rootValues();
    for (let q = 0; q < 3; q++) expect(got[q]).toBeCloseTo(want[q] / total, 3);
  });
  it('conserves chips and converges for every player', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c3h', 'AK,99,A5s', 'KQ,A9s,T9s', 'AK,AQs,98s'));
    s.solve(30, 0);
    const rv = s.rootValues();
    expect(Math.abs(rv[0] + rv[1] + rv[2])).toBeLessThan(1e-3);
    const ex = s.exploitability();
    for (const e of ex) expect(e).toBeLessThan(0.03 * 30);
    // EVs are finite for hands in range at the root, and normalized like chips per hand
    const evs = s.actionEVs([]);
    expect(evs[0].some((x) => Number.isFinite(x))).toBe(true);
  }, 60_000);
});

describe('unequal stacks and side pots (issue #51)', () => {
  it('splits main and side pots by investment level', () => {
    // short stack all-in for 10 behind (12 in), both deep players put in 42
    expect(sidePots(0b111, [12, 42, 42])).toEqual([{ amount: 36, mask: 0b111 }, { amount: 60, mask: 0b110 }]);
    // P2 folds after putting in 20: its chips feed both layers it reached
    expect(sidePots(0b011, [12, 42, 20])).toEqual([{ amount: 36, mask: 0b011 }, { amount: 38, mask: 0b010 }]);
    // equal investments: one pot
    expect(sidePots(0b111, [20, 20, 20])).toEqual([{ amount: 60, mask: 0b111 }]);
  });
  const short = () => new MultiwaySolver(cfg('Ks9d5c3h2s', 'AK,KQs,99,A5s,QJs,T9s', 'KQ,KJs,A9s,T9s,JTs,99', 'AK,AQs,T9s,J9s,98s,55',
    { startingPot: 6, stacks: [10, 50, 50], sizes: [sz('allin'), sz('50', 'allin'), sz('50', 'allin')], raiseCap: 1 }));
  it('caps the short stack and lets the deep players keep betting', () => {
    const s = short(), root = s.root as N;
    expect(root.actions!.map((a) => a.label)).toEqual(['Check', 'All-in 10']);
    const vsShove = root.children![1] as N; // P1 facing the short all-in
    expect(vsShove.actions!.map((a) => a.label)).toEqual(['Fold', 'Call', 'All-in 50']);
    const p2 = vsShove.children![1] as N; // P1 called; P2 can still raise to isolate P1
    expect(p2.player).toBe(2);
    expect(p2.actions!.map((a) => a.label)).toEqual(['Fold', 'Call', 'All-in 50']);
    // short all-in, P1 folds: P2 can't raise (only the short stack is left to respond, and it's all-in)
    const p2b = vsShove.children![0] as N;
    expect(p2b.actions!.map((a) => a.label)).toEqual(['Fold', 'Call']);
    // check, P1 bets 50% of 6 = 3: P2 can shove over it (P1 can still respond)
    const p2c = (root.children![0] as N).children![1] as N;
    expect(p2c.actions!.map((a) => a.label)).toEqual(['Fold', 'Call', 'All-in 50']);
  });
  it('conserves chips and converges with a short stack', () => {
    const s = short();
    const r = s.solve(300, 0.3);
    const rv = s.rootValues();
    expect(Math.abs(rv[0] + rv[1] + rv[2])).toBeLessThan(1e-3);
    expect(r.exploitabilityPct).toBeLessThan(0.5);
  }, 60_000);
});

describe('3-way flop (issue #52)', () => {
  it('check-down values match enumeration over triples and every turn and river', () => {
    const board = 'Ks9d5c', r = ['AK,99', 'KQs,T9s', 'AQs,55'];
    const s = new MultiwaySolver(cfg(board, r[0], r[1], r[2], { sizes: [sz(''), sz(''), sz('')] }));
    const b = parseCards(board), H = s.hands, want = [0, 0, 0];
    let total = 0;
    for (const a of H[0]) for (const c of H[1]) for (const d of H[2]) {
      const cs = [COMBO_C1[a], COMBO_C2[a], COMBO_C1[c], COMBO_C2[c], COMBO_C1[d], COMBO_C2[d]];
      if (new Set(cs).size !== 6) continue;
      for (let t = 0; t < 52; t++) for (let rc = 0; rc < 52; rc++) {
        if (t === rc || b.includes(t) || b.includes(rc) || cs.includes(t) || cs.includes(rc)) continue;
        const st = [a, c, d].map((k) => evaluate([COMBO_C1[k], COMBO_C2[k], ...b, t, rc])), best = Math.max(...st), win = st.filter((x) => x === best).length;
        total++;
        for (let q = 0; q < 3; q++) want[q] += (st[q] === best ? 30 / win : 0) - 10;
      }
    }
    s.step();
    const got = s.rootValues();
    for (let q = 0; q < 3; q++) expect(got[q]).toBeCloseTo(want[q] / total, 3);
  }, 60_000);
  it('samples runouts: fixed cards per street, chips conserved, converges', () => {
    const s = new MultiwaySolver(cfg('Ks9d5c', 'AK,99,A5s,QJs', 'KQ,A9s,T9s,JTs', 'AQs,T9s,98s,55',
      { sizes: [sz('50'), sz('50'), sz('50')], runouts: { turns: 3, rivers: 2, seed: 7 } }));
    type T = { t: number; cards?: number[]; children?: T[] };
    const root = s.root as T, flopChance = root.children![0].children![0].children![0];
    expect(flopChance.t).toBe(2);
    expect(flopChance.cards).toHaveLength(3);
    const turnChance = flopChance.children![0].children![0].children![0].children![0];
    expect(turnChance.cards).toHaveLength(2);
    const r = s.solve(150, 0.5);
    const rv = s.rootValues();
    expect(Math.abs(rv[0] + rv[1] + rv[2])).toBeLessThan(1e-3);
    expect(r.exploitabilityPct).toBeLessThan(1);
  }, 120_000);
});

describe('3-way ICM (issue #61)', () => {
  const R = ['AK,KQs,99,A5s,QJs,T9s', 'KQ,KJs,A9s,T9s,JTs,99', 'AK,AQs,T9s,J9s,98s,55'];
  it('winner-take-all payouts reproduce chip EV', () => {
    const base: Partial<MultiwayConfig> = { startingPot: 6, effectiveStack: 30, sizes: [sz('50,allin'), sz('50,allin'), sz('50,allin')], raiseCap: 1 };
    const chip = new MultiwaySolver(cfg('Ks9d5c3h2s', R[0], R[1], R[2], base));
    const icm = new MultiwaySolver(cfg('Ks9d5c3h2s', R[0], R[1], R[2], { ...base, icm: { stacks: [30, 30, 30], payouts: [1], players: [0, 1, 2] } }));
    for (let i = 0; i < 20; i++) { chip.step(); icm.step(); }
    const a = chip.rootValues(), b = icm.rootValues();
    for (let q = 0; q < 3; q++) expect(b[q]).toBeCloseTo(a[q], 3);
  });
  it('matches Malmuth–Harville by hand with a side pot and a fourth player out of the hand', async () => {
    const { icm } = await import('../../src/engine/icm');
    // table: P0 20 behind, P1 50, P2 50, a fourth player with 30; pot 6 (2 each); payouts 50/30/20
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', R[0], R[1], R[2], { startingPot: 6, effectiveStack: 50, sizes: [sz('allin'), sz('allin'), sz('allin')], raiseCap: 1,
      icm: { stacks: [20, 50, 50, 30], payouts: [50, 30, 20], players: [0, 1, 2] } }));
    const before = icm([22, 52, 52, 30], [50, 30, 20]), scale = 156 / 100;
    // P0 all-in (22 in), P1 and P2 call and then put in 40 more each: main pot 66, side pot 40
    const inv: [number, number, number] = [22, 42, 42];
    // P0 best, P2 second: P0 takes 66, P2 the side pot 40
    let st = [66, 52 - 42 + 0, 52 - 42 + 40, 30];
    let eq = icm(st, [50, 30, 20]);
    let got = s.icmOutcome(0b111, inv, [3, 1, 2]);
    for (let q = 0; q < 3; q++) expect(got[q]).toBeCloseTo((eq[q] - before[q]) * scale, 6);
    // P1 and P2 tie for best: they split both pots; P0 busts
    st = [0, 10 + 53, 10 + 53, 30];
    eq = icm(st, [50, 30, 20]);
    got = s.icmOutcome(0b111, inv, [1, 2, 2]);
    for (let q = 0; q < 3; q++) expect(got[q]).toBeCloseTo((eq[q] - before[q]) * scale, 6);
    // P2 folded after 2 in: P0 vs P1 for 22+22+2 main, P1 gets 20 back uncalled
    got = s.icmOutcome(0b011, [22, 42, 2], [1, 2, 0]);
    st = [0, 52 - 42 + 46 + 20, 50, 30];
    eq = icm(st, [50, 30, 20]);
    for (let q = 0; q < 3; q++) expect(got[q]).toBeCloseTo((eq[q] - before[q]) * scale, 6);
  });
  it('converges under ICM (per player) and refuses non-river boards', () => {
    const t = { stacks: [25, 12, 40, 18], payouts: [50, 30, 20], players: [0, 1, 2] as [number, number, number] };
    const s = new MultiwaySolver(cfg('Ks9d5c3h2s', R[0], R[1], R[2], { startingPot: 6, effectiveStack: 40, sizes: [sz('50,allin'), sz('50,allin'), sz('50,allin')], raiseCap: 1, icm: t }));
    const r = s.solve(300, 0.5);
    expect(r.exploitabilityPct).toBeLessThan(0.5);
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h', R[0], R[1], R[2], { icm: t }))).toThrow(/river only/);
  }, 60_000);
});
