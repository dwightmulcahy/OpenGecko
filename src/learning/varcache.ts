// Cache of solved background variations (issue #22): turn trees are solved off the UI path and
// their decision nodes stored by family, so a due turn review can be served instantly later.
// Pure logic (size accounting, LRU eviction, job planning) plus an in-memory store for tests.

/** One cached decision snapshot: everything the trainer needs to present it without a solver. */
export interface CachedDecision {
  /** configHash + path: unique per decision node. */
  key: string;
  configHash: string;
  familyKey: string;
  /** Texture code of the board (family's last part). */
  texture: string;
  board: number[];
  path: number[];
  line: string[];
  /** Seats in player order (2, or 3 for a 3-way river). */
  positions: string[];
  /** 3 for a 3-way river snapshot (issue #50); absent for heads-up. */
  players?: 3;
  /** 3-way: index into MULTIWAY_PRESETS of the spot that was solved. */
  preset?: number;
  /** Serializable solver config used for the solve (structured clone keeps typed arrays). */
  config: unknown;
  exploitabilityPct: number;
  /** NodeView of the decision (typed arrays). */
  view: unknown;
  /** Per-action EVs for every hand of the acting player. */
  evs: Float32Array[];
  bytes: number;
  createdAt: number;
  lastUsed: number;
  uses: number;
}

export interface CacheMeta { key: string; familyKey: string; bytes: number; lastUsed: number }

/** Rough byte size of a value (typed arrays exactly, numbers 8 bytes, strings 2 per char). */
export function sizeOf(x: unknown, seen = new Set<unknown>()): number {
  if (x === null || x === undefined) return 0;
  if (typeof x === 'number') return 8;
  if (typeof x === 'boolean') return 4;
  if (typeof x === 'string') return 2 * x.length;
  if (ArrayBuffer.isView(x)) return (x as ArrayBufferView).byteLength;
  if (typeof x !== 'object' || seen.has(x)) return 0;
  seen.add(x);
  let n = 0;
  for (const v of Array.isArray(x) ? x : Object.values(x as Record<string, unknown>)) n += sizeOf(v, seen);
  return n;
}

/** Keys to evict (least recently used first) so the total fits under `capBytes` after adding `incoming`. */
export function evictionPlan(meta: CacheMeta[], capBytes: number, incoming = 0): string[] {
  let total = meta.reduce((s, m) => s + m.bytes, 0) + incoming;
  const out: string[] = [];
  for (const m of [...meta].sort((a, b) => a.lastUsed - b.lastUsed)) {
    if (total <= capBytes) break;
    out.push(m.key); total -= m.bytes;
  }
  return out;
}

export interface TurnJob { familyKey: string; texture: string }
/**
 * Background work to do: turn review families (scheduled, most urgent first) with no cached
 * variation yet. At most `max` jobs; families already in flight are skipped.
 */
export function planTurnJobs(items: { familyKey: string; due: boolean }[], cachedFamilies: Set<string>, inFlight: Set<string>, max = 3): TurnJob[] {
  const seen = new Set<string>();
  return items.filter((it) => it.familyKey.startsWith('postflop:turn:') && !isThreeWayFamily(it.familyKey)).sort((a, b) => Number(b.due) - Number(a.due))
    .filter((it) => !cachedFamilies.has(it.familyKey) && !inFlight.has(it.familyKey) && !seen.has(it.familyKey) && seen.add(it.familyKey))
    .slice(0, max).map((it) => ({ familyKey: it.familyKey, texture: it.familyKey.split(':').pop()! }));
}

/** Is this a 3-way river family (postflop:river:<seat>:<line>:<texture>:3way)? */
export const isThreeWayFamily = (f: string) => f.startsWith('postflop:') && f.endsWith(':3way');

export type Street3 = 'flop' | 'turn' | 'river';
export interface ThreeWayJob { familyKey: string; texture: string; seat: string; street: Street3 }
/**
 * Background work for 3-way reviews (issues #50, #62): same rules as turn jobs, for the streets enabled
 * in `variation.bg3wayStreets` (turn and flop trees take tens of seconds, so flop is opt-in).
 */
export function planThreeWayJobs(items: { familyKey: string; due: boolean }[], cachedFamilies: Set<string>, inFlight: Set<string>, max = 3,
  streets: readonly Street3[] = ['river', 'turn']): ThreeWayJob[] {
  const seen = new Set<string>();
  const streetOf = (f: string) => f.split(':')[1] as Street3;
  return items.filter((it) => isThreeWayFamily(it.familyKey) && streets.includes(streetOf(it.familyKey))).sort((a, b) => Number(b.due) - Number(a.due))
    .filter((it) => !cachedFamilies.has(it.familyKey) && !inFlight.has(it.familyKey) && !seen.has(it.familyKey) && seen.add(it.familyKey))
    .slice(0, max).map((it) => { const f = it.familyKey.split(':'); return { familyKey: it.familyKey, texture: f[4], seat: f[2], street: f[1] as Street3 }; });
}

/** Picks a cached decision for a family: least used first, never the excluded keys (the missed original). */
export function chooseCached(entries: CachedDecision[], exclude: Set<string>): CachedDecision | null {
  const ok = entries.filter((e) => !exclude.has(e.key)).sort((a, b) => a.uses - b.uses || a.lastUsed - b.lastUsed);
  return ok[0] ?? null;
}

/** Storage interface (IndexedDB in the app, memory in tests). */
export interface VariationStore {
  put(e: CachedDecision): Promise<void>;
  byFamily(familyKey: string): Promise<CachedDecision[]>;
  families(): Promise<Set<string>>;
  meta(): Promise<CacheMeta[]>;
  remove(keys: string[]): Promise<void>;
  touch(key: string, now: number): Promise<void>;
}

export class MemoryStore implements VariationStore {
  private m = new Map<string, CachedDecision>();
  async put(e: CachedDecision) { this.m.set(e.key, e); }
  async byFamily(f: string) { return [...this.m.values()].filter((e) => e.familyKey === f); }
  async families() { return new Set([...this.m.values()].map((e) => e.familyKey)); }
  async meta() { return [...this.m.values()].map((e) => ({ key: e.key, familyKey: e.familyKey, bytes: e.bytes, lastUsed: e.lastUsed })); }
  async remove(keys: string[]) { for (const k of keys) this.m.delete(k); }
  async touch(key: string, now: number) { const e = this.m.get(key); if (e) { e.lastUsed = now; e.uses++; } }
}

/** Adds entries, evicting least-recently-used ones to stay under the cap. Returns evicted keys. */
export async function addWithCap(store: VariationStore, entries: CachedDecision[], capBytes: number): Promise<string[]> {
  const incoming = entries.reduce((s, e) => s + e.bytes, 0);
  const evict = evictionPlan(await store.meta(), capBytes, incoming);
  if (evict.length) await store.remove(evict);
  for (const e of entries) await store.put(e);
  return evict;
}
