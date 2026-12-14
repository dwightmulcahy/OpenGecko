/*
 * Table state for the live advisor (ClubGG research study). Everything is in big blinds; the screen
 * reader converts chips to bb before building a TableState.
 */
export type Street = 'preflop' | 'flop' | 'turn' | 'river';
export const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river'];

export interface SeatState {
  seat: number;
  /** Screen name as shown by the client (pseudonymized before anything is exported). */
  name: string;
  /** Chips behind, not counting `bet`. */
  stack: number;
  /** Chips put in on the current street. */
  bet: number;
  /** Still holding cards in this hand. */
  inHand: boolean;
  /** Cards shown at showdown, if any. */
  cards?: number[];
}

export type ActionKind = 'post' | 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';
export interface ActionEvent {
  seat: number;
  street: Street;
  kind: ActionKind;
  /** Total the player has put in on this street after the action (bb). */
  to: number;
}

export interface TableState {
  handId: string;
  seats: SeatState[];
  /** Seat number of the dealer button. */
  button: number;
  /** Seat number of the hero. */
  hero: number;
  heroCards: number[];
  board: number[];
  /** Chips collected from earlier streets, antes included (not this street's bets). */
  pot: number;
  ante: number;
  actions: ActionEvent[];
  /** Seat whose turn it is (null between hands). */
  toAct: number | null;
  /** SNG / tournament payouts, largest first (any units). */
  payouts: number[];
}

export const streetOf = (board: number[]): Street => (board.length === 0 ? 'preflop' : board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river');

/** Seats still in the tournament (chips behind or in front), clockwise from the seat after the button. */
export function activeOrder(t: TableState): SeatState[] {
  const live = t.seats.filter((s) => s.stack + s.bet > 0 || s.inHand).sort((a, b) => a.seat - b.seat);
  const i = live.findIndex((s) => s.seat > t.button);
  return i < 0 ? live : [...live.slice(i), ...live.slice(0, i)];
}

/**
 * Position names by seat: BTN, SB, BB, then UTG… CO. Heads-up the button is the small blind
 * (reported as 'SB', as the charts and push/fold models expect).
 */
export function positions(t: TableState): Map<number, string> {
  const order = activeOrder(t), n = order.length, out = new Map<number, string>();
  if (n === 2) {
    const btn = order.find((s) => s.seat === t.button) ?? order[1];
    out.set(btn.seat, 'SB');
    out.set(order.find((s) => s !== btn)!.seat, 'BB');
    return out;
  }
  // order[0] = SB, order[1] = BB, …, order[n-1] = BTN; the k seats between: UTG first, then counted back from the button
  const back = ['CO', 'HJ', 'LJ', 'UTG2', 'UTG1'], k = n - 3;
  order.forEach((s, i) => {
    if (i === 0) out.set(s.seat, 'SB');
    else if (i === 1) out.set(s.seat, 'BB');
    else if (i === n - 1) out.set(s.seat, 'BTN');
    else { const j = i - 2; out.set(s.seat, j === 0 ? 'UTG' : back[k - 1 - j] ?? 'UTG'); }
  });
  return out;
}

/** The hero's and the other seats' totals, and what the hero faces on this street. */
export function facing(t: TableState) {
  const hero = t.seats.find((s) => s.seat === t.hero)!;
  const maxBet = Math.max(...t.seats.filter((s) => s.inHand).map((s) => s.bet));
  return { hero, toCall: Math.max(0, maxBet - hero.bet), maxBet };
}

/** Pot including this street's bets. */
export const totalPot = (t: TableState) => t.pot + t.seats.reduce((a, s) => a + s.bet, 0);
