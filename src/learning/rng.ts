/** Seeded PRNG (mulberry32): every learning algorithm takes one so tests are reproducible. */
export type Rng = () => number;

export function mulberry32(seed: number): Rng {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Uniform integer in [lo, hi]. */
export const randInt = (rng: Rng, lo: number, hi: number) => lo + Math.floor(rng() * (hi - lo + 1));

/** Short sortable id: time + random suffix. */
export function newId(rng: Rng = Math.random, now = Date.now()): string {
  return now.toString(36) + '-' + Math.floor(rng() * 36 ** 6).toString(36).padStart(6, '0');
}

/** FNV-1a hash of a string, as 8 hex chars (config fingerprints, scenario keys). */
export function hash32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
