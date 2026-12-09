// Persists the learning profile (issue #16) wherever trainer progress lives:
// local → localStorage, guest → sessionStorage, player → the server (/api/learning).
import { appendDecision, loadProfile, patchDecision, priorEncounters, serializeProfile } from '../learning/profile';
import { learningLog } from '../learning/log';
import { retag } from '../learning/tagger';
import { refreshDecision } from '../learning/capture';
import { detectLeaks, type Leak } from '../learning/leaks';
import { adaptWeights } from '../learning/select';
import { DEFAULTS, cfg, resolveConfig, setActiveConfig, type BucketWeights, type LearningConfigInput } from '../learning/config';
import { isMissGrade } from '../learning/grading';
import { computeAllMastery } from '../learning/mastery';
import { dueItems, migrateReviewQueue, onDecision } from '../learning/scheduler';
import { CLASS_COMBOS, classOfCombo, className } from '../engine/cards';
import type { DecisionRecord, LearningProfile } from '../learning/types';
import type { ProgressMode } from './store';

const KEY = 'opengecko.learning.v1';
const LEGACY_STATS = 'opengecko.stats.v1';
const LEGACY_REVIEW = 'opengecko.review.preflop.v1';

let mode: ProgressMode = 'local';
let profile: LearningProfile = readStorage('local');
let saveTimer = 0;
const listeners = new Set<() => void>();
export const sessionId = `s${Date.now().toString(36)}`;

function storageFor(m: ProgressMode): Storage | null {
  try { return m === 'local' ? localStorage : m === 'guest' ? sessionStorage : null; } catch { return null; }
}
function readStorage(m: ProgressMode): LearningProfile {
  const st = storageFor(m);
  const parse = (k: string) => { try { const v = st?.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } };
  const p = retagAll(loadProfile(parse(KEY), parse(LEGACY_STATS)));
  const old = parse(LEGACY_REVIEW);
  if (old) {
    const n = migrateReviewQueue(p, old, preflopReviewFamily, Date.now());
    if (n) learningLog.emit('schedule.migrated', { items: n });
    try { st?.removeItem(LEGACY_REVIEW); st?.setItem(KEY, serializeProfile(p)); } catch { /* ignore */ }
  }
  return p;
}

/** Main concept and family of a preflop chart spot + combo (matches the trainer's capture). */
export function preflopReviewFamily(x: { spotId: string; combo: number }) {
  const [r, c] = classOfCombo(x.combo);
  const id = x.spotId;
  const concept = id.startsWith('rfi-') ? 'pf.open_range' : /^(bb|sb)-vs-/.test(id) ? 'pf.blind_defense' : 'pf.call_vs_open';
  return { concept, familyKey: `preflop:${id}:${className(r, c)}` };
}

/** Combos of a class name such as "AKs" (for serving a review with fresh suits). */
export function combosOfClass(cls: string): number[] {
  for (let i = 0; i < 169; i++) if (className(Math.floor(i / 13), i % 13) === cls) return CLASS_COMBOS[i];
  return [];
}

/** Brings stored tags up to the current tagger version. */
function retagAll(p: LearningProfile) {
  const n = p.decisions.reduce((k, d) => k + (retag(d) ? 1 : 0), 0);
  if (n) learningLog.emit('profile.retagged', { decisions: n });
  return p;
}

async function putRemote(p: LearningProfile) {
  try {
    const r = await fetch('/api/learning', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ profile: p }) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    learningLog.emit('profile.saved', { to: 'server', decisions: p.decisions.length });
  } catch (e) { learningLog.emit('profile.save_failed', { error: (e as Error).message }); }
}

function persist() {
  const st = storageFor(mode);
  if (st) {
    try { st.setItem(KEY, serializeProfile(profile)); } catch (e) { learningLog.emit('profile.save_failed', { error: (e as Error).message }); }
  } else {
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => putRemote(profile), 1200);
  }
  listeners.forEach((f) => f());
}

/** Switch storage when the player signs in or out. For `player`, pass the server's profile and old stats. */
export function setLearningMode(next: ProgressMode, fromServer?: { profile: unknown; legacyRecords?: unknown }) {
  clearTimeout(saveTimer);
  mode = next;
  profile = next === 'player' ? retagAll(loadProfile(fromServer?.profile ?? null, fromServer?.legacyRecords)) : readStorage(next);
  learningLog.emit('profile.loaded', { mode, decisions: profile.decisions.length });
  if (next === 'player' && !fromServer?.profile && profile.decisions.length) persist(); // first save of migrated records
  listeners.forEach((f) => f());
}

export const getLearningProfile = () => profile;
export const onLearningChange = (f: () => void) => listeners.add(f);
export function recordDecision(d: DecisionRecord) {
  appendDecision(profile, d);
  for (const e of onDecision(profile, d, Date.now(), Math.random)) learningLog.emit(`schedule.${e.type}`, { ...e });
  persist();
}
/** Due review items (concept × family), most overdue first. */
export const dueReviews = (filter?: Parameters<typeof dueItems>[2]) => dueItems(profile, Date.now(), filter);
export const scheduledCount = () => profile.schedule?.length ?? 0;
export function clearSchedule() { profile.schedule = []; persist(); }
export function patchRecordedDecision(id: string, patch: Parameters<typeof patchDecision>[2]) {
  if (patchDecision(profile, id, patch)) {
    const d = profile.decisions.find((x) => x.id === id)!;
    refreshDecision(d); // equity features can change the grade and the tags
    learningLog.emit('decision.patched', { id, fields: Object.keys(patch.spot ?? patch), concepts: d.concepts.map((t) => t.id) });
    persist();
  }
}
export const encountersOf = (familyKey: string) => priorEncounters(profile, familyKey);

/** Current per-concept mastery (frequency leaks included), for the dashboard and selector. */
export function masterySnapshot(now = Date.now()) {
  const leaks = detectLeaks(profile.decisions);
  return { leaks, mastery: computeAllMastery(profile.decisions, { now, leaks }) };
}

/**
 * Bucket weights for the selector, adapted once per session from the previous session
 * (mean mastery and error rate; see adaptWeights).
 */
export function selectionWeights(leaks?: Leak[]): BucketWeights {
  const s = profile.settings as { bucketWeights?: BucketWeights; weightsSession?: string };
  if (s.weightsSession === sessionId && s.bucketWeights) return s.bucketWeights;
  const current = s.bucketWeights ?? cfg().selection.buckets;
  const prevId = [...profile.decisions].reverse().find((d) => d.sessionId !== sessionId && !d.migrated)?.sessionId;
  const prev = prevId ? profile.decisions.filter((d) => d.sessionId === prevId && d.grade && d.grade !== 'unscorable') : [];
  let next = current;
  if (prev.length >= 10) {
    const m = [...computeAllMastery(profile.decisions, { now: Date.now(), leaks }).values()].map((x) => x.score);
    const meanMastery = m.length ? m.reduce((a, b) => a + b, 0) / m.length : 50;
    const errorRate = prev.filter((d) => isMissGrade(d.grade!)).length / prev.length;
    next = adaptWeights(current, { meanMastery, errorRate });
    learningLog.emit('select.weights', { meanMastery, errorRate, weights: next });
  }
  s.bucketWeights = next;
  s.weightsSession = sessionId;
  return next;
}

// ------------------------------------------------------------------ settings (issue #29)
/** Applies the profile's saved settings (clamped) as the engine's active config. */
function applySettings() {
  const raw = (profile.settings as { config?: unknown }).config;
  const c = resolveConfig(raw ?? {});
  if (raw !== undefined && (typeof raw !== 'object' || raw === null)) learningLog.emit('settings.reset', { reason: 'malformed settings' });
  setActiveConfig(c);
}
export const getSettings = () => cfg();
/** The raw overrides the player saved (what the Advanced view edits). */
export const getSettingOverrides = (): LearningConfigInput => ((profile.settings as { config?: LearningConfigInput }).config ?? {});
/** Merges a change into the saved settings, re-clamps and persists (follows the player across devices). */
export function updateSettings(change: LearningConfigInput) {
  const merged = mergeInput(getSettingOverrides(), change);
  (profile.settings as { config?: LearningConfigInput }).config = merged;
  delete (profile.settings as { bucketWeights?: unknown }).bucketWeights; // the mix may have changed
  applySettings();
  learningLog.emit('settings.changed', { change });
  persist();
}
export function resetSettings() {
  delete (profile.settings as { config?: unknown }).config;
  applySettings();
  learningLog.emit('settings.reset', { reason: 'reset to defaults' });
  persist();
}
function mergeInput(a: unknown, b: unknown): LearningConfigInput {
  if (!a || typeof a !== 'object' || Array.isArray(a)) return (b ?? {}) as LearningConfigInput;
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [k, v] of Object.entries((b ?? {}) as Record<string, unknown>)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? mergeInput(out[k], v) : v;
  }
  return out as LearningConfigInput;
}
applySettings();
onLearningChange(() => { if ((profile.settings as { config?: unknown }).config !== lastApplied) { lastApplied = (profile.settings as { config?: unknown }).config; applySettings(); } });
let lastApplied: unknown = (profile.settings as { config?: unknown }).config;
