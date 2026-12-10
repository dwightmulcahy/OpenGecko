// IndexedDB store for solved background variations (issue #22); memory fallback when unavailable.
import { MemoryStore, type CacheMeta, type CachedDecision, type VariationStore } from '../learning/varcache';

const DB = 'opengecko-variations', VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}

class IdbStore implements VariationStore {
  private db: Promise<IDBDatabase>;
  constructor() {
    this.db = new Promise((resolve, reject) => {
      const open = indexedDB.open(DB, VERSION);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore('decisions', { keyPath: 'key' }).createIndex('family', 'familyKey');
        db.createObjectStore('meta', { keyPath: 'key' }).createIndex('family', 'familyKey');
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
  }
  private async tx(stores: string[], mode: IDBTransactionMode) { return (await this.db).transaction(stores, mode); }
  async put(e: CachedDecision) {
    const t = await this.tx(['decisions', 'meta'], 'readwrite');
    t.objectStore('decisions').put(e);
    t.objectStore('meta').put({ key: e.key, familyKey: e.familyKey, bytes: e.bytes, lastUsed: e.lastUsed } satisfies CacheMeta);
    await new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  async byFamily(f: string) { return req((await this.tx(['decisions'], 'readonly')).objectStore('decisions').index('family').getAll(f)) as Promise<CachedDecision[]>; }
  async families() { const m = await this.meta(); return new Set(m.map((x) => x.familyKey)); }
  async meta() { return req((await this.tx(['meta'], 'readonly')).objectStore('meta').getAll()) as Promise<CacheMeta[]>; }
  async remove(keys: string[]) {
    if (!keys.length) return;
    const t = await this.tx(['decisions', 'meta'], 'readwrite');
    for (const k of keys) { t.objectStore('decisions').delete(k); t.objectStore('meta').delete(k); }
    await new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }
  async touch(key: string, now: number) {
    const t = await this.tx(['decisions', 'meta'], 'readwrite');
    const d = await req(t.objectStore('decisions').get(key)) as CachedDecision | undefined;
    if (d) { d.lastUsed = now; d.uses++; t.objectStore('decisions').put(d); t.objectStore('meta').put({ key, familyKey: d.familyKey, bytes: d.bytes, lastUsed: now }); }
  }
}

let store: VariationStore | null = null;
/** The app's variation store (IndexedDB when available, otherwise in memory for this page). */
export function variationStore(): VariationStore {
  if (!store) { try { store = typeof indexedDB !== 'undefined' ? new IdbStore() : new MemoryStore(); } catch { store = new MemoryStore(); } }
  return store;
}
