import { describe, expect, it } from 'vitest';
import { parseCards, comboIndex, cardFromString, CLASS_COMBOS } from '../../src/engine/cards';
import { evaluate } from '../../src/engine/evaluator';
import { parseRange, rangeToString, comboCount } from '../../src/engine/range';
import { exactEquity2, monteCarloEquity } from '../../src/engine/equity';
import { PostflopSolver, parseSizes, type SolverConfig } from '../../src/engine/solver';

const ev = (s: string) => evaluate(parseCards(s));

describe('evaluator', () => {
  it('orders categories', () => {
    const hands = [
      'As Kd 9c 7h 4s 3d 2c', // high
      'As Ad 9c 7h 4s 3d 2c', // pair
      'As Ad 9c 9h 4s 3d 2c', // two pair
      'As Ad Ac 9h 4s 3d 2c', // trips
      'As Kd Qc Jh Ts 3d 2c', // straight
      'As 9s 7s 4s 2s 3d Kc', // flush
      'As Ad Ac 9h 9s 3d 2c', // boat
      'As Ad Ac Ah 9s 3d 2c', // quads
      '9s 8s 7s 6s 5s Ad Ac', // straight flush
    ].map(ev);
    for (let i = 1; i < hands.length; i++) expect(hands[i]).toBeGreaterThan(hands[i - 1]);
  });
  it('handles wheel and kickers', () => {
    expect(ev('As 2d 3c 4h 5s Kd Qc')).toBeLessThan(ev('2s 3d 4c 5h 6s Kd Qc'));
    expect(ev('As Ad Kc 7h 4s 3d 2c')).toBeGreaterThan(ev('As Ad Qc 7h 4s 3d 2c'));
    expect(ev('As Ad Kc Kh Qs 3d 2c')).toBe(ev('Ac Ah Kd Ks Qh 4d 2c'));
    expect(ev('As Ad Ac Kh Ks Kd 2c')).toBeGreaterThan(ev('Qs Qd Qc Kh Ks 9d 2c'));
    expect(ev('5s 4s 3s 2s As Kd Qc')).toBeGreaterThan(ev('Ks Qs Js 9s 7s Ad Ac'));
  });
});

describe('ranges', () => {
  it('parses standard syntax', () => {
    const r = parseRange('22+,AKs,AQo+,KTs-K8s,QQ:0.5');
    expect(comboCount(r)).toBeCloseTo(13 * 6 - 3 + 4 + 24 + 12, 5);
    expect(r[comboIndex(cardFromString('Qs'), cardFromString('Qh'))]).toBeCloseTo(0.5);
    const back = parseRange(rangeToString(r));
    expect(Array.from(back)).toEqual(Array.from(r));
    expect(CLASS_COMBOS.reduce((s, c) => s + c.length, 0)).toBe(1326);
  });
});

describe('equity', () => {
  it('AA vs KK preflop ≈ 81.9%', () => {
    const r = monteCarloEquity([parseRange('AA'), parseRange('KK')], [], [], 100_000);
    expect(r.equity[0]).toBeGreaterThan(0.80);
    expect(r.equity[0]).toBeLessThan(0.84);
  });
  it('exact flop equity matches Monte Carlo', () => {
    const board = parseCards('Ah7d2c');
    const a = parseRange('AKs,77'), b = parseRange('QQ,JTs');
    const ex = exactEquity2(a, b, board);
    const mc = monteCarloEquity([a, b], board, [], 200_000);
    expect(Math.abs(ex.equity[0] - mc.equity[0])).toBeLessThan(0.01);
    expect(ex.equity[0] + ex.equity[1]).toBeCloseTo(1, 5);
  });
});

function cfg(board: string, oop: string, ip: string, extra: Partial<SolverConfig> = {}): SolverConfig {
  const s = { bet: parseSizes('50,100', false), raise: parseSizes('2.5x', true) };
  return {
    board: parseCards(board), ranges: [parseRange(oop), parseRange(ip)], startingPot: 100, effectiveStack: 200,
    sizes: { flop: [s, s], turn: [s, s], river: [s, s] }, raiseCap: 2, ...extra,
  };
}

describe('solver', () => {
  it('converges on a river spot', () => {
    const solver = new PostflopSolver(cfg('Ks9d5c3h2s', 'KQ,99,55,QJ,AQ', 'AK,KJ,T9s,QTs,87s,66'));
    const res = solver.solve(400, 0.3);
    expect(res.exploitabilityPct).toBeLessThan(0.3);
  });

  it('nut-vs-air toy game: IP bluffs ~1/3 of pot-bet range', () => {
    // Board gives IP either the nuts (AA set... use straight) or air; OOP holds only bluff-catchers.
    const sz = { bet: parseSizes('100', false), raise: [] };
    const solver = new PostflopSolver({
      board: parseCards('Ks Kd 7c 4h 2s'),
      ranges: [parseRange('QQ'), parseRange('77,65s')],
      startingPot: 100, effectiveStack: 100,
      sizes: { flop: [sz, sz], turn: [sz, sz], river: [{ bet: [], raise: [] }, sz] }, raiseCap: 0,
    });
    solver.solve(2000, 0.05);
    // OOP checks (no bets allowed). IP node after check:
    const info = solver.nodeInfo([0]);
    const strat = info.strategy!, n = solver.hands[1].length;
    let valueBet = 0, bluff = 0;
    solver.hands[1].forEach((k, h) => {
      const w = info.reach[1][h] * strat[1 * n + h];
      // 77 = sevens full; 65s = air
      const s = solver.c1[1][h] >> 2;
      if (s === 5) valueBet += w; else bluff += w;
    });
    // Pot-sized bet: bluffs should be 1/2 of value combos (1/3 of betting range)
    expect(bluff / (valueBet + bluff)).toBeGreaterThan(0.28);
    expect(bluff / (valueBet + bluff)).toBeLessThan(0.38);
    // OOP calls with frequency 1/2 vs pot bet
    const callInfo = solver.nodeInfo([0, 1]);
    const n0 = solver.hands[0].length;
    let call = 0, tot = 0;
    for (let h = 0; h < n0; h++) { tot += callInfo.reach[0][h]; call += callInfo.reach[0][h] * callInfo.strategy![n0 + h]; }
    expect(call / tot).toBeGreaterThan(0.44);
    expect(call / tot).toBeLessThan(0.56);
  });

  it('solves a small turn spot with chance nodes', () => {
    const solver = new PostflopSolver(cfg('Ks9d5c3h', 'KQ,99,QJs', 'AK,T9s,87s,66'));
    const res = solver.solve(300, 0.5);
    expect(res.exploitabilityPct).toBeLessThan(0.5);
  }, 30_000);
});

describe('heads-up sampled runouts (live advisor)', () => {
  it('dealing every card through `runouts` equals the full tree; samples are fixed and converge', async () => {
    const { PostflopSolver, parseSizes } = await import('../../src/engine/solver');
    const { parseCards } = await import('../../src/engine/cards');
    const { parseRange } = await import('../../src/engine/range');
    const one = { bet: parseSizes('50', false), raise: [] as never[] };
    const base = { board: parseCards('Ks9d5c3h'), ranges: [parseRange('AK,KQ,99,A5s,QJs,T9s,87s'), parseRange('AA,KJ,K9s,TT,A9s,JTs,65s')], startingPot: 10, effectiveStack: 20,
      sizes: { flop: [one, one], turn: [one, one], river: [one, one] }, raiseCap: 0, allInThreshold: 0.6 } as never;
    const full = new PostflopSolver(base), all = new PostflopSolver({ ...(base as object), runouts: { turns: 52, rivers: 52 } } as never);
    full.allocate(); all.allocate();
    for (let i = 0; i < 10; i++) { full.step(); all.step(); }
    expect(all.exploitability()).toBeCloseTo(full.exploitability(), 6);
    const s = new PostflopSolver({ ...(base as object), runouts: { turns: 0, rivers: 8, seed: 3 } } as never);
    s.allocate();
    const chance = (s.walk([0, 0]).node as { t: number; cards?: number[] });
    expect(chance.cards).toHaveLength(8);
    expect(s.solve(200, 0.5).exploitabilityPct).toBeLessThan(0.5);
  }, 60_000);
});
