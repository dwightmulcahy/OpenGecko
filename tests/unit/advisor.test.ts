import { describe, expect, it } from 'vitest';
import { parseCards } from '../../src/engine/cards';
import { ConsentRegistry, LiveAdvisor, positions, pseudonym, type ActionEvent, type TableState } from '../../src/advisor';
import { updateStats, estimate, type PlayerStats } from '../../src/advisor/tracker';
import { preflopAdvice } from '../../src/advisor/preflop';

/** n-handed SNG table: seats 1..n, button on `button`, blinds 0.5/1 posted, hero at `hero`. */
function table(n: number, opts: Omit<Partial<TableState>, 'board'> & { stacks?: number[]; cards?: string; board?: string } = {}): TableState {
  const button = opts.button ?? n, hero = opts.hero ?? 1;
  const stacks = opts.stacks ?? Array(n).fill(20);
  const seats = stacks.map((st, i) => ({ seat: i + 1, name: `p${i + 1}`, stack: st, bet: 0, inHand: true }));
  const { stacks: _s, cards: _c, board: _b, ...rest } = opts;
  const t: TableState = { handId: 'h1', seats, button, hero, heroCards: parseCards(opts.cards ?? 'AsAh'), board: parseCards(opts.board ?? ''), pot: 0, ante: 0, actions: [], toAct: hero, payouts: [50, 30, 20], ...rest };
  if (!opts.board) {
    const pos = positions(t), sb = [...pos].find(([, p]) => p === 'SB')![0], bb = [...pos].find(([, p]) => p === 'BB')![0];
    for (const [seat, amt] of [[sb, 0.5], [bb, 1]] as const) { const s = t.seats.find((x) => x.seat === seat)!; s.bet = amt; s.stack -= amt; t.actions.push({ seat, street: 'preflop', kind: 'post', to: amt }); }
  }
  return t;
}
const act = (t: TableState, seat: number, kind: ActionEvent['kind'], to = 0) => {
  const s = t.seats.find((x) => x.seat === seat)!;
  t.actions.push({ seat, street: t.board.length ? (t.board.length === 3 ? 'flop' : t.board.length === 4 ? 'turn' : 'river') : 'preflop', kind, to });
  if (kind === 'fold') s.inHand = false;
  if (kind === 'call' || kind === 'bet' || kind === 'raise' || kind === 'allin') { const add = to - s.bet; s.stack -= add; s.bet = to; }
};
const none = () => undefined;

describe('advisor: table geometry', () => {
  it('names positions from the button (6-max and heads-up)', () => {
    const t = table(6, { button: 3 });
    expect([...positions(t)].sort((a, b) => a[0] - b[0]).map(([, p]) => p)).toEqual(['HJ', 'CO', 'BTN', 'SB', 'BB', 'UTG']);
    const nine = table(9, { button: 9 });
    expect([...positions(nine)].sort((a, b) => a[0] - b[0]).map(([, p]) => p)).toEqual(['SB', 'BB', 'UTG', 'UTG1', 'UTG2', 'LJ', 'HJ', 'CO', 'BTN']);
    const hu = table(2, { button: 1 });
    expect(positions(hu).get(1)).toBe('SB');
    expect(positions(hu).get(2)).toBe('BB');
  });
});

describe('advisor: preflop', () => {
  it('shoves aces and folds 72o first in with 10 bb at a 6-handed table', () => {
    const aa = table(6, { stacks: [10, 10, 10, 10, 10, 10], button: 6, hero: 3, cards: 'AsAh' });
    const a = preflopAdvice(aa, none);
    expect(a.source).toBe('pushfold');
    expect(a.best).toMatch(/^Shove/);
    const trash = table(6, { stacks: [10, 10, 10, 10, 10, 10], button: 6, hero: 3, cards: '7d2c' });
    expect(preflopAdvice(trash, none).best).toBe('Fold');
  });
  it('uses tracked calling frequencies: wide callers make a marginal shove worse', () => {
    const t = table(4, { stacks: [8, 8, 8, 8], button: 4, hero: 4, cards: 'Ks7d' });
    const tight = preflopAdvice(t, none).actions[0].ev!;
    const loose: PlayerStats = { hands: 60, vpip: { opp: 60, did: 40 }, pfr: { opp: 60, did: 10 }, threeBet: { opp: 0, did: 0 }, shove: { opp: 0, did: 0 }, callShove: { opp: 40, did: 30 }, cbet: { opp: 0, did: 0 }, foldToCbet: { opp: 0, did: 0 } };
    const r = preflopAdvice(t, () => loose);
    expect(r.exploit.length).toBeGreaterThan(0);
    expect(r.actions[0].ev!).toBeLessThan(tight);
  });
  it('calls a shove wider against a player who shoves a lot', () => {
    const mk = () => { const t = table(3, { stacks: [15, 15, 15], button: 1, hero: 3, cards: 'Ad8c' }); act(t, 1, 'allin', 15); return t; };
    const maniac: PlayerStats = { hands: 50, vpip: { opp: 50, did: 35 }, pfr: { opp: 50, did: 30 }, threeBet: { opp: 0, did: 0 }, shove: { opp: 50, did: 35 }, callShove: { opp: 0, did: 0 }, cbet: { opp: 0, did: 0 }, foldToCbet: { opp: 0, did: 0 } };
    const nit: PlayerStats = { ...maniac, shove: { opp: 50, did: 2 } };
    expect(preflopAdvice(mk(), (n) => (n === 'p1' ? maniac : undefined)).best).toMatch(/^Call/);
    expect(preflopAdvice(mk(), (n) => (n === 'p1' ? nit : undefined)).best).toBe('Fold');
  });
  it('falls back to the open-raise chart with deeper stacks', () => {
    const t = table(6, { stacks: Array(6).fill(60), button: 6, hero: 6, cards: 'AsKs' });
    const a = preflopAdvice(t, none);
    expect(a.source).toBe('chart');
    expect(a.best).toMatch(/Raise/);
  });
});

describe('advisor: tracking', () => {
  it('counts VPIP, PFR, shoves, calls of shoves, c-bets and folds to them for consenting players only', () => {
    const t = table(3, { stacks: [30, 30, 30], button: 1, hero: 1 });
    act(t, 1, 'raise', 2.5); act(t, 2, 'call', 2.5); act(t, 3, 'call', 2.5);
    t.board = parseCards('Ks9d5c');
    for (const s of t.seats) s.bet = 0;
    act(t, 2, 'check'); act(t, 3, 'check'); act(t, 1, 'bet', 3); act(t, 2, 'fold'); act(t, 3, 'call', 3);
    const all = new Map<string, PlayerStats>();
    updateStats(all, t, (n) => n !== 'p3');
    expect(all.has('p3')).toBe(false);
    const p1 = all.get('p1')!, p2 = all.get('p2')!;
    expect([p1.vpip.did, p1.pfr.did, p1.cbet.did, p1.cbet.opp]).toEqual([1, 1, 1, 1]);
    expect([p2.vpip.did, p2.pfr.did, p2.foldToCbet.did, p2.foldToCbet.opp]).toEqual([1, 0, 1, 1]);
    // estimates shrink toward the default with few hands
    expect(estimate(p1, 'cbet').value).toBeGreaterThan(0.6);
    expect(estimate(p1, 'cbet').value).toBeLessThan(0.7);
  });
});

describe('advisor: postflop and research log', () => {
  it('solves heads-up and 3-way rivers, refuses 4-way pots, and carries ranges across streets', () => {
    const consent = new ConsentRegistry([{ name: 'p2', consented: true, at: '' }]);
    const adv = new LiveAdvisor(consent, 'salt', undefined, { bets: '50', raises: '', raiseCap: 0, maxIter: 60, targetPct: 2, runouts: { turns: 3, rivers: 2 } });
    // heads-up: BTN (hero) opened, BB called; turn then river
    const t = table(3, { stacks: [40, 40, 40], button: 1, hero: 1, cards: 'KhKd' });
    act(t, 1, 'raise', 2.5); act(t, 2, 'fold'); act(t, 3, 'call', 2.5);
    t.pot = 5.5; for (const s of t.seats) s.bet = 0;
    t.board = parseCards('Ks9d5c3h');
    act(t, 3, 'check');
    t.toAct = 1;
    const turn = adv.advise(t);
    expect(turn.source).toBe('solver');
    expect(turn.actions.map((a) => a.label)).toContain('Check');
    act(t, 1, 'check');
    t.board = parseCards('Ks9d5c3h2s'); act(t, 3, 'bet', 2.75); t.toAct = 1;
    const river = adv.advise(t);
    expect(river.source).toBe('solver');
    expect(river.notes.join(' ')).toMatch(/carried over from the turn/);
    expect(river.best).not.toBe('Fold'); // top set facing a half-pot bet
    // research log: pseudonyms only
    const csv = adv.log.decisionsCsv();
    expect(csv).not.toMatch(/\bp3\b/);
    expect(csv).toContain(pseudonym('p3', 'salt'));
    expect(pseudonym('p3', 'salt')).not.toBe(pseudonym('p3', 'other'));
    // 3-way river: BTN opened, SB and BB called, checked to the hero
    const three = table(3, { stacks: [30, 30, 30], button: 1, hero: 1, cards: 'AhAd', handId: 'h3' });
    act(three, 1, 'raise', 2.5); act(three, 2, 'call', 2.5); act(three, 3, 'call', 2.5);
    three.pot = 7.5; for (const s of three.seats) s.bet = 0;
    three.board = parseCards('As9d5c3h2s'); act(three, 2, 'check'); act(three, 3, 'check'); three.toAct = 1;
    const r3 = adv.advise(three);
    expect(r3.source).toBe('solver');
    expect(r3.notes.join(' ')).toMatch(/3-way river solve.*ICM/);
    // 4-way pot: no solve
    const four = table(4, { stacks: [40, 40, 40, 40], button: 4, hero: 4, cards: 'AhKh', board: 'Ks9d5c' });
    four.pot = 8; four.toAct = 4;
    expect(adv.advise(four).source).toBe('none');
  }, 60_000);
});
