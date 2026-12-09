// Hand history for the trainer: every drill is saved as a replayable snapshot in this browser.
import type { Grade } from './store';
import type { TableState } from './table';

export interface ReplayOption { label: string; color: string; freq: number; ev: number }
export interface ReplayStep {
  title: string;
  scenario: string;
  table: TableState;
  street: string;
  position: string;
  options: ReplayOption[];
  chosen: number;
  grade: Grade;
  note: string;
  explain: string[];
  /** Learning-engine decision recorded for this step (links from the Progress drill-down). */
  decisionId?: string;
}
export interface HandRecord {
  id: string;
  t: number;
  kind: 'preflop' | 'postflop' | 'full';
  title: string;
  steps: ReplayStep[];
  /** Final table (full hands): showdown or fold result. */
  end?: { table: TableState; banner: string; line: string };
}

const KEY = 'opengecko.hands.v1';
const MAX = 300;

let hands: HandRecord[] = load();

function load(): HandRecord[] {
  try { const s = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(s) ? s : []; } catch { return []; }
}
function save() {
  // Drop the oldest hands if storage is full.
  for (let keep = hands.length; keep > 0; keep = Math.floor(keep * 0.8)) {
    try { localStorage.setItem(KEY, JSON.stringify(hands.slice(-keep))); hands = hands.slice(-keep); return; } catch { /* quota */ }
  }
}

export const getHands = () => hands;
export const newHandId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

/** Adds or replaces (same id) a hand record. */
export function saveHand(rec: HandRecord) {
  const i = hands.findIndex((x) => x.id === rec.id);
  if (i >= 0) hands[i] = rec; else hands.push(rec);
  if (hands.length > MAX) hands = hands.slice(-MAX);
  save();
}

export function clearHands() { hands = []; save(); }

export const isMistakeGrade = (g: Grade) => g === 'inaccuracy' || g === 'mistake';
export const handHasMiss = (h: HandRecord) => h.steps.some((s) => isMistakeGrade(s.grade));

export interface HandFilter { missesOnly: boolean; street: string; position: string }
export function filterHands(f: HandFilter): HandRecord[] {
  return hands.filter((h) =>
    (!f.missesOnly || handHasMiss(h)) &&
    (!f.street || h.steps.some((s) => s.street === f.street)) &&
    (!f.position || h.steps.some((s) => s.position === f.position)),
  ).reverse();
}

export function exportHands(): string { return JSON.stringify({ version: 1, hands }, null, 1); }

/** Merges hands from an export (by id). Returns how many were added. */
export function importHands(text: string): number {
  const data = JSON.parse(text);
  const list: HandRecord[] = Array.isArray(data) ? data : data?.hands;
  if (!Array.isArray(list) || !list.every((h) => h && typeof h.id === 'string' && Array.isArray(h.steps))) throw new Error('Not an OpenGecko hand export');
  const have = new Set(hands.map((h) => h.id));
  const fresh = list.filter((h) => !have.has(h.id));
  hands = [...hands, ...fresh].sort((a, b) => a.t - b.t).slice(-MAX);
  save();
  return fresh.length;
}
