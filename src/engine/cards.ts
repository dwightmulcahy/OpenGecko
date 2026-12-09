// Card encoding: card = rank * 4 + suit. rank 0 = '2' ... 12 = 'A'; suit 0..3 = c,d,h,s
export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';
export const SUIT_SYMBOLS = ['♣', '♦', '♥', '♠'];

export const rankOf = (c: number) => c >> 2;
export const suitOf = (c: number) => c & 3;

export function cardToString(c: number): string {
  return RANKS[rankOf(c)] + SUITS[suitOf(c)];
}

export function cardFromString(s: string): number {
  const r = RANKS.indexOf(s[0]?.toUpperCase());
  const su = SUITS.indexOf(s[1]?.toLowerCase());
  if (r < 0 || su < 0) throw new Error(`Invalid card: ${s}`);
  return r * 4 + su;
}

/** Parses "AsKd7c" or "As Kd 7c" into card ids. Throws on duplicates. */
export function parseCards(s: string): number[] {
  const clean = s.replace(/[\s,]+/g, '');
  if (clean.length % 2) throw new Error(`Invalid card list: ${s}`);
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 2) {
    const c = cardFromString(clean.slice(i, i + 2));
    if (out.includes(c)) throw new Error(`Duplicate card: ${cardToString(c)}`);
    out.push(c);
  }
  return out;
}

export const cardsToString = (cs: number[]) => cs.map(cardToString).join('');

// ---- Hole-card combos: 1326 indexed pairs (c1 > c2) ----
export const NUM_COMBOS = 1326;
export const COMBO_C1 = new Uint8Array(NUM_COMBOS); // higher card
export const COMBO_C2 = new Uint8Array(NUM_COMBOS); // lower card
const COMBO_INDEX = new Int16Array(52 * 52).fill(-1);
{
  let k = 0;
  for (let a = 1; a < 52; a++) {
    for (let b = 0; b < a; b++) {
      COMBO_C1[k] = a;
      COMBO_C2[k] = b;
      COMBO_INDEX[a * 52 + b] = k;
      COMBO_INDEX[b * 52 + a] = k;
      k++;
    }
  }
}
export const comboIndex = (a: number, b: number) => COMBO_INDEX[a * 52 + b];
export const comboToString = (k: number) => cardToString(COMBO_C1[k]) + cardToString(COMBO_C2[k]);

// ---- 13x13 hand classes. Grid row/col 0 = Ace. row<col suited, row>col offsuit ----
export function classOfCombo(k: number): [number, number] {
  const c1 = COMBO_C1[k], c2 = COMBO_C2[k];
  const r1 = 12 - rankOf(c1), r2 = 12 - rankOf(c2); // grid index (0 = A)
  const hi = Math.min(r1, r2), lo = Math.max(r1, r2);
  if (hi === lo) return [hi, hi];
  return suitOf(c1) === suitOf(c2) ? [hi, lo] : [lo, hi];
}

export function className(row: number, col: number): string {
  const a = RANKS[12 - Math.min(row, col)], b = RANKS[12 - Math.max(row, col)];
  if (row === col) return a + b;
  return a + b + (row < col ? 's' : 'o');
}

/** Combo indices belonging to each of the 169 classes, keyed row*13+col. */
export const CLASS_COMBOS: number[][] = Array.from({ length: 169 }, () => []);
for (let k = 0; k < NUM_COMBOS; k++) {
  const [r, c] = classOfCombo(k);
  CLASS_COMBOS[r * 13 + c].push(k);
}

export function overlaps(k: number, cards: number[]): boolean {
  return cards.includes(COMBO_C1[k]) || cards.includes(COMBO_C2[k]);
}
