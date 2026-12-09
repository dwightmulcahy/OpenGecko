import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULTS, SETTINGS, cfg, intensityPreset, resolveConfig, setActiveConfig } from '../../../src/learning/config';
import { newItem } from '../../../src/learning/scheduler';
import { challengeLevel } from '../../../src/learning/select';
import { gradeFrequency } from '../../../src/learning/rangedrills';
import { mulberry32 } from '../../../src/learning/rng';
import type { DecisionRecord } from '../../../src/learning/types';

afterEach(() => setActiveConfig(DEFAULTS));
const get = (o: unknown, path: string) => path.split('.').reduce<unknown>((x, k) => (x as Record<string, unknown>)[k], o);

describe('config resolution', () => {
  it('defaults are within their documented ranges', () => {
    for (const s of SETTINGS) {
      const v = get(DEFAULTS, s.path) as number;
      expect(v, s.path).toBeGreaterThanOrEqual(s.min);
      expect(v, s.path).toBeLessThanOrEqual(s.max);
    }
    expect(resolveConfig()).toEqual(DEFAULTS);
  });
  it('clamps every numeric setting and rounds integers', () => {
    for (const s of SETTINGS) {
      const hi = resolveConfig(nest(s.path, s.max * 10 + 5)), lo = resolveConfig(nest(s.path, s.min - 1000));
      if (!s.path.startsWith('selection.buckets')) {
        expect(get(hi, s.path), s.path).toBe(s.integer ? Math.round(s.max) : s.max);
        expect(get(lo, s.path), s.path).toBe(s.integer ? Math.round(s.min) : s.min);
      }
    }
    expect(resolveConfig({ selection: { noRepeatKey: 12.6 } }).selection.noRepeatKey).toBe(13);
  });
  it('never breaks on bad input: wrong types, unknown keys, junk', () => {
    for (const junk of [null, undefined, 'x', 42, [], { grading: 'no' }, { feedback: { detail: 'loud' } }, { focus: { format: 'mtt' } }, { nope: 1 }, { schedule: { handSteps: [[1]] } }, { grading: { minor: Number.NaN } }]) {
      const c = resolveConfig(junk);
      expect(c.grading.minor).toBe(DEFAULTS.grading.minor);
      expect(c.feedback.detail).toBe('standard');
      expect(c.focus.format).toBe('any');
      expect(c.schedule.handSteps).toEqual(DEFAULTS.schedule.handSteps);
      expect('nope' in c).toBe(false);
    }
  });
  it('normalises the bucket mix and keeps ease ordered', () => {
    const c = resolveConfig({ selection: { buckets: { weak: 0.8, partial: 0.4, new: 0.4, mastered: 0, challenge: 0 } } });
    expect(c.selection.buckets).toEqual({ weak: 0.5, partial: 0.25, new: 0.25, mastered: 0, challenge: 0 });
    expect(resolveConfig({ selection: { buckets: { weak: 0, partial: 0, new: 0, mastered: 0, challenge: 0 } } }).selection.buckets).toEqual(DEFAULTS.selection.buckets);
    const e = resolveConfig({ schedule: { easeMin: 2.5, easeMax: 1.5, easeStart: 3 } }).schedule;
    expect([e.easeMin, e.easeMax, e.easeStart]).toEqual([1.5, 2.5, 2.5]);
  });
  it('review intensity presets map to documented changes', () => {
    const light = resolveConfig(intensityPreset('light')), intense = resolveConfig(intensityPreset('intense')), normal = resolveConfig(intensityPreset('normal'));
    expect([light.schedule.frequencyMultiplier, normal.schedule.frequencyMultiplier, intense.schedule.frequencyMultiplier]).toEqual([0.7, 1, 1.4]);
    expect(light.selection.buckets.weak).toBeCloseTo(0.3);
    expect(intense.selection.buckets.weak).toBeCloseTo(0.5);
    expect(normal.selection.buckets).toEqual(DEFAULTS.selection.buckets);
  });
});

describe('modules read the active config', () => {
  it('frequency multiplier shortens review intervals', () => {
    setActiveConfig(resolveConfig({ schedule: { frequencyMultiplier: 2 } }));
    const it = newItem('c', 'f', 'postflop', { now: 0, hand: 0 }, () => 0.999); // 7 hands at ×1
    expect(it.interval).toBe(4);
    expect(cfg().schedule.frequencyMultiplier).toBe(2);
  });
  it('difficulty and drill thresholds come from the config', () => {
    const good = Array.from({ length: 2 }, () => ({ grade: 'optimal', mode: 'challenge' }) as unknown as DecisionRecord);
    expect(challengeLevel(good)).toBe(0.5);
    setActiveConfig(resolveConfig({ difficulty: { challengeStepAfter: 2 } }));
    expect(challengeLevel(good)).toBeCloseTo(0.6);
    setActiveConfig(resolveConfig({ drills: { freqGradePts: [10, 20, 30] } }));
    expect(gradeFrequency(0.48, 0.4).grade).toBe('optimal');
    void mulberry32;
  });
});

function nest(path: string, v: unknown): Record<string, unknown> {
  return path.split('.').reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as Record<string, unknown>;
}
