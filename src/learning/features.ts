// Spot features shared by the tagger, the scheduler and scenario keys (issue #16).
import { categoryOf, evaluate } from '../engine/evaluator';
import { icm } from '../engine/icm';
import type { BoardTexture, Street } from './types';

export function boardTexture(board: number[]): BoardTexture | null {
  if (board.length < 3) return null;
  const ranks = board.map((c) => c >> 2), suits = board.map((c) => c & 3);
  const suitCounts = [0, 0, 0, 0];
  suits.forEach((s) => suitCounts[s]++);
  const maxSuit = Math.max(...suitCounts);
  const flop = suits.slice(0, 3);
  const distinct = [...new Set(ranks)].sort((a, b) => a - b);
  // with the ace also low, is there a 5-rank window holding three distinct ranks?
  const withWheel = distinct.includes(12) ? [-1, ...distinct] : distinct;
  let connected = false;
  for (let i = 0; i + 2 < withWheel.length; i++) if (withWheel[i + 2] - withWheel[i] <= 4) connected = true;
  return {
    paired: distinct.length < ranks.length,
    monotone: maxSuit >= 3 && new Set(flop).size === 1,
    twoTone: maxSuit === 2 || (board.length > 3 && maxSuit >= 3 && new Set(flop).size !== 1),
    rainbow: maxSuit === 1 || (board.length === 3 && new Set(flop).size === 3),
    connected,
    highCard: Math.max(...ranks),
  };
}

/** Compact texture code for family keys, e.g. "A-p2c" = ace high, paired, two-tone, connected. */
export function textureCode(t: BoardTexture | null): string {
  if (!t) return 'pre';
  return `${'23456789TJQKA'[t.highCard]}-${t.paired ? 'p' : ''}${t.monotone ? 'm' : t.twoTone ? '2' : 'r'}${t.connected ? 'c' : ''}`;
}

export const streetOfBoard = (board: number[]): Street => (board.length === 0 ? 'preflop' : board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river');

export function madeHand(cards: number[], board: number[]): string | null {
  return board.length >= 3 ? categoryOf(evaluate([...cards, ...board])) : null;
}

export const potOdds = (facing: number, pot: number) => (facing > 0 ? facing / (pot + facing) : null);

/** Stack band for family keys: short / mid / deep push-fold stacks. */
export const stackBand = (bb: number) => (bb <= 7 ? 's' : bb <= 12 ? 'm' : bb <= 18 ? 'l' : 'x');

/** Action shape of a line, e.g. "Check>Bet" (sizes and seats dropped) for family keys. */
export const lineShape = (line: string[]) => line.filter((l) => !/^(Flop|Turn|River) /.test(l)).map((l) => l.split(' ')[1] ?? '').join('>') || 'start';

/**
 * ICM risk premium for a two-way push/fold call: equity needed to call under ICM minus the
 * equity needed in chip EV. `shover`/`caller` are seat indexes (0 BTN, 1 SB, 2 BB) with the
 * SB posting `sb` and the BB posting `bb`. Returns null for 3-way spots.
 */
export function riskPremium(stacks: number[], payouts: number[], shover: number, caller: number, sb = 0.5, bb = 1): number | null {
  if (shover === caller || stacks.length !== 3) return null;
  const posted = [0, Math.min(sb, stacks[1]), Math.min(bb, stacks[2])];
  const eff = Math.min(stacks[shover], stacks[caller]);
  const third = 3 - shover - caller;
  const dead = posted[third];
  const after = (heroDelta: number, shoverDelta: number) => {
    const s = stacks.slice();
    s[caller] += heroDelta; s[shover] += shoverDelta; s[third] -= dead;
    return s;
  };
  const win = after(eff + dead, -eff), lose = after(-eff, eff + dead), fold = after(-posted[caller], posted[caller] + dead);
  const req = (val: (s: number[]) => number) => {
    const [w, l, f] = [val(win), val(lose), val(fold)];
    return w - l > 0 ? (f - l) / (w - l) : null;
  };
  const icmReq = req((s) => icm(s, payouts)[caller]), chipReq = req((s) => s[caller]);
  return icmReq === null || chipReq === null ? null : +(icmReq - chipReq).toFixed(4);
}
