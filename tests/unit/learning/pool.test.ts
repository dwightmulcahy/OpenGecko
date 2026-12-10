import { describe, expect, it } from 'vitest';
import { aggregate, bucketKey, bucketLabel, bucketOf, compare, mergeAggregates, parseAggregate, solverReference, statsOf, zTwoProp } from '../../../src/learning/pool';
import type { DecisionRecord, Grade } from '../../../src/learning/types';

let n = 0;
type Spot = Partial<DecisionRecord['spot']>;
function rec(kind: DecisionRecord['scenario']['kind'], spot: Spot, actions: [string, number][], chosen: number, grade: Grade | 'unscorable' = 'optimal', extra: Partial<DecisionRecord> = {}): DecisionRecord {
  return { id: `p${n++}`, t: 1_700_000_000_000 + n, sessionId: 'secret-session', source: 'training', grade, evLossNorm: grade === 'optimal' ? 0 : 0.05, chosen,
    actions: actions.map(([kind2, freq]) => ({ label: kind2, kind: kind2, freq, ev: 0 })),
    scenario: { kind, key: `k${n}`, familyKey: 'f' },
    spot: { heroPos: 'BB', street: 'flop', line: [], facingBb: 0, potBb: 5.5, effStackBb: 97.5, heroCards: [12, 13], handClass: 'AKs', board: [1, 2, 3], ...spot },
    concepts: [], ...extra } as unknown as DecisionRecord;
}
const cbet = (chosen: number, betFreq = 0.6) => rec('postflop', { heroPos: 'BTN', line: ['BB Check'] }, [['check', 1 - betFreq], ['bet', betFreq]], chosen);
const vsCbet = (chosen: number) => rec('postflop', { heroPos: 'BB', line: ['BB Check', 'BTN Bet 1.8'], facingBb: 1.8 }, [['fold', 0.3], ['call', 0.5], ['raise', 0.2]], chosen);

describe('spot buckets', () => {
  it('position × pot type × street × node', () => {
    expect(bucketKey(bucketOf(cbet(1))!)).toBe('BTN|SRP|flop|first-in');
    expect(bucketKey(bucketOf(vsCbet(0))!)).toBe('BB|SRP|flop|facing-bet');
    expect(bucketKey(bucketOf(rec('postflop', { line: ['BTN Bet 2', 'BB Raise 6'], facingBb: 4, potBb: 22, effStackBb: 89 }, [['fold', 1]], 0))!)).toBe('BB|3BP|flop|facing-raise');
    expect(bucketKey(bucketOf(rec('postflop', { potBb: 40, effStackBb: 60 }, [['check', 1]], 0))!)).toBe('BB|4BP+|flop|first-in');
    expect(bucketKey(bucketOf(rec('preflop', { heroPos: 'CO', street: 'preflop', spotId: 'rfi-co' }, [['raise', 1], ['fold', 0]], 0))!)).toBe('CO|SRP|preflop|open');
    expect(bucketKey(bucketOf(rec('pushfold', { heroPos: 'SB', street: 'preflop', icm: { node: 'sbPush' } as never }, [['fold', 0], ['allin', 1]], 1))!)).toBe('SB|ICM|preflop|push');
    expect(bucketOf(rec('range', {}, [], -1))).toBeNull();
    expect(bucketLabel('BB|SRP|flop|facing-bet')).toBe('BB · SRP · flop · facing bet');
  });
  it('action-frequency stats', () => {
    const ids = (d: DecisionRecord) => statsOf(d).map((x) => x.id);
    expect(ids(cbet(1))).toEqual(['cbet']);
    expect(ids(vsCbet(0))).toEqual(['foldToCbet', 'checkRaise']);
    expect(ids(rec('postflop', { heroPos: 'BB', street: 'turn', line: ['BB Check', 'BTN Bet 2', 'BB Call', 'Turn 5h', 'BB Check', 'BTN Bet 3'], facingBb: 3 }, [['fold', 1]], 0))).toEqual(['checkRaise']);
    expect(ids(rec('postflop', { heroPos: 'BTN', street: 'turn', line: [] }, [['check', 1]], 0))).toEqual([]);
    expect(ids(rec('postflop', { heroPos: 'BTN', line: ['BB Bet 2'], facingBb: 2 }, [['fold', 1]], 0))).toEqual(['foldToCbet']);
    expect(ids(rec('preflop', { spotId: 'bb-vs-btn' }, [], 0))).toEqual(['defendVsOpen']);
  });
});

describe('aggregates and comparison', () => {
  const mine = [...Array.from({ length: 20 }, () => cbet(1)), ...Array.from({ length: 20 }, (_, i) => vsCbet(i < 14 ? 0 : 1)), rec('postflop', {}, [['check', 1]], 0, 'unscorable'),
    rec('postflop', {}, [['check', 1]], 0, 'optimal', { source: 'assessment' }), rec('postflop', {}, [['check', 1]], 0, 'optimal', { worked: true })];
  it('counts only scored training decisions and holds no personal data', () => {
    const a = aggregate(mine, 'me');
    expect(a.decisions).toBe(40);
    expect(a.stats.cbet).toEqual({ n: 20, yes: 20, solverYes: expect.closeTo(12, 9) });
    expect(a.stats.foldToCbet).toMatchObject({ n: 20, yes: 14 });
    const json = JSON.stringify(a);
    for (const s of ['secret-session', 'AKs', 'p1', '1700000000']) expect(json).not.toContain(s);
  });
  it('round-trips through export / import and merges a pool', () => {
    const a = aggregate(mine, 'me');
    expect(parseAggregate(JSON.stringify(a))).toEqual(a);
    const pool = mergeAggregates([a, a], 'pool');
    expect(pool).toMatchObject({ players: 2, decisions: 80, stats: { cbet: { n: 40, yes: 40 } } });
  });
  it('rejects malformed files and drops unknown stats', () => {
    expect(() => parseAggregate('nope')).toThrow('Not a JSON file');
    expect(() => parseAggregate('{"format":"x"}')).toThrow(/format/);
    const ok = { format: 'opengecko-stats', version: 1, buckets: {}, stats: {} };
    expect(() => parseAggregate(JSON.stringify({ ...ok, buckets: { 'a|b': { n: 1, correct: 1, lossSum: 0, lossN: 0 } } }))).toThrow(/Bad bucket/);
    expect(() => parseAggregate(JSON.stringify({ ...ok, buckets: { 'a|b|c|d': { n: 1, correct: 2, lossSum: 0, lossN: 0 } } }))).toThrow(/Bad bucket/);
    expect(() => parseAggregate(JSON.stringify({ ...ok, stats: { cbet: { n: 1, yes: -1, solverYes: 0 } } }))).toThrow(/Bad stat/);
    expect(parseAggregate(JSON.stringify({ ...ok, label: 'x'.repeat(100), stats: { weird: { n: 1 } } }))).toMatchObject({ label: 'x'.repeat(60), stats: {}, players: 1 });
  });
  it('compares per bucket and per stat, flagging only well-supported gaps', () => {
    const a = aggregate(mine);
    const ref = aggregate([...Array.from({ length: 30 }, (_, i) => cbet(i < 15 ? 1 : 0)), ...Array.from({ length: 30 }, (_, i) => vsCbet(i < 9 ? 0 : 1))], 'pool');
    const c = compare(a, ref);
    const cb = c.stats.find((s) => s.id === 'cbet')!;
    expect(cb).toMatchObject({ rate: 1, refRate: 0.5, solverRate: expect.closeTo(0.6, 9), flagged: true });
    expect(cb.delta).toBeCloseTo(0.5);
    const f = c.stats.find((s) => s.id === 'foldToCbet')!;
    expect(f.rate).toBeCloseTo(0.7); expect(f.refRate).toBeCloseTo(0.3); expect(f.flagged).toBe(true);
    expect(c.gaps).toContain('Flop bet when checked to (c-bet)');
    expect(compare(a, ref, { minN: 50 }).gaps).toEqual([]);
    expect(c.buckets.map((b) => b.key).sort()).toEqual(['BB|SRP|flop|facing-bet', 'BTN|SRP|flop|first-in']);
  });
  it('solver reference: GTO rates on your own spots; buckets never flagged', () => {
    const a = aggregate(mine), s = solverReference(a);
    expect(s.stats.cbet!.yes).toBeCloseTo(12);
    const c = compare(a, s, { flagBuckets: false });
    expect(c.buckets.every((b) => !b.flagged && b.refAccuracy === 1)).toBe(true);
    expect(zTwoProp(5, 10, 5, 10)).toBe(0);
    expect(zTwoProp(1, 0, 1, 1)).toBe(0);
  });
});
