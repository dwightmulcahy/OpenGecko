import { describe, expect, it } from 'vitest';
import { icm } from '../../src/engine/icm';
import { classEquity, rangeShare, solvePushFold } from '../../src/engine/pushfold';
import { CLASS_COMBOS, className } from '../../src/engine/cards';

const cls = (name: string) => {
  for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) if (className(r, c) === name) return r * 13 + c;
  throw new Error(name);
};

describe('icm', () => {
  it('matches the classic textbook example', () => {
    // Stacks 50/30/20, payouts 50/30/20: values worked out by hand from Malmuth–Harville
    const eq = icm([5000, 3000, 2000], [0.5, 0.3, 0.2]);
    expect(eq[0]).toBeCloseTo(0.3839, 3);
    expect(eq[1]).toBeCloseTo(0.3275, 3);
    expect(eq[2]).toBeCloseTo(0.2886, 3);
    expect(eq.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
  });
  it('matches published ICM calculator examples to 0.1%', () => {
    // 1. VIP-Grinders, "Independent Chip Model": 500/300/200 chips, $50/$30/$20 → $38.39 / $32.75 / $28.86
    const a = icm([500, 300, 200], [50, 30, 20]);
    [38.39, 32.75, 28.86].forEach((x, i) => expect(Math.abs(a[i] - x) / x).toBeLessThan(0.001));
    // 2. Same source, after Alice busts Carol: 700/300/0 → $44.00 / $36.00 / $20.00
    expect(icm([700, 300, 0], [50, 30, 20])).toEqual([44, 36, 20]);
    // 3. PokerNews "ICM" glossary: 6,000/2,000/1,200/800 chips, $500/$300/$200 → $404.74 / $263.39 / $194.29 / $137.58
    const c = icm([6000, 2000, 1200, 800], [500, 300, 200]);
    [404.74, 263.39, 194.29, 137.58].forEach((x, i) => expect(Math.abs(c[i] - x) / x).toBeLessThan(0.001));
  });
  it('gives busted players the lowest place and equal stacks equal shares', () => {
    expect(icm([10, 0, 10], [0.5, 0.3, 0.2])).toEqual([0.4, 0.2, 0.4]);
    const e = icm([7, 7, 7], [0.5, 0.3, 0.2]);
    e.forEach((x) => expect(x).toBeCloseTo(1 / 3, 9));
  });
});

describe('preflop equity table', () => {
  it('has known matchups', () => {
    expect(classEquity(cls('AA'), cls('KK'))).toBeCloseTo(0.82, 1);
    expect(classEquity(cls('AKo'), cls('22'))).toBeCloseTo(0.47, 1);
    expect(classEquity(cls('KK'), cls('AA')) + classEquity(cls('AA'), cls('KK'))).toBeCloseTo(1, 3);
    expect(CLASS_COMBOS.length).toBe(169);
  });
});

describe('push/fold', () => {
  const base = { stacks: [15, 15, 15] as [number, number, number], payouts: [0.5, 0.3, 0.2] };
  it('ICM tightens calling ranges versus chip EV', () => {
    const chip = solvePushFold({ ...base, mode: 'chip' });
    const icmR = solvePushFold({ ...base, mode: 'icm' });
    expect(rangeShare(icmR.strategy.bbCallVsSb)).toBeLessThan(rangeShare(chip.strategy.bbCallVsSb));
    expect(icmR.required.bbCallVsSb!).toBeGreaterThan(chip.required.bbCallVsSb!);
    // premiums always shove/call, trash folds
    expect(icmR.strategy.btnPush[cls('AA')]).toBeGreaterThan(0.99);
    expect(icmR.strategy.bbCallVsBtn[cls('72o')]).toBeLessThan(0.01);
  });
  it('short SB shoves wide in chip EV', () => {
    const r = solvePushFold({ stacks: [20, 8, 20], payouts: [1], mode: 'chip' });
    expect(rangeShare(r.strategy.sbPush)).toBeGreaterThan(0.5);
  });
});

describe('push/fold vs published results (docs/icm-validation.md)', () => {
  const ten = { stacks: [10, 10, 10] as [number, number, number], payouts: [0.5, 0.3, 0.2] };
  const near = (x: number, ref: number, tol = 0.01) => expect(Math.abs(x - ref)).toBeLessThanOrEqual(tol);
  it('matches TrainingSharks 3-handed 50/30/20 at 10 bb (SB vs BB)', () => {
    const icm = solvePushFold({ ...ten, mode: 'icm' });
    near(rangeShare(icm.strategy.sbPush), 0.645);
    near(rangeShare(icm.strategy.bbCallVsSb), 0.233);
    near(icm.required.bbCallVsSb!, 0.524, 0.002);
    const chip = solvePushFold({ ...ten, mode: 'chip' });
    near(rangeShare(chip.strategy.sbPush), 0.583);
    near(rangeShare(chip.strategy.bbCallVsSb), 0.374);
    near(chip.required.bbCallVsSb!, 0.45, 0.002);
  });
  it('is close to HoldemResources for the BTN shove and SB call', () => {
    const icm = solvePushFold({ ...ten, mode: 'icm' });
    near(rangeShare(icm.strategy.sbCallVsBtn), 0.071);
    near(rangeShare(icm.strategy.btnPush), 0.27, 0.03); // ~2 points tighter, see docs/icm-validation.md
    near(rangeShare(icm.strategy.bbOvercall), 0.018, 0.012);
  });
  it('overcalls are rare under ICM and common in chip EV', () => {
    const icm = solvePushFold({ ...ten, mode: 'icm' });
    const chip = solvePushFold({ ...ten, mode: 'chip' });
    expect(rangeShare(icm.strategy.bbOvercall)).toBeLessThan(0.05);
    expect(rangeShare(chip.strategy.bbOvercall)).toBeGreaterThan(rangeShare(icm.strategy.bbOvercall) * 2);
    const off = solvePushFold({ ...ten, mode: 'icm', overcalls: false });
    expect(rangeShare(off.strategy.bbOvercall)).toBe(0);
  });
});

