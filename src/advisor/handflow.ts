/*
 * Hand bookkeeping for the Live panel's manual entry: blinds and antes, whose turn it is, when a betting
 * round closes, which board cards are needed, side pots and payouts. Amounts are chips; `state()` gives
 * the advisor a TableState in big blinds.
 */
import type { ActionEvent, ActionKind, Street, TableState } from './state';

export interface SeatSetup { seat: number; name: string; stack: number }
export interface Setup { seats: SeatSetup[]; hero: number; sb: number; bb: number; ante: number; payouts: number[] }

interface Live { seat: number; name: string; stack: number; bet: number; total: number; folded: boolean; allIn: boolean }

const STREETS: Street[] = ['preflop', 'flop', 'turn', 'river'];

export class HandFlow {
  readonly seats: Live[];
  street: Street = 'preflop';
  board: number[] = [];
  heroCards: number[] = [];
  /** Chips collected from finished streets (antes included). */
  pot = 0;
  readonly actions: ActionEvent[] = [];
  toAct: number | null = null;
  /** Seats that acted since the last bet or raise on this street. */
  private acted = new Set<number>();
  private lastRaise: number;
  /** Set when the hand is over (one player left, or showdown reached). */
  over = false;

  constructor(readonly setup: Setup, readonly button: number, readonly handId: string) {
    this.seats = setup.seats.filter((s) => s.stack > 0).sort((a, b) => a.seat - b.seat)
      .map((s) => ({ seat: s.seat, name: s.name, stack: s.stack, bet: 0, total: 0, folded: false, allIn: false }));
    if (this.seats.length < 2) throw new Error('Need at least two players with chips');
    this.lastRaise = setup.bb;
    // antes (dead money), then blinds
    if (setup.ante > 0) for (const s of this.seats) { const a = Math.min(setup.ante, s.stack); s.stack -= a; s.total += a; this.pot += a; if (!s.stack) s.allIn = true; }
    const [sb, bb] = this.blindSeats();
    this.post(sb, setup.sb);
    this.post(bb, setup.bb);
    this.toAct = this.nextFrom(bb);
    if (this.roundClosed()) this.closeRound();
  }

  /** Seats clockwise starting after `seat` (wrapping). */
  private order(after: number): Live[] {
    const i = this.seats.findIndex((s) => s.seat > after);
    return i < 0 ? this.seats.slice() : [...this.seats.slice(i), ...this.seats.slice(0, i)];
  }
  private blindSeats(): [number, number] {
    if (this.seats.length === 2) {
      // heads-up: the button posts the small blind
      const btn = this.seats.find((s) => s.seat === this.button) ?? this.order(this.button).at(-1)!;
      return [btn.seat, this.seats.find((s) => s !== btn)!.seat];
    }
    const o = this.order(this.button);
    return [o[0].seat, o[1].seat];
  }
  private post(seat: number, amt: number) {
    const s = this.get(seat), a = Math.min(amt, s.stack);
    s.stack -= a; s.bet += a; s.total += a;
    if (!s.stack) s.allIn = true;
    this.actions.push({ seat, street: 'preflop', kind: 'post', to: s.bet / this.setup.bb });
  }
  get(seat: number) { return this.seats.find((s) => s.seat === seat)!; }
  private canAct = (s: Live) => !s.folded && !s.allIn;
  private nextFrom(seat: number): number | null {
    for (const s of this.order(seat)) if (this.canAct(s)) return s.seat;
    return null;
  }
  get maxBet() { return Math.max(...this.seats.filter((s) => !s.folded).map((s) => s.bet)); }
  get inHand() { return this.seats.filter((s) => !s.folded); }

  /** What the player to act may do (chips). */
  legal() {
    const s = this.get(this.toAct!), toCall = Math.max(0, this.maxBet - s.bet);
    const deepestOther = Math.max(...this.inHand.filter((o) => o !== s).map((o) => o.stack + o.bet));
    const maxTo = Math.min(s.stack + s.bet, deepestOther);
    const minTo = Math.min(maxTo, this.maxBet + Math.max(this.lastRaise, this.setup.bb));
    return { toCall: Math.min(toCall, s.stack), canCheck: toCall === 0, minTo, maxTo, stack: s.stack, bet: s.bet };
  }

  /**
   * Records the action of the player to act. `to` (chips) is the street total after a bet or raise;
   * a raise to the full stack (or beyond what anyone can call) is an all-in.
   */
  act(kind: 'fold' | 'check' | 'call' | 'raise' | 'allin', to = 0) {
    if (this.over || this.toAct === null) throw new Error('No one to act');
    const s = this.get(this.toAct), L = this.legal(), bbU = this.setup.bb;
    let k: ActionKind = kind;
    if (kind === 'check' && !L.canCheck) throw new Error('Cannot check facing a bet');
    if (kind === 'call' && L.canCheck) k = 'check';
    if (kind === 'fold') s.folded = true;
    else if (kind === 'call' && !L.canCheck) this.put(s, Math.min(this.maxBet, s.bet + s.stack));
    else if (kind === 'raise' || kind === 'allin') {
      const target = kind === 'allin' ? L.maxTo : Math.min(Math.max(to, L.minTo), L.maxTo);
      if (target <= this.maxBet) { this.put(s, Math.min(this.maxBet, s.bet + s.stack)); k = 'call'; }
      else {
        const before = this.maxBet;
        this.put(s, target);
        if (target - before >= this.lastRaise) this.lastRaise = target - before;
        this.acted.clear();
        k = s.allIn ? 'allin' : before === 0 ? 'bet' : 'raise';
      }
    }
    this.actions.push({ seat: s.seat, street: this.street, kind: k, to: s.bet / bbU });
    this.acted.add(s.seat);
    if (this.inHand.length === 1) { this.finishBets(); this.over = true; this.toAct = null; return; }
    if (this.roundClosed()) this.closeRound();
    else this.toAct = this.nextFrom(s.seat);
  }
  private put(s: Live, to: number) {
    const add = Math.min(to - s.bet, s.stack);
    s.stack -= add; s.bet += add; s.total += add;
    if (s.stack <= 1e-9) { s.stack = 0; s.allIn = true; }
  }
  private roundClosed(): boolean {
    const m = this.maxBet;
    const pending = this.inHand.filter((s) => !s.allIn && (s.bet < m || !this.acted.has(s.seat)));
    // big blind keeps the option preflop when everyone just called
    return pending.length === 0 || (this.inHand.filter((s) => !s.allIn).length <= 1 && this.inHand.every((s) => s.allIn || s.bet >= m));
  }
  private finishBets() { for (const s of this.seats) { this.pot += s.bet; s.bet = 0; } }
  private closeRound() {
    this.finishBets();
    this.acted.clear();
    this.lastRaise = this.setup.bb;
    if (this.street === 'river') { this.over = true; this.toAct = null; return; }
    this.street = STREETS[STREETS.indexOf(this.street) + 1];
    this.toAct = null; // waits for the board
  }

  /** Board cards still to enter before action can continue (0 when none). */
  needsBoard(): number {
    if (this.over && this.inHand.length === 1) return 0;
    const want = { preflop: 0, flop: 3, turn: 4, river: 5 }[this.street];
    return Math.max(0, want - this.board.length);
  }

  setBoard(cards: number[]) {
    this.board = cards.slice(0, { preflop: 0, flop: 3, turn: 4, river: 5 }[this.street]);
    if (this.needsBoard() === 0 && !this.over) {
      const able = this.inHand.filter((s) => !s.allIn);
      if (able.length <= 1) { // everyone (but one) all-in: run the board out
        if (this.street === 'river') { this.over = true; this.toAct = null; } else { this.street = STREETS[STREETS.indexOf(this.street) + 1]; this.toAct = null; }
        return;
      }
      // postflop: first able player after the button (heads-up: the big blind)
      this.toAct = this.order(this.button).find((s) => this.canAct(s))!.seat;
    }
  }

  /** Main and side pots: amount and the seats (not folded) who can win each. */
  pots(): { amount: number; seats: number[] }[] {
    const contrib = this.seats.map((s) => ({ seat: s.seat, total: s.total, folded: s.folded }));
    const levels = [...new Set(contrib.filter((c) => !c.folded).map((c) => c.total))].sort((a, b) => a - b);
    const out: { amount: number; seats: number[] }[] = [];
    let prev = 0;
    for (const L of levels) {
      const amount = contrib.reduce((a, c) => a + Math.max(0, Math.min(c.total, L) - Math.min(c.total, prev)), 0);
      if (amount > 0) out.push({ amount, seats: contrib.filter((c) => !c.folded && c.total >= L).map((c) => c.seat) });
      prev = L;
    }
    // chips a folded player put in above every live level (can't happen with capped bets) join the top pot
    const rest = contrib.reduce((a, c) => a + Math.max(0, c.total - prev), 0);
    if (rest > 0 && out.length) out[out.length - 1].amount += rest;
    return out;
  }

  /**
   * Pays the pots. `rank` gives each showdown player's hand strength (higher wins); with one player
   * left no ranking is needed. Returns the chips each seat ends with and each seat's net.
   */
  settle(rank?: (seat: number) => number): { stacks: Map<number, number>; net: Map<number, number> } {
    if (!this.over) throw new Error('Hand not over');
    const won = new Map<number, number>();
    for (const p of this.pots()) {
      let ws = p.seats;
      if (ws.length > 1) {
        if (!rank) throw new Error('Showdown needs a winner');
        const best = Math.max(...ws.map(rank));
        ws = ws.filter((s) => rank(s) === best);
      }
      for (const s of ws) won.set(s, (won.get(s) ?? 0) + p.amount / ws.length);
    }
    const stacks = new Map<number, number>(), net = new Map<number, number>();
    for (const s of this.seats) {
      const w = won.get(s.seat) ?? 0;
      stacks.set(s.seat, s.stack + s.bet + w);
      net.set(s.seat, w - s.total);
    }
    return { stacks, net };
  }

  /** The advisor's view: amounts in big blinds. */
  state(): TableState {
    const bb = this.setup.bb;
    return {
      handId: this.handId, button: this.button, hero: this.setup.hero, heroCards: this.heroCards, board: this.board,
      pot: this.pot / bb, ante: this.setup.ante / bb, actions: this.actions.slice(), toAct: this.toAct, payouts: this.setup.payouts,
      seats: this.seats.map((s) => ({ seat: s.seat, name: s.name, stack: s.stack / bb, bet: s.bet / bb, inHand: !s.folded })),
    };
  }
}

/** Next button: the next seat clockwise that still has chips. */
export function nextButton(button: number, seatsWithChips: number[]): number {
  const sorted = [...seatsWithChips].sort((a, b) => a - b);
  return sorted.find((s) => s > button) ?? sorted[0];
}
