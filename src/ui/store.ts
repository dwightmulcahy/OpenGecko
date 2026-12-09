import { DEFAULT_CHARTS, resolveSpot, type ChartSpot } from '../data/charts';

const KEY_CHARTS = 'opengecko.charts.v1';
const KEY_STATS = 'opengecko.stats.v1';

function load<T>(key: string, fallback: T): T {
  try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : fallback; } catch { return fallback; }
}
function save(key: string, v: unknown) {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ }
}

let charts: ChartSpot[] = load(KEY_CHARTS, structuredClone(DEFAULT_CHARTS));
const listeners = new Set<() => void>();

export const getCharts = () => charts;
export function setCharts(next: ChartSpot[]) { charts = next; save(KEY_CHARTS, charts); listeners.forEach((f) => f()); }
export function resetCharts() { setCharts(structuredClone(DEFAULT_CHARTS)); }
export const onChartsChange = (f: () => void) => listeners.add(f);

/** Range presets for solver/equity inputs, derived from the charts. */
export function rangePresets(): { name: string; range: Float32Array }[] {
  const out: { name: string; range: Float32Array }[] = [];
  for (const spot of charts) {
    const { actions } = resolveSpot(spot);
    spot.actions.forEach((a, i) => out.push({ name: `${spot.name} · ${a.label}`, range: actions[i] }));
  }
  return out;
}

// ---------------------------------------------------------------- stats
export interface DrillRecord {
  t: number; mode: 'preflop' | 'postflop'; category: string; grade: Grade; evLoss: number;
  street?: 'Preflop' | 'Flop' | 'Turn' | 'River'; position?: string; potType?: string; review?: boolean;
}
export type Grade = 'perfect' | 'good' | 'inaccuracy' | 'mistake';

export interface Rating { value: number; history: number[] }
export interface Progress { records: DrillRecord[]; rating: Rating | null }

/**
 * Where trainer progress lives:
 * - local: this browser (localStorage). Used when the server has no player accounts, or offline.
 * - guest: this browser session only (sessionStorage), when accounts exist but you play as a guest.
 * - player: your account on the server; kept in memory and saved back after each change.
 */
export type ProgressMode = 'local' | 'guest' | 'player';
const KEY_RATING = 'opengecko.rating.v1';
let mode: ProgressMode = 'local';
let stats: DrillRecord[] = load(KEY_STATS, []);
let rating: Rating | null = load<Rating | null>(KEY_RATING, null);
let syncHook: ((p: Progress) => void) | null = null;
let syncTimer = 0;
const progressListeners = new Set<() => void>();

const store = (): Storage | null => {
  try { return mode === 'local' ? localStorage : mode === 'guest' ? sessionStorage : null; } catch { return null; }
};
function persist() {
  const st = store();
  if (st) {
    try { st.setItem(KEY_STATS, JSON.stringify(stats)); st.setItem(KEY_RATING, JSON.stringify(rating)); } catch { /* full or blocked */ }
  } else if (syncHook) {
    clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => syncHook?.({ records: stats, rating }), 800);
  }
  progressListeners.forEach((f) => f());
}

export const getProgressMode = () => mode;
export const onProgressChange = (f: () => void) => progressListeners.add(f);
export function setSyncHook(f: ((p: Progress) => void) | null) { syncHook = f; }

/** Switches where progress lives. For `player`, pass the progress loaded from the server. */
export function setProgressMode(next: ProgressMode, fromServer?: Progress) {
  clearTimeout(syncTimer);
  mode = next;
  if (next === 'player') { stats = fromServer?.records ?? []; rating = fromServer?.rating ?? null; }
  else {
    const st = store();
    const read = <T>(k: string, d: T): T => { try { const v = st?.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } };
    stats = read(KEY_STATS, []); rating = read<Rating | null>(KEY_RATING, null);
  }
  progressListeners.forEach((f) => f());
}

/** Progress saved in this browser's localStorage (offered for import into a new account). */
export function browserProgress(): Progress {
  return { records: load(KEY_STATS, []), rating: load<Rating | null>(KEY_RATING, null) };
}

export const getStats = () => stats;
export function addStat(r: DrillRecord) { stats = [...stats.slice(-4999), r]; persist(); }
export function clearStats() { stats = []; persist(); }
export const getStoredRating = () => rating;
export function setStoredRating(r: Rating | null) { rating = r; persist(); }
