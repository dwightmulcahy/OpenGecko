// 5-7 card hand evaluator. Returns an integer; higher = stronger.
// Layout: category << 20 | five 4-bit kicker ranks.
export const HAND_CATEGORIES = [
  'High card', 'Pair', 'Two pair', 'Trips', 'Straight', 'Flush', 'Full house', 'Quads', 'Straight flush',
];

const counts = new Uint8Array(13);
const suitMask = new Uint16Array(4);
const suitCount = new Uint8Array(4);

function topBits(mask: number, n: number): number {
  let v = 0, got = 0;
  for (let r = 12; r >= 0 && got < n; r--) {
    if (mask & (1 << r)) { v = (v << 4) | r; got++; }
  }
  return v << (4 * (5 - got));
}

/** Highest straight rank (top card) in a 13-bit rank mask, or -1. Handles the wheel. */
function straightHigh(mask: number): number {
  const m = (mask << 1) | ((mask >> 12) & 1); // bit0 = ace-low
  for (let top = 13; top >= 4; top--) {
    if (((m >> (top - 4)) & 0x1f) === 0x1f) return top - 1;
  }
  return -1;
}

export function evaluate(cards: ArrayLike<number>, n = cards.length): number {
  counts.fill(0); suitMask.fill(0); suitCount.fill(0);
  let rankMask = 0;
  for (let i = 0; i < n; i++) {
    const c = cards[i], r = c >> 2, s = c & 3;
    counts[r]++; suitMask[s] |= 1 << r; suitCount[s]++; rankMask |= 1 << r;
  }
  for (let s = 0; s < 4; s++) {
    if (suitCount[s] >= 5) {
      const sh = straightHigh(suitMask[s]);
      if (sh >= 0) return (8 << 20) | (sh << 16);
      return (5 << 20) | topBits(suitMask[s], 5);
    }
  }
  let quad = -1, trips1 = -1, trips2 = -1, pair1 = -1, pair2 = -1;
  for (let r = 12; r >= 0; r--) {
    const k = counts[r];
    if (k === 4) quad = r;
    else if (k === 3) { if (trips1 < 0) trips1 = r; else if (trips2 < 0) trips2 = r; }
    else if (k === 2) { if (pair1 < 0) pair1 = r; else if (pair2 < 0) pair2 = r; }
  }
  if (quad >= 0) return (7 << 20) | (quad << 16) | (topBits(rankMask & ~(1 << quad), 1) >> 4);
  if (trips1 >= 0 && (trips2 >= 0 || pair1 >= 0)) {
    const p = Math.max(trips2, pair1);
    return (6 << 20) | (trips1 << 16) | (p << 12);
  }
  const sh = straightHigh(rankMask);
  if (sh >= 0) return (4 << 20) | (sh << 16);
  if (trips1 >= 0) return (3 << 20) | (trips1 << 16) | (topBits(rankMask & ~(1 << trips1), 2) >> 4);
  if (pair1 >= 0 && pair2 >= 0) {
    const rest = rankMask & ~(1 << pair1) & ~(1 << pair2);
    return (2 << 20) | (pair1 << 16) | (pair2 << 12) | (topBits(rest, 1) >> 8);
  }
  if (pair1 >= 0) return (1 << 20) | (pair1 << 16) | (topBits(rankMask & ~(1 << pair1), 3) >> 4);
  return topBits(rankMask, 5);
}

export const categoryOf = (v: number) => HAND_CATEGORIES[v >> 20];
