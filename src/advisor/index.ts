/*
 * Live advisor for the ClubGG research study (consenting private club only): turns a TableState into
 * advice and keeps opponent stats and the research log. The screen reader and the side window live in
 * the macOS companion app; this module has no UI and no I/O.
 */
import { preflopAdvice, PREFLOP_DEFAULTS, type Advice, type PreflopOptions } from './preflop';
import { PostflopAdvisor, POSTFLOP_DEFAULTS, type PostflopOptions } from './postflop';
import { ConsentRegistry, ResearchLog } from './research';
import { streetOf, type TableState } from './state';
import { updateStats, type PlayerStats } from './tracker';

export type { Advice } from './preflop';
export * from './state';
export { ConsentRegistry, ResearchLog, pseudonym } from './research';
export { estimate, type PlayerStats } from './tracker';

export class LiveAdvisor {
  readonly stats = new Map<string, PlayerStats>();
  readonly postflop: PostflopAdvisor;
  readonly log: ResearchLog;

  constructor(readonly consent: ConsentRegistry, salt: string, private pre: PreflopOptions = PREFLOP_DEFAULTS, post: PostflopOptions = POSTFLOP_DEFAULTS) {
    this.postflop = new PostflopAdvisor(post);
    this.log = new ResearchLog(salt);
  }

  /** Stats of a consenting player (undefined for everyone else: defaults are used). */
  statsOf = (name: string) => (this.consent.has(name) ? this.stats.get(name) : undefined);

  /** Advice for the hero's current decision (call when `toAct === hero`). Logged for the study. */
  advise(t: TableState): Advice {
    if (t.toAct !== t.hero) return { source: 'none', actions: [], best: '', notes: ['Not your turn.'], exploit: [] };
    if (t.heroCards.length !== 2) return { source: 'none', actions: [], best: '', notes: ['Hole cards not read.'], exploit: [] };
    let a: Advice;
    try {
      a = streetOf(t.board) === 'preflop' ? preflopAdvice(t, this.statsOf, this.pre) : this.postflop.advise(t, this.statsOf);
    } catch (e) {
      a = { source: 'none', actions: [], best: '', notes: [`Advisor error: ${(e as Error).message}`], exploit: [] };
    }
    this.log.logAdvice(t, a);
    return a;
  }

  /** A hand finished: update stats of consenting players and log the result. */
  handComplete(final: TableState, heroNet: number) {
    updateStats(this.stats, final, (n) => this.consent.has(n));
    this.log.logHand({ t: new Date().toISOString(), handId: final.handId, heroNet, showdown: final.seats.some((s) => s.cards?.length), players: final.seats.length });
  }
}
