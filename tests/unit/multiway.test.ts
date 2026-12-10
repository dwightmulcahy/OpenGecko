import { describe, expect, it } from 'vitest';
import { parseCards } from '../../src/engine/cards';
import { parseRange } from '../../src/engine/range';
import { MultiwaySolver, type MultiwayConfig } from '../../src/engine/multiway';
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
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h', 'AA', 'QQ', 'JJ'))).toThrow(/river/);
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h2s', 'AA', 'AA', 'AA'))).toThrow(/compatible/);
    expect(() => new MultiwaySolver(cfg('Ks9d5c3h2s', 'KsKh', 'QQ', 'JJ'))).toThrow(/empty/);
    expect(new MultiwaySolver(cfg('Ks9d5c3h2s', 'AA', 'QQ', 'JJ')).memoryEstimate()).toBeGreaterThan(0);
  });
});
