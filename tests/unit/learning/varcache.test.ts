import { describe, expect, it } from 'vitest';
import { MemoryStore, addWithCap, chooseCached, evictionPlan, isThreeWayFamily, planThreeWayJobs, planTurnJobs, sizeOf, type CachedDecision } from '../../../src/learning/varcache';

let n = 0;
const entry = (familyKey: string, bytes: number, lastUsed: number, extra: Partial<CachedDecision> = {}): CachedDecision => ({
  key: `k${n++}`, configHash: 'h', familyKey, texture: familyKey.split(':').pop()!, board: [1, 2, 3, 4], path: [], line: [], positions: ['BB', 'BTN'],
  config: {}, exploitabilityPct: 0.8, view: {}, evs: [], bytes, createdAt: 0, lastUsed, uses: 0, ...extra,
});

describe('variation cache', () => {
  it('measures sizes (typed arrays exactly)', () => {
    expect(sizeOf(new Float32Array(100))).toBe(400);
    expect(sizeOf({ a: 1, b: 'xy', c: [new Int32Array(4), true] })).toBe(8 + 4 + 16 + 4);
    const loop: Record<string, unknown> = { a: 1 }; loop.self = loop;
    expect(sizeOf(loop)).toBe(8);
    expect(sizeOf(null)).toBe(0);
  });
  it('evicts least-recently-used entries to stay under the cap', () => {
    const meta = [{ key: 'old', familyKey: 'f', bytes: 50, lastUsed: 1 }, { key: 'mid', familyKey: 'f', bytes: 50, lastUsed: 2 }, { key: 'new', familyKey: 'f', bytes: 50, lastUsed: 3 }];
    expect(evictionPlan(meta, 200)).toEqual([]);
    expect(evictionPlan(meta, 120)).toEqual(['old']);
    expect(evictionPlan(meta, 120, 60)).toEqual(['old', 'mid']);
  });
  it('plans background turn jobs: turn families only, due first, not cached or in flight', () => {
    const items = [
      { familyKey: 'postflop:river:BB:Bet:K-r', due: true },
      { familyKey: 'postflop:turn:BB:Bet:K-2', due: false },
      { familyKey: 'postflop:turn:BTN:start:9-mc', due: true },
      { familyKey: 'postflop:turn:BTN:start:9-mc', due: true },
      { familyKey: 'postflop:turn:BB:Check:A-r', due: true },
    ];
    expect(planTurnJobs(items, new Set(), new Set())).toEqual([
      { familyKey: 'postflop:turn:BTN:start:9-mc', texture: '9-mc' },
      { familyKey: 'postflop:turn:BB:Check:A-r', texture: 'A-r' },
      { familyKey: 'postflop:turn:BB:Bet:K-2', texture: 'K-2' },
    ]);
    expect(planTurnJobs(items, new Set(['postflop:turn:BTN:start:9-mc']), new Set(['postflop:turn:BB:Check:A-r']), 3)).toEqual([{ familyKey: 'postflop:turn:BB:Bet:K-2', texture: 'K-2' }]);
    expect(planTurnJobs(items, new Set(), new Set(), 1)).toHaveLength(1);
  });
  it('plans 3-way river jobs: due first, uncached, with seat and texture', () => {
    const items = [
      { familyKey: 'postflop:river:SB:start:K-2c:3way', due: false },
      { familyKey: 'postflop:river:BB:start:K-r', due: true }, // heads-up river: not a 3-way job
      { familyKey: 'postflop:turn:BB:start:K-r', due: true },
      { familyKey: 'postflop:river:BTN:Check-Bet:Q-2:3way', due: true },
    ];
    expect(isThreeWayFamily(items[0].familyKey)).toBe(true);
    expect(isThreeWayFamily(items[1].familyKey)).toBe(false);
    expect(planThreeWayJobs(items, new Set(), new Set())).toEqual([
      { familyKey: 'postflop:river:BTN:Check-Bet:Q-2:3way', texture: 'Q-2', seat: 'BTN', street: 'river' },
      { familyKey: 'postflop:river:SB:start:K-2c:3way', texture: 'K-2c', seat: 'SB', street: 'river' },
    ]);
    expect(planThreeWayJobs(items, new Set(['postflop:river:SB:start:K-2c:3way']), new Set(['postflop:river:BTN:Check-Bet:Q-2:3way']))).toEqual([]);
  });
  it('plans 3-way turn and flop jobs only for enabled streets (issue #62)', () => {
    const items = [
      { familyKey: 'postflop:flop:BB:start:K-r:3way', due: true },
      { familyKey: 'postflop:turn:SB:start:K-2c:3way', due: false },
      { familyKey: 'postflop:river:BTN:start:Q-2:3way', due: false },
    ];
    // default: river and turn; due first is the flop, which is off
    expect(planThreeWayJobs(items, new Set(), new Set()).map((j) => j.street)).toEqual(['turn', 'river']);
    expect(planThreeWayJobs(items, new Set(), new Set(), 3, ['flop', 'turn', 'river']).map((j) => j.street)).toEqual(['flop', 'turn', 'river']);
    expect(planThreeWayJobs(items, new Set(), new Set(), 3, ['river']).map((j) => j.familyKey)).toEqual(['postflop:river:BTN:start:Q-2:3way']);
    // cool-down / in flight are skipped like any other job
    expect(planThreeWayJobs(items, new Set(), new Set(['postflop:turn:SB:start:K-2c:3way'])).map((j) => j.street)).toEqual(['river']);
  });
  it('serves only cached decisions, least used first, never an excluded key', () => {
    const a = entry('f', 1, 5, { uses: 2 }), b = entry('f', 1, 9, { uses: 0 }), c = entry('f', 1, 1, { uses: 0 });
    expect(chooseCached([a, b, c], new Set())!.key).toBe(c.key);
    expect(chooseCached([a, b, c], new Set([c.key]))!.key).toBe(b.key);
    expect(chooseCached([], new Set())).toBeNull();
  });
  it('store: add with cap, lookup by family, touch updates LRU', async () => {
    const s = new MemoryStore();
    const e1 = entry('postflop:turn:a', 60, 1), e2 = entry('postflop:turn:b', 60, 2);
    expect(await addWithCap(s, [e1, e2], 150)).toEqual([]);
    await s.touch(e1.key, 10); // e1 becomes most recent
    const e3 = entry('postflop:turn:c', 60, 11);
    expect(await addWithCap(s, [e3], 150)).toEqual([e2.key]);
    expect(await s.families()).toEqual(new Set(['postflop:turn:a', 'postflop:turn:c']));
    expect((await s.byFamily('postflop:turn:a'))[0].uses).toBe(1);
    expect(await s.byFamily('postflop:turn:b')).toEqual([]);
  });
});
