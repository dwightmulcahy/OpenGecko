/// <reference lib="webworker" />
/*
 * Runs the live advisor's solves off the main thread. The page sends the table state and the stats of
 * consenting players; the worker keeps one PostflopAdvisor so ranges carry over between streets.
 */
import { PostflopAdvisor } from './postflop';
import { preflopAdvice, type Advice } from './preflop';
import { streetOf, type TableState } from './state';
import type { PlayerStats } from './tracker';

export interface AdviseRequest { id: number; state: TableState; stats: [string, PlayerStats][] }
export interface AdviseReply { id: number; advice?: Advice; error?: string; ms: number }

const post = new PostflopAdvisor();

self.onmessage = (e: MessageEvent<AdviseRequest>) => {
  const { id, state, stats } = e.data, t0 = performance.now(), m = new Map(stats), of = (n: string) => m.get(n);
  try {
    const advice = streetOf(state.board) === 'preflop' ? preflopAdvice(state, of) : post.advise(state, of);
    (self as unknown as Worker).postMessage({ id, advice, ms: performance.now() - t0 } satisfies AdviseReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, error: (err as Error).message, ms: performance.now() - t0 } satisfies AdviseReply);
  }
};
