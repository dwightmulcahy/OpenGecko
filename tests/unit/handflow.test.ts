import { describe, expect, it } from 'vitest';
import { HandFlow, nextButton, type Setup } from '../../src/advisor/handflow';
import { parseCards } from '../../src/engine/cards';

const setup = (stacks: number[], o: Partial<Setup> = {}): Setup => ({
  seats: stacks.map((stack, i) => ({ seat: i + 1, name: `p${i + 1}`, stack })), hero: 1, sb: 50, bb: 100, ante: 0, payouts: [50, 30, 20], ...o,
});

describe('HandFlow', () => {
  it('posts blinds and antes, starts preflop after the big blind, gives the BB its option', () => {
    const h = new HandFlow(setup([1500, 1500, 1500, 1500], { ante: 10 }), 4, 'a');
    // button 4 → SB 1, BB 2, UTG 3
    expect(h.get(1).bet).toBe(50); expect(h.get(2).bet).toBe(100); expect(h.pot).toBe(40);
    expect(h.toAct).toBe(3);
    h.act('call'); h.act('call'); h.act('call'); // UTG, BTN, SB complete
    expect(h.toAct).toBe(2); // BB option
    h.act('check');
    expect(h.street).toBe('flop'); expect(h.needsBoard()).toBe(3); expect(h.pot).toBe(440);
    h.setBoard(parseCards('Ks9d5c'));
    expect(h.toAct).toBe(1); // first after the button
  });
  it('heads-up: button posts the small blind and acts first preflop, last postflop', () => {
    const h = new HandFlow(setup([1000, 1000]), 1, 'b');
    expect(h.get(1).bet).toBe(50); expect(h.toAct).toBe(1);
    h.act('raise', 250); h.act('call');
    h.setBoard(parseCards('Ks9d5c'));
    expect(h.toAct).toBe(2);
  });
  it('enforces min-raises, caps at what others can call, and recognises all-ins', () => {
    const h = new HandFlow(setup([3000, 3000, 800]), 3, 'c'); // SB 1, BB 2, BTN 3 first
    expect(h.toAct).toBe(3);
    expect(h.legal().minTo).toBe(200);
    h.act('raise', 150); // below the minimum → raised to 200
    expect(h.get(3).bet).toBe(200);
    h.act('raise', 600); // SB raises to 600
    expect(h.legal().minTo).toBe(1000); // BB: 600 + 400
    h.act('fold');
    h.act('allin'); // BTN all-in for 800
    expect(h.actions.at(-1)!.kind).toBe('allin');
    h.act('call'); // SB calls 800
    expect(h.street).toBe('flop');
    // no one left with chips to act against: run the board out
    h.setBoard(parseCards('Ks9d5c')); expect(h.toAct).toBe(null); expect(h.street).toBe('turn');
    h.setBoard(parseCards('Ks9d5c3h')); h.setBoard(parseCards('Ks9d5c3h2s'));
    expect(h.over).toBe(true);
    const r = h.settle((s) => (s === 3 ? 2 : 1)); // BTN wins
    expect(r.stacks.get(3)).toBe(800 * 2 + 100);
    expect(r.net.get(2)).toBe(-100);
  });
  it('splits main and side pots', () => {
    // seat 1 short (300), seats 2 and 3 deep; all-in preflop and called; 2 and 3 bet on later
    const h = new HandFlow(setup([300, 2000, 2000]), 3, 'd'); // SB 1, BB 2, BTN 3
    h.act('call'); // BTN calls 100
    h.act('allin'); // SB all-in 300
    h.act('call'); h.act('call'); // BB, BTN call 300
    h.setBoard(parseCards('Ks9d5c'));
    expect(h.toAct).toBe(2);
    h.act('raise', 500); h.act('call'); // side pot 1000
    h.setBoard(parseCards('Ks9d5c3h')); h.act('check'); h.act('check');
    h.setBoard(parseCards('Ks9d5c3h2s')); h.act('check'); h.act('check');
    expect(h.over).toBe(true);
    expect(h.pots()).toEqual([{ amount: 900, seats: [1, 2, 3] }, { amount: 1000, seats: [2, 3] }]);
    const r = h.settle((s) => ({ 1: 3, 2: 2, 3: 1 })[s]!); // short stack best, seat 2 second
    expect(r.stacks.get(1)).toBe(900); expect(r.stacks.get(2)).toBe(1200 + 1000); expect(r.stacks.get(3)).toBe(1200);
  });
  it('ends when everyone folds, and gives the advisor a bb-denominated state', () => {
    const h = new HandFlow(setup([1500, 1500, 1500]), 3, 'e');
    h.act('raise', 250); h.act('fold');
    const st = h.state();
    expect(st.seats.find((s) => s.seat === 3)!.bet).toBe(2.5);
    expect(st.toAct).toBe(2);
    h.act('fold');
    expect(h.over).toBe(true);
    expect(h.settle().stacks.get(3)).toBe(1650);
    expect(nextButton(3, [1, 2, 3])).toBe(1);
    expect(nextButton(1, [1, 3])).toBe(3);
  });
});
