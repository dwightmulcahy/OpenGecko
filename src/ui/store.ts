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

let stats: DrillRecord[] = load(KEY_STATS, []);
export const getStats = () => stats;
export function addStat(r: DrillRecord) { stats = [...stats.slice(-4999), r]; save(KEY_STATS, stats); }
export function clearStats() { stats = []; save(KEY_STATS, stats); }
