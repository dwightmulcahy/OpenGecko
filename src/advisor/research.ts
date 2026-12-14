/*
 * Research bookkeeping for the ClubGG study: consent registry, pseudonyms, and a log of every decision
 * (what the advisor recommended, what the hero did, the hand's result) exported as CSV without
 * screen names.
 */
import { cardsToString } from '../engine/cards';
import type { Advice } from './preflop';
import type { TableState } from './state';
import { positions, streetOf } from './state';

export interface ConsentRecord { name: string; consented: boolean; at: string; note?: string }

export class ConsentRegistry {
  private m = new Map<string, ConsentRecord>();
  constructor(records: ConsentRecord[] = []) { for (const r of records) this.m.set(norm(r.name), r); }
  set(name: string, consented: boolean, note?: string, at = new Date().toISOString()) { this.m.set(norm(name), { name, consented, at, note }); }
  /** Only players who said yes are tracked; unknown names are not. */
  has(name: string) { return this.m.get(norm(name))?.consented === true; }
  list() { return [...this.m.values()]; }
}
const norm = (n: string) => n.trim().toLowerCase();

/** Stable pseudonym for a screen name: "P" + 8 hex chars of FNV-1a over salt + name. */
export function pseudonym(name: string, salt: string): string {
  let h = 0x811c9dc5;
  for (const ch of salt + '\u0000' + norm(name)) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0; }
  return 'P' + h.toString(16).padStart(8, '0');
}

export interface DecisionLog {
  t: string; handId: string; street: string; heroPos: string; players: number; heroCards: string; board: string;
  source: Advice['source']; recommended: string; freqs: string; evs: string; exploitUsed: boolean;
  /** Filled when the hero's action is seen. */
  taken?: string;
  /** Opponents in the hand, pseudonymized. */
  opponents: string;
}
export interface HandLog { t: string; handId: string; heroNet: number; showdown: boolean; players: number }

export class ResearchLog {
  decisions: DecisionLog[] = [];
  hands: HandLog[] = [];
  constructor(private salt: string) {}

  logAdvice(t: TableState, a: Advice): DecisionLog {
    const pos = positions(t);
    const d: DecisionLog = {
      t: new Date().toISOString(), handId: t.handId, street: streetOf(t.board), heroPos: pos.get(t.hero) ?? '', players: t.seats.filter((s) => s.inHand).length,
      heroCards: cardsToString(t.heroCards), board: cardsToString(t.board), source: a.source, recommended: a.best,
      freqs: a.actions.map((x) => `${x.label}:${x.freq.toFixed(3)}`).join('|'), evs: a.actions.map((x) => `${x.label}:${x.ev === undefined || !Number.isFinite(x.ev) ? '' : x.ev.toFixed(3)}`).join('|'),
      exploitUsed: a.exploit.length > 0,
      opponents: t.seats.filter((s) => s.inHand && s.seat !== t.hero).map((s) => pseudonym(s.name, this.salt)).join('|'),
    };
    this.decisions.push(d);
    return d;
  }
  logTaken(handId: string, taken: string) {
    const d = [...this.decisions].reverse().find((x) => x.handId === handId && x.taken === undefined);
    if (d) d.taken = taken;
  }
  logHand(h: HandLog) { this.hands.push(h); }

  /** CSV of decisions (no screen names: opponents are pseudonyms). */
  decisionsCsv(): string { return toCsv(this.decisions as unknown as Record<string, unknown>[], ['t', 'handId', 'street', 'heroPos', 'players', 'heroCards', 'board', 'source', 'recommended', 'taken', 'freqs', 'evs', 'exploitUsed', 'opponents']); }
  handsCsv(): string { return toCsv(this.hands as unknown as Record<string, unknown>[], ['t', 'handId', 'heroNet', 'showdown', 'players']); }
}

function toCsv(rows: Record<string, unknown>[], cols: string[]): string {
  const esc = (v: unknown) => { const s = v === undefined || v === null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}
