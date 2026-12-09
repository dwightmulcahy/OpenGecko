// Persists the learning profile (issue #16) wherever trainer progress lives:
// local → localStorage, guest → sessionStorage, player → the server (/api/learning).
import { appendDecision, loadProfile, patchDecision, priorEncounters, serializeProfile } from '../learning/profile';
import { learningLog } from '../learning/log';
import { retag } from '../learning/tagger';
import { refreshDecision } from '../learning/capture';
import { detectLeaks } from '../learning/leaks';
import { computeAllMastery } from '../learning/mastery';
import type { DecisionRecord, LearningProfile } from '../learning/types';
import type { ProgressMode } from './store';

const KEY = 'opengecko.learning.v1';
const LEGACY_STATS = 'opengecko.stats.v1';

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
  return retagAll(loadProfile(parse(KEY), parse(LEGACY_STATS)));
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
export function recordDecision(d: DecisionRecord) { appendDecision(profile, d); persist(); }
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
