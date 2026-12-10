import { describe, expect, it } from 'vitest';
import { parseCards } from '../../src/engine/cards';
import { parseRange } from '../../src/engine/range';
import { PostflopSolver, parseSizes, type IcmContext, type SolverConfig } from '../../src/engine/solver';
import { icm } from '../../src/engine/icm';

/** Nut-vs-air river: IP has sevens full (77) or air (65s), OOP only bluff-catchers (QQ); pot 100, 100 behind. */
function toy(icmCtx?: IcmContext): PostflopSolver {
  const sz = { bet: parseSizes('100', false), raise: [] };
  const cfg: SolverConfig = {
    board: parseCards('Ks Kd 7c 4h 2s'), ranges: [parseRange('QQ'), parseRange('77,65s')], startingPot: 100, effectiveStack: 100,
    sizes: { flop: [sz, sz], turn: [sz, sz], river: [{ bet: [], raise: [] }, sz] }, raiseCap: 0, ...(icmCtx ? { icm: icmCtx } : {}),
  };
  const s = new PostflopSolver(cfg);
  s.solve(3000, 0.02);
  return s;
}
function callFreq(s: PostflopSolver) {
  const info = s.nodeInfo([0, 1]), n = s.hands[0].length;
  let call = 0, tot = 0;
  for (let h = 0; h < n; h++) { tot += info.reach[0][h]; call += info.reach[0][h] * info.strategy![n + h]; }
  return call / tot;
}
function bluffShare(s: PostflopSolver) {
  const info = s.nodeInfo([0]), n = s.hands[1].length;
  let value = 0, bluff = 0;
  s.hands[1].forEach((_, h) => { const w = info.reach[1][h] * info.strategy![n + h]; if ((s.c1[1][h] >> 2) === 5) value += w; else bluff += w; });
  return bluff / (value + bluff);
}

describe('ICM postflop solving', () => {
  it('winner-take-all heads-up is linear: same strategy and values as chip EV', () => {
    const chip = toy(), wta = toy({ stacks: [100, 100], payouts: [1], players: [0, 1] });
    expect(callFreq(wta)).toBeCloseTo(callFreq(chip), 1);
    expect(bluffShare(wta)).toBeCloseTo(bluffShare(chip), 1);
    const [a, b] = wta.rootValues();
    expect(a + b).toBeCloseTo(0, 3); // still zero-sum
    const ev = wta.actionEVs([0, 1]), cev = chip.actionEVs([0, 1]);
    // ICM reports the equity change from the start of the hand; chip EV counts the money in the pot
    expect(ev[1][0] - ev[0][0]).toBeCloseTo(cev[1][0] - cev[0][0], 0);
  });

  it('bubble ICM: the bluff-catcher calls less and IP bluffs more (risk premium)', () => {
    // a short third stack and a 50/30/20 payout: busting costs more than doubling up gains
    const ctx: IcmContext = { stacks: [100, 100, 20], payouts: [0.5, 0.3, 0.2], players: [0, 1] };
    const chip = toy(), bubble = toy(ctx);
    expect(callFreq(chip)).toBeGreaterThan(0.44);
    expect(callFreq(bubble)).toBeLessThan(callFreq(chip) - 0.05);
    expect(bluffShare(bubble)).toBeGreaterThan(bluffShare(chip) + 0.03);
  });

  it('is not zero-sum: both players lose equity to the rest of the table', () => {
    const s = toy({ stacks: [100, 100, 20], payouts: [0.5, 0.3, 0.2], players: [0, 1] });
    const [a, b] = s.rootValues();
    expect(a + b).toBeLessThan(-0.1);
  });

  it('exploitability (per player, general-sum) converges under ICM', () => {
    const s = toy({ stacks: [100, 100, 20], payouts: [0.5, 0.3, 0.2], players: [0, 1] });
    const ex = s.exploitability();
    expect(ex).toBeGreaterThanOrEqual(-1e-6);
    expect((100 * ex) / 100).toBeLessThan(0.1); // % of the 100-chip pot
  });

  it('payoffs equal ICM differences in chip-equivalents', () => {
    // all-in for 100 behind: the winner doubles up; check the fold payoff against the ICM module directly
    const ctx: IcmContext = { stacks: [100, 100, 20], payouts: [0.5, 0.3, 0.2], players: [0, 1] };
    const s = toy(ctx);
    const base = [150, 150, 20], total = 320;
    const before = icm(base, ctx.payouts);
    // OOP folding to the 100 bet: IP wins the 100 pot (50 from OOP)
    const after = icm([100, 200, 20], ctx.payouts);
    const ev = s.actionEVs([0, 1]); // OOP's options facing the bet: [fold, call]
    const foldEV = ev[0].find((x) => Number.isFinite(x))!;
    expect(foldEV).toBeCloseTo((after[0] - before[0]) * total, 3);
  });

  it('rejects a bad tournament context', () => {
    expect(() => new PostflopSolver({ ...toy().cfg, icm: { stacks: [100, 100], payouts: [1], players: [0, 0] } })).toThrow('Bad ICM context');
    expect(() => new PostflopSolver({ ...toy().cfg, icm: { stacks: [100, -1, 5], payouts: [1], players: [0, 1] } })).toThrow('Bad ICM context');
  });
});
