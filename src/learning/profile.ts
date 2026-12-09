// Learning profile: create, append, migrate, serialise (issue #16).
import { resolveConfig, type LearningConfig } from './config';
import type { DecisionRecord, LearningProfile, LegacyGrade, SpotFeatures } from './types';

export type DecisionPatch = Omit<Partial<DecisionRecord>, 'spot'> & { spot?: Partial<SpotFeatures> };
import { learningLog, type LearningLog } from './log';

export const PROFILE_VERSION = 1;

export function createProfile(now = Date.now()): LearningProfile {
  return { v: 1, createdAt: now, decisions: [], archivedCount: 0, settings: {} };
}

/** Appends a decision, enforcing the size cap. Returns the profile (mutated). */
export function appendDecision(p: LearningProfile, d: DecisionRecord, cfg: LearningConfig = resolveConfig(), log: LearningLog = learningLog) {
  p.decisions.push(d);
  const over = p.decisions.length - cfg.maxDecisions;
  if (over > 0) { p.decisions.splice(0, over); p.archivedCount += over; }
  log.emit('decision.recorded', { id: d.id, kind: d.scenario.kind, family: d.scenario.familyKey, grade: d.legacyGrade, evLossNorm: d.evLossNorm });
  return p;
}

/** Merges asynchronously computed fields (equity etc.) into a stored decision. */
export function patchDecision(p: LearningProfile, id: string, patch: DecisionPatch) {
  const d = p.decisions.find((x) => x.id === id);
  if (!d) return false;
  const { spot, ...rest } = patch;
  Object.assign(d, rest);
  if (spot) Object.assign(d.spot, spot);
  return true;
}

export const priorEncounters = (p: LearningProfile, familyKey: string) => p.decisions.reduce((n, d) => n + (d.scenario.familyKey === familyKey ? 1 : 0), 0);

/** Old trainer stats record (src/ui/store.ts DrillRecord). */
export interface LegacyDrillRecord {
  t: number; mode: string; category: string; grade: LegacyGrade; evLoss: number | null;
  street?: string; position?: string; potType?: string; review?: boolean;
}

const GRADES: LegacyGrade[] = ['perfect', 'good', 'inaccuracy', 'mistake'];

/** Imports old stats as minimal decision records so history isn't lost. */
export function migrateLegacy(records: unknown): DecisionRecord[] {
  if (!Array.isArray(records)) return [];
  return records.filter((r): r is LegacyDrillRecord => !!r && typeof r === 'object' && typeof (r as LegacyDrillRecord).t === 'number'
    && GRADES.includes((r as LegacyDrillRecord).grade)).map((r, i) => {
    const street = (r.street ?? 'Preflop').toLowerCase() as DecisionRecord['spot']['street'];
    const kind = /push\/fold/i.test(r.category) ? 'pushfold' : r.mode === 'postflop' ? 'postflop' : 'preflop';
    const family = `legacy:${r.category}`;
    return {
      id: `m${r.t.toString(36)}-${i}`, t: r.t, sessionId: 'legacy', mode: 'random', source: 'training',
      scenario: { kind, key: family, familyKey: family },
      spot: {
        format: kind === 'pushfold' ? 'tournament' : 'cash', street, heroPos: r.position ?? '', villainPos: null, players: 2,
        effStackBb: 0, potBb: 0, spr: null, board: [], texture: null, line: [], facingBb: 0, potOdds: null, heroCards: [],
        handClass: '', madeHand: null, heroEquity: null, rangeEquity: null, nutShare: null, comboVsClass: null,
      },
      actions: [], chosen: -1,
      evLossBb: null, evLossNorm: typeof r.evLoss === 'number' && Number.isFinite(r.evLoss) && kind === 'postflop' ? r.evLoss / 100 : null,
      legacyGrade: r.grade, concepts: [], decisionMs: null, priorEncounters: 0,
      solver: { engine: 'legacy', version: '0', configHash: '' }, migrated: true,
    } satisfies DecisionRecord;
  });
}

/** Validates and upgrades a stored profile; anything unreadable becomes a fresh profile. */
export function loadProfile(raw: unknown, legacy?: unknown, now = Date.now(), log: LearningLog = learningLog): LearningProfile {
  const p = raw as Partial<LearningProfile> | null;
  if (p && typeof p === 'object' && p.v === PROFILE_VERSION && Array.isArray(p.decisions)) {
    return { v: 1, createdAt: typeof p.createdAt === 'number' ? p.createdAt : now, decisions: p.decisions.filter((d) => d && typeof d.id === 'string'),
      archivedCount: typeof p.archivedCount === 'number' ? p.archivedCount : 0, settings: p.settings && typeof p.settings === 'object' ? p.settings : {},
      ...(typeof p.handClock === 'number' ? { handClock: p.handClock } : {}),
      ...(Array.isArray(p.schedule) ? { schedule: p.schedule.filter((it) => it && typeof it.key === 'string' && typeof it.step === 'number') } : {}) };
  }
  if (raw !== undefined && raw !== null) log.emit('profile.reset', { reason: 'unreadable or unknown version' });
  const fresh = createProfile(now);
  const imported = migrateLegacy(legacy);
  if (imported.length) { fresh.decisions = imported; log.emit('profile.migrated', { records: imported.length }); }
  return fresh;
}

export const serializeProfile = (p: LearningProfile) => JSON.stringify(p);
