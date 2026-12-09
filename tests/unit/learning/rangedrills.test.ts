import { describe, expect, it } from 'vitest';
import { CLASS_COMBOS, NUM_COMBOS, classOfCombo } from '../../../src/engine/cards';
import { DEFAULT_CHARTS, resolveSpot } from '../../../src/data/charts';
import { CLASS_SIZE, chartClassTruth, classTruth, frequencyTruth, gradeFrequency, groupBreakdown, scorePaint } from '../../../src/learning/rangedrills';
import { buildDecision } from '../../../src/learning/capture';
import { retag } from '../../../src/learning/tagger';
import { computeMastery } from '../../../src/learning/mastery';
import { mulberry32 } from '../../../src/learning/rng';

const idx = (r: number, c: number) => r * 13 + c;
const AA = idx(0, 0), AKs = idx(0, 1), AKo = idx(1, 0), O72 = idx(12, 7);

describe('truth extraction', () => {
  it('chart: class truth equals the resolved chart frequency', () => {
    const spot = DEFAULT_CHARTS.find((s) => s.id === 'rfi-utg')!;
    const res = resolveSpot(spot);
    const t = chartClassTruth([...res.actions, res.fold], [0]);
    expect(t[AA]).toBe(1);
    expect(t[O72]).toBe(0);
    expect(t[idx(10, 10)]).toBeCloseTo(0.5); // 44:0.5 in the UTG chart
    for (const i of [AA, AKs, AKo, idx(7, 7), O72]) expect(t[i]).toBeCloseTo(res.actions[0][CLASS_COMBOS[i][0]], 6);
  });
  it('chart: frequency truth is the combo-weighted share', () => {
    const spot = DEFAULT_CHARTS.find((s) => s.id === 'bb-vs-btn')!;
    const res = resolveSpot(spot);
    const cont = frequencyTruth([...res.actions, res.fold], new Float32Array(NUM_COMBOS).fill(1), [0, 1]);
    let s = 0; for (let k = 0; k < NUM_COMBOS; k++) s += res.actions[0][k] + res.actions[1][k];
    expect(cont).toBeCloseTo(s / NUM_COMBOS, 6);
    expect(1 - cont).toBeCloseTo(frequencyTruth([...res.actions, res.fold], new Float32Array(NUM_COMBOS).fill(1), [2]), 6);
  });
  it('solver fixture: reach-weighted per class and overall', () => {
    // three hands: two AKs combos (bet 1 and 0.5, reach 1 and 3) and one 72o (bet 0, reach 2)
    const aks = CLASS_COMBOS[AKs], o72 = CLASS_COMBOS[O72];
    const hands = [aks[0], aks[1], o72[0]];
    const bet = [1, 0.5, 0], check = [0, 0.5, 1], reach = [1, 3, 2];
    const t = classTruth([check, bet], reach, [1], hands);
    expect(t[AKs]).toBeCloseTo((1 * 1 + 3 * 0.5) / 4);
    expect(t[O72]).toBe(0);
    expect(Number.isNaN(t[AA])).toBe(true);
    expect(frequencyTruth([check, bet], reach, [1])).toBeCloseTo((1 + 1.5) / 6);
    expect(frequencyTruth([check, bet], [0, 0, 0], [1])).toBe(0);
    const g = groupBreakdown([check, bet], reach, [1], (j) => (j < 2 ? 'value' : 'air'));
    expect(g).toEqual([{ group: 'value', share: 4 / 6, freq: 2.5 / 4 }, { group: 'air', share: 2 / 6, freq: 0 }]);
    expect(classOfCombo(hands[0])).toEqual([0, 1]);
  });
});

describe('scoring', () => {
  const empty = () => new Float64Array(169);
  it('frequency grades by error points', () => {
    expect(gradeFrequency(0.42, 0.4).grade).toBe('optimal');
    expect(gradeFrequency(0.5, 0.4)).toEqual({ grade: 'acceptable', errorPts: expect.closeTo(10, 6) });
    expect(gradeFrequency(0.55, 0.4).grade).toBe('minor');
    expect(gradeFrequency(0.9, 0.4).grade).toBe('moderate');
  });
  it('is combo-weighted: missing an offsuit class costs 3× a suited one', () => {
    const truth = empty(); truth[AKs] = 1; truth[AKo] = 1; truth[AA] = 1;
    const noAKo = empty(); noAKo[AKs] = 1; noAKo[AA] = 1;
    const noAKs = empty(); noAKs[AKo] = 1; noAKs[AA] = 1;
    const a = scorePaint(noAKo, truth), b = scorePaint(noAKs, truth);
    expect(1 - a.score).toBeCloseTo(3 * (1 - b.score));
    expect(a.missing).toBe(12); expect(b.missing).toBe(4);
    expect(a.worst[0]).toEqual({ cls: AKo, kind: 'include', combos: 12 });
    expect(CLASS_SIZE[AA] + CLASS_SIZE[AKs] + CLASS_SIZE[AKo]).toBe(22);
  });
  it('is symmetric for pure truths', () => {
    const rng = mulberry32(3);
    for (let t = 0; t < 50; t++) {
      const x = empty(), y = empty();
      for (let i = 0; i < 169; i++) { x[i] = rng() < 0.3 ? 1 : 0; y[i] = rng() < 0.3 ? 1 : 0; }
      const xy = scorePaint(x, y), yx = scorePaint(y, x);
      expect(xy.score).toBeCloseTo(yx.score, 12);
      expect(xy.extra).toBe(yx.missing);
    }
  });
  it('mixed classes count as correct either way', () => {
    const truth = empty(); truth[AA] = 1; truth[AKs] = 0.5;
    const withMix = empty(); withMix[AA] = 1; withMix[AKs] = 1;
    const without = empty(); without[AA] = 1;
    expect(scorePaint(withMix, truth).score).toBe(1);
    expect(scorePaint(without, truth).score).toBe(1);
    expect(scorePaint(without, truth).diff[AKs]).toBe('mixed');
    expect(scorePaint(empty(), empty())).toMatchObject({ score: 1, grade: 'optimal' });
  });
  it('maps overlap to grades and flags extra hands', () => {
    const truth = empty(); for (let i = 0; i < 20; i++) truth[i] = 1;
    const sloppy = empty(); for (let i = 0; i < 40; i++) sloppy[i] = 1;
    const s = scorePaint(sloppy, truth);
    expect(s.extra).toBeGreaterThan(0);
    expect(s.diff[30]).toBe('exclude');
    expect(['minor', 'moderate', 'major']).toContain(s.grade);
  });
});

describe('records', () => {
  it('range drills keep their grade and 0.3-weight concept tags', () => {
    const d = buildDecision({
      kind: 'range', sessionId: 's', key: 'k', family: ['rfi-btn:0'], actions: [], chosen: -1, grade: 'minor', decisionMs: 1, priorEncounters: 0,
      concepts: [{ id: 'pf.open_range', weight: 0.3, evidence: 'range painting', primary: true }], solver: { engine: 'chart', version: '1', configHash: '' },
      spot: { heroPos: 'BTN', heroCards: [], handClass: '', street: 'preflop', board: [] }, rng: mulberry32(1), t: 1,
    });
    expect(d).toMatchObject({ grade: 'minor', legacyGrade: 'inaccuracy', scenario: { kind: 'range', familyKey: 'range:rfi-btn:0' } });
    expect(d.concepts[0].weight).toBe(0.3);
    expect(retag(d, undefined, true)).toBe(false);
    expect(d.concepts).toHaveLength(1);
    const m = computeMastery('pf.open_range', [d], { now: 2 });
    expect(m.terms.decisions).toBe(1);
  });
});
