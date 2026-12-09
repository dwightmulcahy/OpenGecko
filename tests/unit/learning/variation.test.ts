import { describe, expect, it } from 'vitest';
import { CLASS_COMBOS, NUM_COMBOS, parseCards } from '../../../src/engine/cards';
import { DEFAULT_CHARTS } from '../../../src/data/charts';
import { boardTexture, textureCode } from '../../../src/learning/features';
import { mulberry32, type Rng } from '../../../src/learning/rng';
import {
  boardForTexture, chartActions, correctAction, generateValidated, hasPredicate, holds, liveCombos, neighbourClasses, preflopScenario, preflopVariation,
  pushfoldClass, pushfoldParams, sameTextureBoard, sampleKind,
} from '../../../src/learning/variation';
import { DEFAULTS, type VariationKind } from '../../../src/learning/config';

const charts = DEFAULT_CHARTS;
const spot = (id: string) => charts.find((s) => s.id === id)!;
const CONCEPT_OF = (id: string) => (id.startsWith('rfi-') ? 'pf.open_range' : id.startsWith('bb-') || id.startsWith('sb-') ? 'pf.blind_defense' : 'pf.call_vs_open');

describe('variation kinds', () => {
  it('samples by configured shares with exact and contrast gated', () => {
    const rng = mulberry32(1), n = 20_000;
    const count = (opts: Parameters<typeof sampleKind>[1]) => {
      const c: Record<string, number> = {};
      for (let i = 0; i < n; i++) { const k = sampleKind(rng, opts); c[k] = (c[k] ?? 0) + 1; }
      return c;
    };
    const all = count({ allowExact: true, lastKind: 'near' });
    expect(all.exact / n).toBeCloseTo(0.1, 1);
    expect(all.near / n).toBeCloseTo(0.4, 1);
    expect(all.concept / n).toBeCloseTo(0.35, 1);
    expect(all.contrast / n).toBeCloseTo(0.15, 1);
    const noExact = count({ allowExact: false, lastKind: null });
    expect(noExact.exact).toBeUndefined();
    expect(noExact.contrast).toBeUndefined(); // contrast only right after a normal variation
    expect(sampleKind(rng, { allowExact: false }, { ...DEFAULTS.variation, shares: { exact: 0, near: 0, concept: 0, contrast: 0 } })).toBe('near');
  });
});

describe('predicates', () => {
  it('check the concept on solver output', () => {
    expect(holds('post.blockers', { kind: 'postflop', actions: [], comboVsClass: [0.3, -0.3] }).ok).toBe(true);
    expect(holds('post.blockers', { kind: 'postflop', actions: [], comboVsClass: [0.1, -0.1] }).ok).toBe(false);
    expect(holds('post.overcall', { kind: 'postflop', facing: true, actions: [{ kind: 'fold', freq: 0.7 }, { kind: 'call', freq: 0.3 }] }).ok).toBe(true);
    expect(holds('post.overcall', { kind: 'postflop', facing: false, actions: [{ kind: 'check', freq: 1 }] }).ok).toBe(false);
    expect(holds('icm.risk_premium', { kind: 'pushfold', actions: [], icm: { icmFreq: 0, chipFreq: 1 } }).ok).toBe(true);
    expect(holds('icm.risk_premium', { kind: 'pushfold', actions: [], icm: { icmFreq: 1, chipFreq: 1 } }).ok).toBe(false);
    expect(holds('post.value_bet', { kind: 'postflop', facing: false, actions: [{ kind: 'check', freq: 0.2 }, { kind: 'bet', freq: 0.8 }], spr: 0.3 })).toMatchObject({ ok: false, evidence: expect.stringMatching(/SPR/) });
    expect(holds('pf.blind_defense', { kind: 'preflop', actions: [], heroPos: 'BB' }).ok).toBe(true);
    expect(holds('post.nut_adv', { kind: 'postflop', actions: [] })).toEqual({ ok: true, evidence: 'no predicate for this concept' });
    expect(hasPredicate('post.blockers')).toBe(true);
    expect(correctAction([{ kind: 'check', freq: 0.6 }, { kind: 'bet', freq: 0.4 }])).toBe('call');
    expect(correctAction([{ kind: 'fold', freq: 0.2 }, { kind: 'allin', freq: 0.8 }])).toBe('raise');
  });
  it('generateValidated retries then falls back', () => {
    let n = 0;
    expect(generateValidated(() => ++n, (x) => ({ ok: x === 3, evidence: `x=${x}` }))).toMatchObject({ value: 3, attempts: 3 });
    const r = generateValidated(() => null, () => ({ ok: true, evidence: '' }));
    expect(r).toMatchObject({ value: null, attempts: 8 });
  });
});

describe('preflop variations', () => {
  it('neighbour classes keep the hand type', () => {
    // pairs sit on the diagonal: AA (0) → KK (14); KK → AA, QQ (28)
    expect(neighbourClasses(0)).toEqual([14]);
    expect(neighbourClasses(14)).toEqual([0, 28]);
    expect(neighbourClasses(14, 2)).toEqual([0, 28, 42]);
    for (const i of neighbourClasses(1)) expect(Math.floor(i / 13)).toBeLessThan(i % 13); // suited stays suited
  });
  it('near, concept and contrast pass their checks and never repeat the key (seeded, all spots)', () => {
    const rng = mulberry32(7);
    let generated = 0, contrastOk = 0;
    for (const s of charts) {
      const res0 = chartActions(s, 0);
      expect(res0.length).toBe(s.actions.length + 1);
      for (let t = 0; t < 15; t++) {
        const combo = Math.floor(rng() * NUM_COMBOS);
        const orig = preflopScenario(s, combo);
        for (const kind of ['near', 'concept', 'contrast'] as VariationKind[]) {
          const r = preflopVariation(orig, kind, CONCEPT_OF(s.id), charts, rng);
          if (!r || !r.value) continue;
          const v = r.value;
          generated++;
          expect(v.key).not.toBe(orig.key);
          const vs = spot(v.spotId);
          const correct = correctAction(chartActions(vs, v.combo));
          expect(correct).toBe(v.correct);
          if (kind === 'near') { expect(v.correct).toBe(orig.correct); expect(v.spotId).toBe(orig.spotId); }
          if (kind === 'concept') expect(v.spotId).not.toBe(orig.spotId);
          if (kind === 'contrast') { expect(v.correct).not.toBe(orig.correct); contrastOk++; }
          expect(holds(CONCEPT_OF(s.id), { kind: 'preflop', actions: [], spotId: vs.id, heroPos: vs.hero }).ok || CONCEPT_OF(s.id) !== CONCEPT_OF(vs.id)).toBe(true);
        }
      }
    }
    expect(generated).toBeGreaterThan(charts.length * 15 * 2);
    expect(contrastOk).toBeGreaterThan(50);
  });
  it('exact repeats only when asked; unknown spots give null', () => {
    const orig = preflopScenario(spot('rfi-btn'), CLASS_COMBOS[0][0]);
    expect(preflopVariation(orig, 'exact', 'pf.open_range', charts, mulberry32(1))!.value).toBe(orig);
    expect(preflopVariation({ ...orig, spotId: 'nope' }, 'near', 'pf.open_range', charts, mulberry32(1))).toBeNull();
  });
  it('falls back (null) when no valid variation exists', () => {
    // contrast for AA facing a UTG open: every neighbour 3-bets too, and blind defense holds only in the blinds
    const orig = preflopScenario(spot('rfi-utg'), CLASS_COMBOS[0][0]);
    const r = preflopVariation(orig, 'contrast', 'pf.blind_defense', charts, mulberry32(2))!;
    expect(r.value).toBeNull();
  });
});

describe('memorization does not pay', () => {
  /** Accuracy on variations for a learner who answers memorised keys perfectly and guesses otherwise. */
  function score(learner: 'memorizer' | 'random' | 'skilled', seed: number) {
    const rng: Rng = mulberry32(seed);
    const training = Array.from({ length: 200 }, () => { const s = charts[Math.floor(rng() * charts.length)]; return preflopScenario(s, Math.floor(rng() * NUM_COMBOS)); });
    const memory = new Map(training.map((x) => [x.key, x.correct]));
    let right = 0, n = 0;
    for (const orig of training) {
      const kind = (['near', 'concept', 'contrast'] as const)[Math.floor(rng() * 3)];
      const r = preflopVariation(orig, kind, CONCEPT_OF(orig.spotId), charts, rng);
      if (!r?.value) continue;
      const v = r.value, options = chartActions(spot(v.spotId), v.combo).map((a) => correctAction([a]));
      const answer = learner === 'skilled' ? v.correct : learner === 'memorizer' && memory.has(v.key) ? memory.get(v.key)! : options[Math.floor(rng() * options.length)];
      right += Number(answer === v.correct); n++;
    }
    return right / n;
  }
  it('a memorizer scores no better on variations than a random learner', () => {
    let mem = 0, rnd = 0;
    for (let seed = 1; seed <= 10; seed++) { mem += score('memorizer', seed); rnd += score('random', seed); }
    expect(Math.abs(mem - rnd) / 10).toBeLessThan(0.05);
    expect(score('skilled', 1)).toBe(1);
  });
});

describe('push/fold variations', () => {
  const orig = { presetId: 'sng', node: 'bbCallVsBtn', stacks: [10, 12, 6] as [number, number, number], heroSeat: 2 };
  it('keeps the stack band for near and changes it for concept variations', () => {
    const rng = mulberry32(3);
    for (let i = 0; i < 50; i++) {
      const n = pushfoldParams(orig, 'near', rng);
      expect(n.stacks[2]).toBeGreaterThanOrEqual(5); expect(n.stacks[2]).toBeLessThanOrEqual(7);
      const c = pushfoldParams(orig, 'concept', rng);
      expect(c.stacks[2] > 7).toBe(true);
      for (const s of c.stacks) { expect(s).toBeGreaterThanOrEqual(5); expect(s).toBeLessThanOrEqual(25); }
    }
    expect(pushfoldParams(orig, 'exact', rng).stacks).toEqual(orig.stacks);
  });
  it('picks classes that keep or flip the action', () => {
    const icm = new Float32Array(169).map((_, i) => (i % 13 < 4 ? 1 : 0));
    const rng = mulberry32(4);
    for (let t = 0; t < 30; t++) {
      expect(icm[pushfoldClass(icm, 15, 'act', 'near', rng)!]).toBe(1);
      expect(icm[pushfoldClass(icm, 15, 'act', 'contrast', rng)!]).toBe(0);
    }
    expect(pushfoldClass(icm, 15, 'act', 'exact', rng)).toBe(15);
    expect(pushfoldClass(new Float32Array(169).fill(1), 15, 'act', 'contrast', rng)).toBeNull();
  });
});

describe('postflop boards', () => {
  it('keeps the texture class, uses a valid deck and avoids dead cards', () => {
    const rng = mulberry32(5);
    for (const b of ['Ks7d2c5h9s', 'Ah8h3h', '9h8h7h', 'QsQd5s4c']) {
      const board = parseCards(b), dead = parseCards('2h2d');
      const nb = sameTextureBoard(board, rng, dead)!;
      expect(nb).toHaveLength(board.length);
      expect(new Set(nb).size).toBe(board.length);
      expect(textureCode(boardTexture(nb))).toBe(textureCode(boardTexture(board)));
      expect(nb.some((c) => dead.includes(c))).toBe(false);
      expect([...nb].sort().join()).not.toBe([...board].sort().join());
    }
    const fresh = boardForTexture('A-2c', 3, rng)!;
    expect(textureCode(boardTexture(fresh))).toBe('A-2c');
    expect(boardForTexture('Z-zz', 3, rng, [], 50)).toBeNull();
    expect(sameTextureBoard(parseCards('AsKsQs'), rng, [], 0)).toBeNull();
    expect(liveCombos(parseCards('AsKs')).length).toBe(1326 - 101);
  });
});

describe('every predicate returns evidence', () => {
  it('runs on representative inputs', () => {
    const ids = ['post.blockers', 'post.overcall', 'post.overfold', 'post.pot_odds', 'post.spr', 'post.cbet', 'post.value_bet', 'post.underbluff', 'post.overbluff',
      'post.bet_sizing', 'icm.call', 'icm.risk_premium', 'icm.overcall', 'icm.push', 'pf.blind_defense', 'pf.open_range', 'pf.position', 'pf.3bet', 'pf.call_vs_open'];
    const inputs = [
      { kind: 'postflop' as const, facing: true, spr: 1, comboVsClass: [0.4, -0.4, 0], actions: [{ kind: 'fold', freq: 0.2 }, { kind: 'call', freq: 0.5 }, { kind: 'raise', freq: 0.3 }] },
      { kind: 'postflop' as const, facing: false, spr: 6, actions: [{ kind: 'check', freq: 0.3 }, { kind: 'bet', freq: 0.4 }, { kind: 'bet', freq: 0.3 }] },
      { kind: 'pushfold' as const, actions: [], icm: { icmFreq: 0.2, chipFreq: 0.9 } },
      { kind: 'preflop' as const, actions: [], spotId: 'bb-vs-btn', heroPos: 'BB' },
      { kind: 'preflop' as const, actions: [], spotId: 'rfi-co', heroPos: 'CO' },
      { kind: 'pushfold' as const, actions: [] },
      { kind: 'postflop' as const, facing: true, spr: 4, actions: [{ kind: 'fold', freq: 0.8 }, { kind: 'call', freq: 0.2 }] },
      { kind: 'postflop' as const, facing: false, spr: 4, actions: [{ kind: 'check', freq: 0.9 }, { kind: 'bet', freq: 0.1 }] },
    ];
    for (const id of ids) {
      expect(hasPredicate(id)).toBe(true);
      const results = inputs.map((i) => holds(id, i));
      for (const r of results) expect(r.evidence.length).toBeGreaterThan(2);
      expect(results.some((r) => r.ok), id).toBe(true);
    }
  });
});
