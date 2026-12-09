import { describe, expect, it } from 'vitest';
import allow from './constants.allow.json';

const SOURCES = import.meta.glob('../../../src/learning/*.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/**
 * Ratchet (issue #29): tunable numbers belong in src/learning/config.ts. This counts numeric
 * literals in the other engine modules (comments, 0, 1, 2 and 100 excluded) and fails when a file
 * gains one. Move the number into LearningConfig, or — for a structural constant such as a
 * tagger rule weight or a hash multiplier — raise the count in constants.allow.json in review.
 */
export function countLiterals(src: string): number {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
  return (code.match(/(?<![\w.$])(?:0x[0-9a-f]+|\d[\d_]*\.?\d*(?:e-?\d+)?|\.\d+)(?![\w$])/gi) ?? [])
    .filter((x) => !['0', '1', '2', '100'].includes(x)).length;
}

describe('no hard-coded tunables outside the config', () => {
  const byName = Object.fromEntries(Object.entries(SOURCES).map(([k, v]) => [k.split('/').pop()!, v]));
  const files = Object.keys(byName).filter((f) => f !== 'config.ts');
  it('finds the engine sources', () => expect(files.length).toBeGreaterThan(15));
  it('every engine module is in the allow-list', () => {
    expect(files.filter((f) => !(f in allow)).sort()).toEqual([]);
  });
  for (const f of files) {
    it(`${f} has no new numeric literals`, () => {
      expect(countLiterals(byName[f])).toBeLessThanOrEqual((allow as Record<string, number>)[f] ?? 0);
    });
  }
  it('counts literals correctly', () => {
    expect(countLiterals('const a = 0.35; // 0.9\nconst b = "0.5"; x[2] = 1e-9 + 100 + 7;')).toBe(3);
  });
});
