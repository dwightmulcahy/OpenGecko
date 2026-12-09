import { describe, expect, it } from 'vitest';
import { parseCards } from '../../../src/engine/cards';
import { buildDecision, comboVsClass, evLoss, nutShare, postflopFamily } from '../../../src/learning/capture';
import { resolveConfig } from '../../../src/learning/config';
import { boardTexture, lineShape, textureCode } from '../../../src/learning/features';
import { LearningLog } from '../../../src/learning/log';
import { appendDecision, createProfile, loadProfile, migrateLegacy, patchDecision, priorEncounters, serializeProfile } from '../../../src/learning/profile';
import { hash32, mulberry32, newId } from '../../../src/learning/rng';
import type { DecisionRecord } from '../../../src/learning/types';

const T0 = 1_760_000_000_000;
function decision(i: number, over: Partial<Parameters<typeof buildDecision>[0]> = {}): DecisionRecord {
  return buildDecision({
    kind: 'postflop', sessionId: 's1', key: `k${i}`, family: postflopFamily('flop', 'BB', ['BTN Bet 2'], parseCards('Ks7d2c')),
    spot: { heroPos: 'BB', heroCards: parseCards('AhKh'), handClass: 'AKs', board: parseCards('Ks7d2c'), potBb: 6, facingBb: 2 },
    actions: [{ label: 'Fold', kind: 'fold', freq: 0, ev: 0 }, { label: 'Call', kind: 'call', freq: 0.7, ev: 3 }, { label: 'Raise', kind: 'raise', freq: 0.3, ev: 2.8 }],
    chosen: 2, legacyGrade: 'good', normPot: 6, decisionMs: 1200, priorEncounters: 0,
    solver: { engine: 'dcfr', version: '1', configHash: 'abc' }, t: T0 + i, rng: mulberry32(i), ...over,
  });
}

describe('rng', () => {
  it('is reproducible from a seed', () => {
    const a = mulberry32(42), b = mulberry32(42);
    const xs = Array.from({ length: 5 }, a), ys = Array.from({ length: 5 }, b);
    expect(xs).toEqual(ys);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(newId(mulberry32(1), T0)).toBe(newId(mulberry32(1), T0));
    expect(hash32('x')).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('features', () => {
  it('classifies board textures', () => {
    expect(boardTexture(parseCards('Ks7d2c'))).toMatchObject({ rainbow: true, paired: false, connected: false, highCard: 11 });
    expect(boardTexture(parseCards('9h8h7h'))).toMatchObject({ monotone: true, connected: true });
    expect(boardTexture(parseCards('QsQd5s'))).toMatchObject({ paired: true, twoTone: true });
    expect(boardTexture(parseCards('Ah2c3d'))!.connected).toBe(true); // wheel
    expect(boardTexture([])).toBeNull();
    expect(textureCode(boardTexture(parseCards('9h8h7h')))).toBe('9-mc');
    expect(lineShape(['BTN Bet 2', 'Turn 4c', 'BB Check'])).toBe('Bet>Check');
  });
});

describe('capture', () => {
  it('builds a complete decision record', () => {
    const d = decision(1);
    expect(d.evLossBb).toBeCloseTo(0.2);
    expect(d.evLossNorm).toBeCloseTo(0.2 / 6);
    expect(d.spot.potOdds).toBeCloseTo(0.25);
    expect(d.spot.madeHand).toBe('Pair');
    expect(d.spot.street).toBe('flop');
    expect(d.scenario.familyKey).toBe('postflop:flop:BB:Bet:K-r');
    expect(d.decisionMs).toBe(1200);
  });
  it('leaves EV loss unknown for frequency-only spots and scales push/fold pool loss', () => {
    expect(evLoss([{ label: 'a', kind: 'raise', freq: 1, ev: null }], 0)).toBeNull();
    expect(decision(3, { kind: 'preflop', actions: [{ label: 'Raise', kind: 'raise', freq: 1, ev: null }, { label: 'Fold', kind: 'fold', freq: 0, ev: null }], chosen: 1 })).toMatchObject({ evLossNorm: 0.015, evApprox: true, grade: 'minor' });
    const pf = decision(2, { kind: 'pushfold', actions: [{ label: 'Fold', kind: 'fold', freq: 0, ev: 30 }, { label: 'All-in', kind: 'allin', freq: 1, ev: 31.5 }], chosen: 0 });
    expect(pf.evLossNorm).toBeCloseTo(0.045); // 1.5% of the pool / (1/3 average share)
    expect(pf.spot.format).toBe('tournament');
  });
  it('measures combo vs class deviations and nut shares', () => {
    // hands 0..2 are one class, hand 3 another; hero is hand 0
    const bet = [1, 0.2, 0.4, 0.9], check = [0, 0.8, 0.6, 0.1];
    expect(comboVsClass([bet, check], [1, 1, 1, 1], [5, 5, 5, 9], 0)).toEqual([0.7, -0.7]);
    expect(comboVsClass([bet], [1, 0, 0, 1], [5, 5, 5, 9], 0)).toBeNull();
    expect(nutShare([0.9, 0.5, NaN, 0.86], [1, 1, 1, 2])).toBeCloseTo(0.75);
  });
});

describe('profile', () => {
  it('caps stored decisions and counts the archived ones', () => {
    const p = createProfile(T0), log = new LearningLog(50);
    const cfg = resolveConfig({ maxDecisions: 100 });
    for (let i = 0; i < 130; i++) appendDecision(p, decision(i), cfg, log);
    expect(p.decisions).toHaveLength(100);
    expect(p.archivedCount).toBe(30);
    expect(p.decisions[0].scenario.key).toBe('k30');
    expect(log.events()).toHaveLength(50);
    expect(priorEncounters(p, p.decisions[0].scenario.familyKey)).toBe(100);
  });
  it('patches asynchronous fields', () => {
    const p = createProfile(T0), d = decision(1);
    appendDecision(p, d, resolveConfig(), new LearningLog());
    expect(patchDecision(p, d.id, { spot: { heroEquity: 0.8 } })).toBe(true);
    expect(p.decisions[0].spot.heroEquity).toBe(0.8);
    expect(p.decisions[0].spot.heroPos).toBe('BB');
    expect(patchDecision(p, 'nope', {})).toBe(false);
  });
  it('round-trips and rejects unknown versions', () => {
    const p = createProfile(T0);
    appendDecision(p, decision(1), resolveConfig(), new LearningLog());
    const back = loadProfile(JSON.parse(serializeProfile(p)), undefined, T0, new LearningLog());
    expect(back).toEqual(p);
    const log = new LearningLog();
    expect(loadProfile({ v: 99, decisions: [] }, undefined, T0, log).decisions).toEqual([]);
    expect(log.events()[0].type).toBe('profile.reset');
  });
  it('migrates old trainer stats', () => {
    const legacy = [
      { t: T0, mode: 'postflop', category: 'Flop · BB · facing a bet', grade: 'mistake', evLoss: 12, street: 'Flop', position: 'BB' },
      { t: T0 + 1, mode: 'preflop', category: 'Push/fold · BTN push', grade: 'good', evLoss: null, street: 'Preflop', position: 'BTN' },
      { t: 'bad', grade: 'good' }, null,
    ];
    const m = migrateLegacy(legacy);
    expect(m).toHaveLength(2);
    expect(m[0]).toMatchObject({ migrated: true, legacyGrade: 'mistake', evLossNorm: 0.12, spot: { street: 'flop', heroPos: 'BB' } });
    expect(m[1].scenario.kind).toBe('pushfold');
    expect(loadProfile(null, legacy, T0, new LearningLog()).decisions).toHaveLength(2);
  });
  it('clamps config values', () => {
    expect(resolveConfig({ maxDecisions: 5, logSize: Number.NaN })).toMatchObject({ maxDecisions: 100, logSize: 500 });
  });
});
