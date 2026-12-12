/**
 * Three-player river solver (issue #4). Vector-form discounted CFR over one street.
 *
 * - Players are indexed in action order (0 acts first). Equal stacks, so there are no side pots.
 * - A fold removes a player; the hand ends when one player is left, or goes to showdown when every
 *   live player who is not all-in has acted since the last bet and matched it.
 * - Terminal values come from a sweep over the hands sorted by strength (issue #52): for each
 *   hero hand, the opponents' reach over card-disjoint pairs is assembled from running per-card
 *   sums (inclusion–exclusion), so card removal between all three hands stays exact without
 *   enumerating hand triples. Cost per terminal is O(n log n)-ish instead of O(n³).
 * - Three-player games aren't two-player zero-sum: CFR gives an approximate equilibrium. We report
 *   each player's best-response gain against the others' average strategies ("exploitability").
 */
import { COMBO_C1, COMBO_C2, NUM_COMBOS } from './cards';
import { evaluate } from './evaluator';
import { icm as icmEquity } from './icm';
import type { Range } from './range';
import type { Action, BetSize } from './solver';

export interface MultiwayConfig {
  /** Five river cards. */
  board: number[];
  /** Ranges in action order. */
  ranges: [Range, Range, Range];
  /** Pot before the river; each player contributed a third. */
  startingPot: number;
  /** Stack behind for all three (used when `stacks` is absent). */
  effectiveStack: number;
  /**
   * Flop trees (issue #52): deal only this many turn cards, and this many river cards after each,
   * chosen at random with `seed` (default: every card; a flop tree without sampling is far too big).
   */
  runouts?: { turns: number; rivers: number; seed?: number };
  /**
   * Tournament payoffs (issue #61): every stack at the table (bb behind), the payouts, and which table
   * seats are the three players in action order. Values become ICM equity changes in chip-equivalents.
   * The three players' stacks behind come from here. River spots only.
   */
  icm?: { stacks: number[]; payouts: number[]; players: [number, number, number] };
  /** Each player's stack behind, in action order (issue #51); overrides `effectiveStack`. */
  stacks?: [number, number, number];
  /** Per player, in action order. */
  sizes: [{ bet: BetSize[]; raise: BetSize[] }, { bet: BetSize[]; raise: BetSize[] }, { bet: BetSize[]; raise: BetSize[] }];
  raiseCap: number;
}

const enum K { Action, Terminal, Chance }
/** `card`: id of the cards dealt on this node's path (index into `deals`; 0 = none yet). */
interface ActionNode {
  t: K.Action; player: number; actions: Action[]; children: Node[]; card: number;
  regrets: Float32Array | null; cumStrat: Float32Array | null;
  pot: number; invested: [number, number, number]; live: number;
}
/** `layers`: main and side pots (amount, eligible players); built once per terminal. */
interface TerminalNode { t: K.Terminal; live: number; invested: [number, number, number]; pot: number; card: number; layers?: Pot[] }
/** Deals the turn or river (issue #52): one child per card dealt (all unseen cards, or a sample); `f` weights each child. */
interface ChanceNode { t: K.Chance; cards: number[]; children: Node[]; live: number; invested: [number, number, number]; pot: number; card: number; f: number }
type Node = ActionNode | TerminalNode | ChanceNode;

export interface MultiwayProgress { iteration: number; exploitability: [number, number, number]; exploitabilityPct: number; ms: number }

/** A pot and the bitmask of live players who can win it. */
export interface Pot { amount: number; mask: number }
/**
 * Main and side pots from each player's total investment (issue #51): one layer per distinct
 * investment level of a live player; each layer is won by the best hand among live players who
 * reached it. Folded players' chips go into the layers they reached.
 */
export function sidePots(live: number, invested: readonly number[]): Pot[] {
  const levels = [...new Set([0, 1, 2].filter((q) => live & (1 << q)).map((q) => Math.round(invested[q] * 1e6) / 1e6))].sort((a, b) => a - b);
  const pots: Pot[] = [];
  let prev = 0;
  for (const L of levels) {
    let amount = 0, mask = 0;
    for (let q = 0; q < 3; q++) {
      amount += Math.max(0, Math.min(invested[q], L) - Math.min(invested[q], prev));
      if (live & (1 << q) && invested[q] >= L - 1e-6) mask |= 1 << q;
    }
    if (amount > 1e-12) pots.push({ amount, mask });
    prev = L;
  }
  // chips above the top live level (cannot happen with capped bets) go to the top pot
  const rest = invested.reduce((t, x) => t + Math.max(0, x - prev), 0);
  if (rest > 1e-9 && pots.length) pots[pots.length - 1].amount += rest;
  return pots;
}

/** Each player's stack behind at the start (issue #51). */
export const stacksOf = (cfg: Pick<MultiwayConfig, 'effectiveStack' | 'stacks'>): [number, number, number] =>
  (cfg.stacks ? [...cfg.stacks] : [cfg.effectiveStack, cfg.effectiveStack, cfg.effectiveStack]) as [number, number, number];

const popcount = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1);

/** Running sums over a set of one opponent's hands: total reach, per card, per combo. */
interface CSet { S: number; P: Float64Array; d: Float64Array; items: number[] }
const newSet = (): CSet => ({ S: 0, P: new Float64Array(52), d: new Float64Array(NUM_COMBOS), items: [] });
function clearSet(st: CSet) { for (const k of st.items) { st.P[COMBO_C1[k]] = 0; st.P[COMBO_C2[k]] = 0; st.d[k] = 0; } st.items.length = 0; st.S = 0; }
function addSet(st: CSet, combo: number, r: number, _i: number) { st.S += r; st.P[COMBO_C1[combo]] += r; st.P[COMBO_C2[combo]] += r; st.d[combo] += r; st.items.push(combo); }
/** Pair (X, Y): Q = Σ_card P_X·P_Y (pairs sharing a card; same combo twice), D = Σ_combo d_X·d_Y. Adding to Y uses X's current sums. */
function pairAdd(pr: { Q: number; D: number }, X: CSet, combo: number, r: number) { pr.Q += r * (X.P[COMBO_C1[combo]] + X.P[COMBO_C2[combo]]); pr.D += r * X.d[combo]; }
/** Adding to X uses Y's current sums (same update, other side). */
const pairAddX = pairAdd;

export class MultiwaySolver {
  readonly cfg: MultiwayConfig;
  readonly root: Node;
  readonly hands: Int32Array[] = [];
  readonly w0: Float32Array[] = [];
  /** Per deal id (river boards only): hand strengths and hands sorted by strength, per player. */
  private readonly ranked = new Map<number, { strength: Int32Array[]; ord: Int32Array[] }>();
  /** byCard[q][c]: q's hand indexes holding card c. */
  private readonly byCard: number[][][] = [];
  /** touch[p][q][h]: q's hands sharing a card with p's hand h (q ≠ p). */
  private readonly touch: Int32Array[][][] = [];
  private readonly sets = Array.from({ length: 6 }, () => newSet());
  private readonly pairs = Array.from({ length: 5 }, () => ({ Q: 0, D: 0 }));
  private readonly c = new Float64Array(NUM_COMBOS);
  private readonly winBuf = Array.from({ length: 4 }, () => new Float64Array(NUM_COMBOS));
  private readonly acc = new Float64Array(NUM_COMBOS);
  private tripleCount = 0;
  private iteration = 0;
  actionNodeCount = 0;
  private allocated = false;

  constructor(cfg: MultiwayConfig) {
    if (cfg.board.length < 3 || cfg.board.length > 5) throw new Error('The 3-way solver handles flop, turn and river spots (3–5 board cards)');
    if (new Set(cfg.board).size !== cfg.board.length) throw new Error('Duplicate board cards');
    if (!(cfg.startingPot > 0) || !(cfg.effectiveStack >= 0)) throw new Error('Bad pot or stack');
    if (cfg.stacks && (cfg.stacks.length !== 3 || cfg.stacks.some((x) => !(x > 0)))) throw new Error('Each stack must be positive');
    if (cfg.icm) {
      const { stacks, payouts, players } = cfg.icm;
      if (cfg.board.length !== 5) throw new Error('ICM 3-way spots are river only');
      if (new Set(players).size !== 3 || players.some((i) => !(stacks[i] > 0)) || stacks.some((x) => !(x >= 0)) || !payouts.length) throw new Error('Bad ICM context');
      // the three players' stacks behind come from the table
      cfg = { ...cfg, stacks: players.map((i) => stacks[i]) as [number, number, number] };
    }
    this.cfg = cfg;
    for (let p = 0; p < 3; p++) {
      const ks: number[] = [];
      for (let k = 0; k < NUM_COMBOS; k++) if (cfg.ranges[p][k] > 0 && !cfg.board.includes(COMBO_C1[k]) && !cfg.board.includes(COMBO_C2[k])) ks.push(k);
      if (!ks.length) throw new Error(`Player ${p + 1} range is empty (after board removal)`);
      this.hands.push(Int32Array.from(ks));
      this.w0.push(Float32Array.from(ks.map((k) => cfg.ranges[p][k])));
    }
    const byCard = this.hands.map((hs) => {
      const lists: number[][] = Array.from({ length: 52 }, () => []);
      hs.forEach((k, i) => { lists[COMBO_C1[k]].push(i); lists[COMBO_C2[k]].push(i); });
      return lists;
    });
    this.byCard.push(...byCard);
    for (let q = 0; q < 3; q++) {
      this.touch.push([0, 1, 2].map((o) => (o === q ? [] : Array.from(this.hands[q], (k) => {
        const a = byCard[o][COMBO_C1[k]], b = byCard[o][COMBO_C2[k]];
        return Int32Array.from(new Set([...a, ...b]));
      }))));
    }
    // compatible (card-disjoint) triples, counted with unit weights
    const ones = this.hands.map((hs) => new Float32Array(hs.length).fill(1)), cnt = new Float32Array(this.hands[0].length);
    this.terminalValues({ t: K.Terminal, live: 1, invested: [0, 0, 0], pot: 1, card: 0 }, 0, ones, cnt);
    this.tripleCount = Math.round(cnt.reduce((a, b) => a + b, 0));
    if (!this.tripleCount) throw new Error('No card-compatible hand combinations');
    const third = cfg.startingPot / 3;
    if (cfg.icm) this.initIcm(third);
    this.root = this.build(0, [0, 0, 0], [third, third, third], 0b111, 0b111, 0, stacksOf(cfg), 0);
  }

  // ---------------------------------------------------------------- ICM (issue #61)
  /**
   * Under ICM a player's payoff depends on who wins each pot, even after folding, and the strength sweep
   * can't tell which opponent wins when the hero loses. ICM spots (river only) therefore keep the
   * card-compatible hand triples with each triple's ranking class (signs of s0−s1, s0−s2, s1−s2),
   * and value terminals per triple from a 27 × 3 payoff table per terminal.
   */
  private tri: [Int32Array, Int32Array, Int32Array] | null = null;
  private triCls: Uint8Array | null = null;
  private icmBase: number[] = [];
  private icmScale = 1;
  private icmBefore: number[] = [];
  private readonly icmTables = new WeakMap<TerminalNode, Float64Array>();

  private initIcm(third: number) {
    const { stacks, payouts, players } = this.cfg.icm!;
    // chips each of the three had before putting in the starting pot
    this.icmBase = stacks.slice();
    for (const i of players) this.icmBase[i] += third;
    this.icmScale = this.icmBase.reduce((a, b) => a + b, 0) / payouts.reduce((a, b) => a + b, 0);
    this.icmBefore = icmEquity(this.icmBase, payouts);
    const H = this.hands, st = this.rankedAt(0).strength, t: number[][] = [[], [], []], cls: number[] = [];
    const sg = (x: number) => (x < 0 ? 0 : x === 0 ? 1 : 2);
    for (let a = 0; a < H[0].length; a++) {
      const ka = H[0][a], a1 = COMBO_C1[ka], a2 = COMBO_C2[ka];
      for (let b = 0; b < H[1].length; b++) {
        const kb = H[1][b], b1 = COMBO_C1[kb], b2 = COMBO_C2[kb];
        if (b1 === a1 || b1 === a2 || b2 === a1 || b2 === a2) continue;
        for (let c = 0; c < H[2].length; c++) {
          const kc = H[2][c], c1 = COMBO_C1[kc], c2 = COMBO_C2[kc];
          if (c1 === a1 || c1 === a2 || c2 === a1 || c2 === a2 || c1 === b1 || c1 === b2 || c2 === b1 || c2 === b2) continue;
          t[0].push(a); t[1].push(b); t[2].push(c);
          cls.push(sg(st[0][a] - st[1][b]) * 9 + sg(st[0][a] - st[2][c]) * 3 + sg(st[1][b] - st[2][c]));
        }
      }
    }
    this.tri = t.map((x) => Int32Array.from(x)) as [Int32Array, Int32Array, Int32Array];
    this.triCls = Uint8Array.from(cls);
  }

  /** ICM equity change (chip-equivalents) of each player for every ranking class at a terminal. */
  private icmTable(node: TerminalNode): Float64Array {
    let tab = this.icmTables.get(node);
    if (tab) return tab;
    tab = new Float64Array(27 * 3);
    const { payouts, players } = this.cfg.icm!;
    const pots = node.layers ?? sidePots(node.live, node.invested);
    for (let c = 0; c < 27; c++) {
      const s01 = Math.floor(c / 9) - 1, s02 = (Math.floor(c / 3) % 3) - 1, s12 = (c % 3) - 1;
      // beats(a, b) > 0 when a's hand is stronger
      const cmp = (a: number, b: number) => (a === b ? 0 : a < b ? [[0, s01, s02], [0, 0, s12]][a][b] : -[[0, s01, s02], [0, 0, s12]][b][a]);
      const st = this.icmBase.slice();
      for (let q = 0; q < 3; q++) st[players[q]] -= node.invested[q];
      for (const pt of pots) {
        const elig = [0, 1, 2].filter((q) => pt.mask & (1 << q));
        const ws = elig.filter((q) => elig.every((o) => cmp(q, o) >= 0));
        for (const q of ws.length ? ws : elig) st[players[q]] += pt.amount / (ws.length || elig.length);
      }
      const eq = icmEquity(st, payouts);
      for (let q = 0; q < 3; q++) tab[c * 3 + q] = (eq[players[q]] - this.icmBefore[players[q]]) * this.icmScale;
    }
    this.icmTables.set(node, tab);
    return tab;
  }

  /** ICM equity change of each player at a terminal given the three hand strengths (tests and UI). */
  icmOutcome(live: number, invested: [number, number, number], strength: [number, number, number]): number[] {
    const sg = (x: number) => (x < 0 ? 0 : x === 0 ? 1 : 2);
    const c = sg(strength[0] - strength[1]) * 9 + sg(strength[0] - strength[2]) * 3 + sg(strength[1] - strength[2]);
    const node: TerminalNode = { t: K.Terminal, live, invested, pot: invested[0] + invested[1] + invested[2], card: 0, layers: sidePots(live, invested) };
    const tab = this.icmTable(node);
    return [tab[c * 3], tab[c * 3 + 1], tab[c * 3 + 2]];
  }

  private icmTerminal(node: TerminalNode, p: number, reach: Float32Array[], out: Float32Array) {
    const tri = this.tri!, cls = this.triCls!, tab = this.icmTable(node), acc = this.acc;
    const o1 = (p + 1) % 3, o2 = (p + 2) % 3, tp = tri[p], t1 = tri[o1], t2 = tri[o2], ra = reach[o1], rb = reach[o2];
    acc.fill(0, 0, this.hands[p].length);
    for (let i = 0; i < tp.length; i++) {
      const w = ra[t1[i]] * rb[t2[i]];
      if (w > 0) acc[tp[i]] += w * tab[cls[i] * 3 + p];
    }
    for (let h = 0; h < this.hands[p].length; h++) out[h] += acc[h];
  }

  /** Cards dealt after the configured board, per deal id (0 = none). */
  private readonly deals: number[][] = [[]];
  private readonly dealIds = new Map<string, number>([['', 0]]);
  private dealId(cards: number[]) {
    const key = cards.join(',');
    let id = this.dealIds.get(key);
    if (id === undefined) { id = this.deals.length; this.deals.push(cards); this.dealIds.set(key, id); }
    return id;
  }

  /** Strengths and strength order on a river board (deal id). */
  private rankedAt(deal: number) {
    let r = this.ranked.get(deal);
    if (r) return r;
    const board = this.boardAt(deal);
    if (board.length !== 5) throw new Error('Showdown before the river');
    const strength = this.hands.map((hs) => Int32Array.from(hs, (k) => (!board.includes(COMBO_C1[k]) && !board.includes(COMBO_C2[k]) ? evaluate([COMBO_C1[k], COMBO_C2[k], ...board]) : -1)));
    const ord = strength.map((st) => Int32Array.from([...st.keys()].sort((x, y) => st[x] - st[y])));
    r = { strength, ord };
    this.ranked.set(deal, r);
    return r;
  }

  /** Board at a node (its deal id). */
  boardAt(deal: number) { return [...this.cfg.board, ...this.deals[deal]]; }

  /**
   * Cards a chance node deals after `deal`: every unseen card, or a fixed sample when `runouts` is set
   * (same sample wherever the same cards were dealt before), with the weight per child: with N unseen
   * cards and K dealt, f = N / (K·(N − 6)), so a hand triple (which blocks 6 of the N) gets total weight 1
   * in expectation (exactly 1 when every card is dealt).
   */
  private sampleFor(deal: number): { cards: number[]; f: number } {
    const board = this.boardAt(deal), unseen: number[] = [];
    for (let c = 0; c < 52; c++) if (!board.includes(c)) unseen.push(c);
    const ro = this.cfg.runouts, want = ro ? (board.length === 3 ? ro.turns : ro.rivers) : unseen.length;
    let cards = unseen;
    if (want < unseen.length) {
      let x = ((ro?.seed ?? 1) * 2654435761 + deal * 40503 + 12345) >>> 0;
      const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
      const pool = unseen.slice();
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      cards = pool.slice(0, Math.max(1, want)).sort((a, b) => a - b);
    }
    return { cards, f: unseen.length / (cards.length * (unseen.length - 6)) };
  }

  /** Next street once betting closes: deal a card (chance node) or, on the river, the terminal. */
  private street(deal: number, live: number, invested: [number, number, number], left: [number, number, number]): Node {
    const pot = invested[0] + invested[1] + invested[2];
    if (popcount(live) === 1 || this.boardAt(deal).length === 5) return { t: K.Terminal, live, invested, pot, card: deal, layers: sidePots(live, invested) };
    let canAct = 0;
    for (let q = 0; q < 3; q++) if (live & (1 << q) && left[q] > 1e-9) canAct |= 1 << q;
    const { cards, f } = this.sampleFor(deal), children: Node[] = [];
    for (const c of cards) {
      const nd = this.dealId([...this.deals[deal], c]);
      const first = [0, 1, 2].find((q) => canAct & (1 << q)) ?? 0;
      // players who are all-in can't act; with fewer than two able to act, run out the board
      children.push(popcount(canAct) >= 2 ? this.build(first, [0, 0, 0], invested, live, canAct, 0, left, nd) : this.street(nd, live, invested, left));
    }
    return { t: K.Chance, cards, children, live, invested, pot, card: deal, f };
  }

  /** Reach with every hand holding `card` removed. */
  private dealt(reach: Float32Array[], card: number): Float32Array[] {
    return reach.map((r, q) => { const o = Float32Array.from(r); for (const i of this.byCard[q][card]) o[i] = 0; return o; });
  }

  /** Number of card-compatible hand triples (for display; the solver no longer enumerates them). */
  get triples() { return this.tripleCount; }

  // ------------------------------------------------------------------ tree
  /** `stk`: each player's stack behind at the start of this street; `to`: chips put in on this street. */
  private build(player: number, to: [number, number, number], start: [number, number, number], live: number, pending: number, raises: number, stk: [number, number, number], card: number): Node {
    const invested: [number, number, number] = [start[0] + to[0], start[1] + to[1], start[2] + to[2]];
    const pot = invested[0] + invested[1] + invested[2];
    if (popcount(live) === 1 || pending === 0) return this.street(card, live, invested, [stk[0] - to[0], stk[1] - to[1], stk[2] - to[2]]);
    const liveQs = [0, 1, 2].filter((q) => live & (1 << q));
    const maxTo = Math.max(...liveQs.map((q) => to[q]));
    const facing = maxTo - to[player];
    const allIn = (q: number, t = to) => t[q] >= stk[q] - 1e-9;
    const stack = stk[player];
    // never put in more than the deepest opponent still in can match
    const cover = Math.min(stack, Math.max(...liveQs.filter((q) => q !== player).map((q) => stk[q])));
    const nextOf = (pend: number, lv: number, from: number) => {
      for (let d = 1; d <= 3; d++) { const q = (from + d) % 3; if (pend & lv & (1 << q)) return q; }
      return -1;
    };
    const go = (nt: [number, number, number], lv: number, pend: number, r: number) => {
      const nx = nextOf(pend, lv, player);
      return nx < 0 ? this.build(0, nt, start, lv, 0, r, stk, card) : this.build(nx, nt, start, lv, pend, r, stk, card);
    };
    // after a bet or raise, everyone else still in and not all-in acts again
    const others = (lv: number, me: number, nt: [number, number, number]) => {
      let m = 0;
      for (let q = 0; q < 3; q++) if (q !== me && lv & (1 << q) && !allIn(q, nt)) m |= 1 << q;
      return m;
    };
    const fmt = (x: number) => (Math.round(x * 100) / 100).toString();
    const sizes = this.cfg.sizes[player];
    const actions: Action[] = [], children: Node[] = [];
    const add = (a: Action, c: Node) => { actions.push(a); children.push(c); };
    const targets = (list: BetSize[], isRaise: boolean) => {
      const res = new Set<number>();
      for (const s of list) {
        let t: number;
        if (s.kind === 'allin') t = cover;
        else if (!isRaise) t = s.v * pot;
        else if (s.kind === 'mult') t = s.v * maxTo;
        else t = maxTo + s.v * (pot + facing);
        t = Math.round(t * 100) / 100;
        if (t >= cover * 0.995) t = cover;
        if (t <= maxTo || (isRaise && t < maxTo + facing && t < cover)) continue;
        res.add(t);
      }
      return [...res].sort((x, y) => x - y);
    };
    const me = 1 << player;
    if (facing <= 1e-9) {
      add({ kind: 'check', amount: 0, label: 'Check' }, go(to, live, pending & ~me, raises));
      if (!allIn(player) && others(live, player, to)) for (const amt of targets(sizes.bet, false)) {
        const nt: [number, number, number] = [...to] as [number, number, number]; nt[player] = amt;
        add({ kind: amt >= stack - 1e-9 ? 'allin' : 'bet', amount: amt, label: amt >= stack - 1e-9 ? `All-in ${fmt(amt)}` : `Bet ${fmt(amt)}` }, go(nt, live, others(live, player, nt), 0));
      }
    } else {
      add({ kind: 'fold', amount: 0, label: 'Fold' }, go(to, live & ~me, pending & ~me, raises));
      const ct: [number, number, number] = [...to] as [number, number, number]; ct[player] = Math.min(maxTo, stack);
      add({ kind: 'call', amount: ct[player], label: maxTo > stack + 1e-9 ? `Call all-in ${fmt(stack)}` : 'Call' }, go(ct, live, pending & ~me, raises));
      // a raise needs chips left over the call and an opponent who can still respond
      if (raises < this.cfg.raiseCap && maxTo < cover - 1e-9 && others(live, player, ct)) for (const amt of targets(sizes.raise, true)) {
        const nt: [number, number, number] = [...to] as [number, number, number]; nt[player] = amt;
        add({ kind: amt >= stack - 1e-9 ? 'allin' : 'raise', amount: amt, label: amt >= stack - 1e-9 ? `All-in ${fmt(amt)}` : `Raise ${fmt(amt)}` }, go(nt, live, others(live, player, nt), raises + 1));
      }
    }
    this.actionNodeCount++;
    return { t: K.Action, player, actions, children, regrets: null, cumStrat: null, pot, invested, live, card };
  }

  /** Bytes for regrets + cumulative strategy. */
  memoryEstimate(): number {
    let bytes = this.tri ? this.tri[0].length * 13 : 0; // ICM: hand triples (3 × Int32) and their ranking class
    const walk = (n: Node) => { if (n.t === K.Chance) n.children.forEach(walk); if (n.t !== K.Action) return; bytes += 8 * n.actions.length * this.hands[n.player].length; n.children.forEach(walk); };
    walk(this.root);
    return bytes;
  }

  private allocate() {
    const walk = (n: Node) => {
      if (n.t === K.Chance) n.children.forEach(walk);
      if (n.t !== K.Action) return;
      const sz = n.actions.length * this.hands[n.player].length;
      n.regrets = new Float32Array(sz); n.cumStrat = new Float32Array(sz);
      n.children.forEach(walk);
    };
    walk(this.root);
    this.allocated = true;
  }

  // ------------------------------------------------------------- utilities
  /**
   * Counterfactual value of player p's hands at a terminal: Σ over card-disjoint opponent pairs
   * (j, k) of reach_o1[j] × reach_o2[k] × p's net chips (share of the pot if p wins − p's investment).
   */
  private terminalValues(node: TerminalNode, p: number, reach: Float32Array[], out: Float32Array) {
    if (this.tri && node.layers) return this.icmTerminal(node, p, reach, out); // tree terminals only (helper terminals count reach)
    const o1 = (p + 1) % 3, o2 = (p + 2) % 3, ra = reach[o1], rb = reach[o2];
    const H = this.hands, n = H[p].length, inv = node.invested[p], pot = node.pot;
    const [F1, F2, A1, L1, A2, L2] = this.sets, [FF, AA, LA, AL, LL] = this.pairs;
    for (const st of this.sets) clearSet(st);
    for (const pr of this.pairs) { pr.Q = 0; pr.D = 0; }
    // all opponent hands: card-compatible weight C_h for every hero hand
    for (let j = 0; j < H[o1].length; j++) if (ra[j] > 0) addSet(F1, H[o1][j], ra[j], j);
    for (let k = 0; k < H[o2].length; k++) if (rb[k] > 0) { pairAdd(FF, F1, H[o2][k], rb[k]); addSet(F2, H[o2][k], rb[k], k); }
    const t1 = this.touch[p][o1], t2 = this.touch[p][o2], all = () => true;
    const C = this.c;
    for (let h = 0; h < n; h++) C[h] = this.disjoint(F1, F2, FF, t1[h], t2[h], all, all, ra, rb, H[o1], H[o2]);
    const liveP = !!(node.live & (1 << p)), nLive = popcount(node.live);
    if (nLive === 1 || !liveP) {
      const u = nLive === 1 && liveP ? pot - inv : -inv;
      for (let h = 0; h < n; h++) out[h] += u * C[h];
      return;
    }
    // showdown, pot by pot (side pots when stacks differ): each pot goes to the best hand among the players eligible for it
    const wins = this.winBuf, acc = this.acc;
    for (let h = 0; h < n; h++) acc[h] = -inv * C[h];
    let have = 0;
    for (const L of node.layers ?? sidePots(node.live, node.invested)) {
      if (!(L.mask & (1 << p))) continue;
      const e1 = !!(L.mask & (1 << o1)), e2 = !!(L.mask & (1 << o2)), key = (e1 ? 1 : 0) | (e2 ? 2 : 0);
      if (!key) { for (let h = 0; h < n; h++) acc[h] += L.amount * C[h]; continue; }
      if (!(have & (1 << key))) { this.sweepWin(node.card, p, ra, rb, e1, e2, wins[key]); have |= 1 << key; }
      const w = wins[key];
      for (let h = 0; h < n; h++) acc[h] += L.amount * w[h];
    }
    for (let h = 0; h < n; h++) out[h] += acc[h]; // one Float32 rounding per terminal
  }

  /**
   * Hero's share of a pot contested with opponent 1 (e1) and/or opponent 2 (e2), summed over card-disjoint
   * opponent pairs: sweep hero hands by strength; A = opponent hands strictly weaker, L = weaker or equal.
   * An opponent not contesting the pot only removes cards (its whole range, F).
   */
  private sweepWin(card: number, p: number, ra: Float32Array, rb: Float32Array, live1: boolean, live2: boolean, win: Float64Array) {
    const o1 = (p + 1) % 3, o2 = (p + 2) % 3, H = this.hands, n = H[p].length;
    const [F1, F2, A1, L1, A2, L2] = this.sets, [, AA, LA, AL, LL] = this.pairs;
    for (const st of [A1, L1, A2, L2]) clearSet(st);
    for (const pr of [AA, LA, AL, LL]) { pr.Q = 0; pr.D = 0; }
    const t1 = this.touch[p][o1], t2 = this.touch[p][o2], all = () => true;
    const { strength: s, ord: ords } = this.rankedAt(card);
    const ord = ords[p], sp = s[p], s1 = s[o1], s2 = s[o2], ord1 = ords[o1], ord2 = ords[o2];
    let a1 = 0, l1 = 0, a2 = 0, l2 = 0;
    for (let g = 0; g < n;) {
      const sh = sp[ord[g]];
      // grow the prefix sets (pairs first, so each opponent pair is counted once)
      if (live1) {
        for (; a1 < ord1.length && s1[ord1[a1]] < sh; a1++) { const j = ord1[a1]; if (ra[j] > 0) { if (live2) { pairAddX(AA, A2, H[o1][j], ra[j]); pairAddX(AL, L2, H[o1][j], ra[j]); } else pairAddX(AA, F2, H[o1][j], ra[j]); addSet(A1, H[o1][j], ra[j], j); } }
        for (; l1 < ord1.length && s1[ord1[l1]] <= sh; l1++) { const j = ord1[l1]; if (ra[j] > 0) { if (live2) { pairAddX(LA, A2, H[o1][j], ra[j]); pairAddX(LL, L2, H[o1][j], ra[j]); } else pairAddX(LA, F2, H[o1][j], ra[j]); addSet(L1, H[o1][j], ra[j], j); } }
      }
      if (live2) {
        for (; a2 < ord2.length && s2[ord2[a2]] < sh; a2++) { const k = ord2[a2]; if (rb[k] > 0) { if (live1) { pairAdd(AA, A1, H[o2][k], rb[k]); pairAdd(LA, L1, H[o2][k], rb[k]); } else pairAdd(AA, F1, H[o2][k], rb[k]); addSet(A2, H[o2][k], rb[k], k); } }
        for (; l2 < ord2.length && s2[ord2[l2]] <= sh; l2++) { const k = ord2[l2]; if (rb[k] > 0) { if (live1) { pairAdd(AL, A1, H[o2][k], rb[k]); pairAdd(LL, L1, H[o2][k], rb[k]); } else pairAdd(LA, F1, H[o2][k], rb[k]); addSet(L2, H[o2][k], rb[k], k); } }
      }
      const lt1 = (j: number) => s1[j] < sh, le1 = (j: number) => s1[j] <= sh, lt2 = (k: number) => s2[k] < sh, le2 = (k: number) => s2[k] <= sh;
      for (; g < n && sp[ord[g]] === sh; g++) {
        const h = ord[g], x = t1[h], y = t2[h];
        if (live1 && live2) {
          const waa = this.disjoint(A1, A2, AA, x, y, lt1, lt2, ra, rb, H[o1], H[o2]), wla = this.disjoint(L1, A2, LA, x, y, le1, lt2, ra, rb, H[o1], H[o2]);
          const wal = this.disjoint(A1, L2, AL, x, y, lt1, le2, ra, rb, H[o1], H[o2]), wll = this.disjoint(L1, L2, LL, x, y, le1, le2, ra, rb, H[o1], H[o2]);
          win[h] = waa + (wla - waa) / 2 + (wal - waa) / 2 + (wll - wla - wal + waa) / 3;
        } else if (live1) {
          const wa = this.disjoint(A1, F2, AA, x, y, lt1, all, ra, rb, H[o1], H[o2]), wl = this.disjoint(L1, F2, LA, x, y, le1, all, ra, rb, H[o1], H[o2]);
          win[h] = wa + (wl - wa) / 2;
        } else {
          const wa = this.disjoint(F1, A2, AA, x, y, all, lt2, ra, rb, H[o1], H[o2]), wl = this.disjoint(F1, L2, LA, x, y, all, le2, ra, rb, H[o1], H[o2]);
          win[h] = wa + (wl - wa) / 2;
        }
      }
    }
  }

  /**
   * Σ r1[j]·r2[k] over j ∈ X, k ∈ Y with j, k card-disjoint and neither touching the hero's hand.
   * `x`/`y` are the opponents' hands touching the hero; `inX`/`inY` test set membership.
   */
  private disjoint(X: CSet, Y: CSet, pr: { Q: number; D: number }, x: Int32Array, y: Int32Array,
    inX: (j: number) => boolean, inY: (k: number) => boolean, ra: Float32Array, rb: Float32Array, h1: Int32Array, h2: Int32Array): number {
    let w = X.S * Y.S - pr.Q + pr.D;
    for (let i = 0; i < x.length; i++) {
      const j = x[i], r = ra[j];
      if (!(r > 0) || !inX(j)) continue;
      const kj = h1[j];
      w -= r * (Y.S - Y.P[COMBO_C1[kj]] - Y.P[COMBO_C2[kj]] + Y.d[kj]);
    }
    for (let i = 0; i < y.length; i++) {
      const k = y[i], r = rb[k];
      if (!(r > 0) || !inY(k)) continue;
      const kk = h2[k];
      w -= r * (X.S - X.P[COMBO_C1[kk]] - X.P[COMBO_C2[kk]] + X.d[kk]);
    }
    for (let i = 0; i < x.length; i++) {
      const j = x[i], r = ra[j];
      if (!(r > 0) || !inX(j)) continue;
      const a = COMBO_C1[h1[j]], b = COMBO_C2[h1[j]];
      for (let m = 0; m < y.length; m++) {
        const k = y[m], q = rb[k];
        if (!(q > 0) || !inY(k)) continue;
        const c = COMBO_C1[h2[k]], d = COMBO_C2[h2[k]];
        if (c !== a && c !== b && d !== a && d !== b) w += r * q;
      }
    }
    return w;
  }

  /** Player p's terminal values (Σ over opponents' compatible reach) — exposed for tests. */
  showdownValues(live: number, invested: [number, number, number], p: number, reach: Float32Array[]): Float32Array {
    const out = new Float32Array(this.hands[p].length);
    this.terminalValues({ t: K.Terminal, live, invested, pot: invested[0] + invested[1] + invested[2], card: 0 }, p, reach, out);
    return out;
  }

  private regretMatch(node: ActionNode, out: Float32Array) {
    const n = this.hands[node.player].length, A = node.actions.length, R = node.regrets!;
    for (let h = 0; h < n; h++) {
      let s = 0;
      for (let a = 0; a < A; a++) { const r = R[a * n + h]; if (r > 0) s += r; }
      if (s > 0) for (let a = 0; a < A; a++) { const r = R[a * n + h]; out[a * n + h] = r > 0 ? r / s : 0; }
      else for (let a = 0; a < A; a++) out[a * n + h] = 1 / A;
    }
  }

  averageStrategy(node: ActionNode, out = new Float32Array(node.actions.length * this.hands[node.player].length)) {
    const n = this.hands[node.player].length, A = node.actions.length, S = node.cumStrat!;
    for (let h = 0; h < n; h++) {
      let s = 0;
      for (let a = 0; a < A; a++) s += S[a * n + h];
      for (let a = 0; a < A; a++) out[a * n + h] = s > 0 ? S[a * n + h] / s : 1 / A;
    }
    return out;
  }

  // ---------------------------------------------------------------- CFR
  private cfr(node: Node, p: number, reach: Float32Array[], df: { pos: number; neg: number; strat: number }): Float32Array {
    const out = new Float32Array(this.hands[p].length);
    if (node.t === K.Terminal) { this.terminalValues(node, p, reach, out); return out; }
    if (node.t === K.Chance) return this.chance(node, p, reach, (c, r) => this.cfr(c, p, r, df));
    const q = node.player, A = node.actions.length, n = this.hands[q].length;
    const strat = new Float32Array(A * n);
    this.regretMatch(node, strat);
    if (q === p) {
      const vals: Float32Array[] = [];
      for (let a = 0; a < A; a++) {
        const v = this.cfr(node.children[a], p, reach, df);
        vals.push(v);
        for (let h = 0; h < n; h++) out[h] += strat[a * n + h] * v[h];
      }
      const R = node.regrets!;
      for (let a = 0; a < A; a++) {
        const v = vals[a], base = a * n;
        for (let h = 0; h < n; h++) { const i = base + h, r = R[i]; R[i] = r * (r > 0 ? df.pos : df.neg) + (v[h] - out[h]); }
      }
      return out;
    }
    // another player acts: split their reach by strategy; one cumulative-strategy update per iteration
    const S = node.cumStrat!, update = p === (q + 1) % 3;
    for (let a = 0; a < A; a++) {
      const cr = new Float32Array(n), base = a * n;
      for (let h = 0; h < n; h++) { cr[h] = reach[q][h] * strat[base + h]; if (update) S[base + h] = S[base + h] * df.strat + cr[h]; }
      const nr = reach.slice(); nr[q] = cr;
      const v = this.cfr(node.children[a], p, nr, df);
      for (let h = 0; h < out.length; h++) out[h] += v[h];
    }
    return out;
  }

  /** Average over river cards: each card's subtree with the hands holding it removed. */
  private chance(node: ChanceNode, p: number, reach: Float32Array[], sub: (child: Node, r: Float32Array[]) => Float32Array): Float32Array {
    const out = new Float32Array(this.hands[p].length), f = node.f;
    node.children.forEach((child, i) => {
      const c = node.cards[i], v = sub(child, this.dealt(reach, c));
      for (const h of this.byCard[p][c]) v[h] = 0; // p can't hold the dealt card
      for (let h = 0; h < out.length; h++) out[h] += f * v[h];
    });
    return out;
  }

  /** One DCFR iteration (each player in turn). */
  step() {
    if (!this.allocated) this.allocate();
    const t = ++this.iteration;
    const ta = Math.pow(t - 1, 1.5), tb = Math.pow(t - 1, 0.5);
    const df = { pos: t > 1 ? ta / (ta + 1) : 0, neg: t > 1 ? tb / (tb + 1) : 0, strat: Math.pow((t - 1) / t, 2) };
    for (let p = 0; p < 3; p++) this.cfr(this.root, p, this.w0, df);
  }

  // ---------------------------------------------------- evaluation passes
  /** Values for p's hands when p best-responds (br) or plays the average strategy, others average. */
  private evalPass(node: Node, p: number, reach: Float32Array[], br: boolean): Float32Array {
    const out = new Float32Array(this.hands[p].length);
    if (node.t === K.Terminal) { this.terminalValues(node, p, reach, out); return out; }
    if (node.t === K.Chance) return this.chance(node, p, reach, (c, r) => this.evalPass(c, p, r, br));
    const q = node.player, A = node.actions.length, n = this.hands[q].length;
    const strat = this.averageStrategy(node);
    if (q === p) {
      if (br) out.fill(-Infinity);
      for (let a = 0; a < A; a++) {
        const v = this.evalPass(node.children[a], p, reach, br);
        for (let h = 0; h < n; h++) out[h] = br ? Math.max(out[h], v[h]) : out[h] + strat[a * n + h] * v[h];
      }
      return out;
    }
    for (let a = 0; a < A; a++) {
      const cr = new Float32Array(n), base = a * n;
      for (let h = 0; h < n; h++) cr[h] = reach[q][h] * strat[base + h];
      const nr = reach.slice(); nr[q] = cr;
      const v = this.evalPass(node.children[a], p, nr, br);
      for (let h = 0; h < out.length; h++) out[h] += v[h];
    }
    return out;
  }

  /** Total weight of compatible triples at the root (normalises values to chips per hand). */
  private tripleWeight(): number {
    const c = new Float32Array(this.hands[0].length);
    this.terminalValues({ t: K.Terminal, live: 1, invested: [0, 0, 0], pot: 1, card: 0 }, 0, this.w0, c);
    let s = 0;
    for (let h = 0; h < c.length; h++) s += c[h] * this.w0[0][h];
    return s;
  }

  /** Each player's expected net chips at the root under the average strategies. Sums to 0 (chips are conserved). */
  rootValues(): [number, number, number] {
    const norm = this.tripleWeight();
    return [0, 1, 2].map((p) => {
      const v = this.evalPass(this.root, p, this.w0, false);
      let s = 0;
      for (let h = 0; h < v.length; h++) s += v[h] * this.w0[p][h];
      return s / norm;
    }) as [number, number, number];
  }

  /** Per player: best-response value − value of the average strategy (chips per hand). */
  exploitability(): [number, number, number] {
    const norm = this.tripleWeight();
    return [0, 1, 2].map((p) => {
      const br = this.evalPass(this.root, p, this.w0, true), cur = this.evalPass(this.root, p, this.w0, false);
      let s = 0;
      for (let h = 0; h < br.length; h++) s += (br[h] - cur[h]) * this.w0[p][h];
      return Math.max(0, s / norm);
    }) as [number, number, number];
  }

  solve(maxIter: number, targetPct: number, onProgress?: (p: MultiwayProgress) => boolean | void, checkEvery = 10): MultiwayProgress {
    const t0 = Date.now();
    let last: MultiwayProgress = { iteration: 0, exploitability: [Infinity, Infinity, Infinity], exploitabilityPct: Infinity, ms: 0 };
    for (let i = 1; i <= maxIter; i++) {
      this.step();
      if (i % checkEvery === 0 || i === maxIter) {
        const ex = this.exploitability();
        last = { iteration: this.iteration, exploitability: ex, exploitabilityPct: (100 * Math.max(...ex)) / this.cfg.startingPot, ms: Date.now() - t0 };
        if (onProgress?.(last) === false) break;
        if (last.exploitabilityPct <= targetPct) break;
      }
    }
    return last;
  }

  get iterations() { return this.iteration; }

  // --------------------------------------------------------- navigation
  /** Node, per-player reach (average strategies) and the acting player's strategy at `path`. */
  nodeInfo(path: number[]) {
    let node = this.root;
    let reach: Float32Array[] = this.w0.map((w) => Float32Array.from(w));
    for (const a of path) {
      if (node.t === K.Chance) {
        const i = node.cards.indexOf(a);
        if (i < 0) throw new Error('Card not dealable here');
        reach = this.dealt(reach, a); node = node.children[i];
        continue;
      }
      if (node.t !== K.Action) throw new Error('Path goes past a terminal');
      const q = node.player, n = this.hands[q].length, strat = this.averageStrategy(node);
      const cr = new Float32Array(n);
      for (let h = 0; h < n; h++) cr[h] = reach[q][h] * strat[a * n + h];
      reach = reach.slice(); reach[q] = cr;
      node = node.children[a];
    }
    return { node, reach, strategy: node.t === K.Action ? this.averageStrategy(node) : null, board: this.boardAt(node.card) };
  }

  /** Expected net chips of each action for the acting player's hands (NaN where the hand can't be held). */
  actionEVs(path: number[]): Float32Array[] {
    const { node, reach } = this.nodeInfo(path);
    if (node.t !== K.Action) throw new Error('Not an action node');
    const p = node.player;
    // normaliser: opponents' compatible reach for each hand
    const norm = new Float32Array(this.hands[p].length);
    this.terminalValues({ t: K.Terminal, live: 1 << p, invested: [0, 0, 0], pot: 1, card: node.card }, p, reach, norm);
    for (const c of this.deals[node.card]) for (const h of this.byCard[p][c]) norm[h] = 0; // can't hold a dealt card
    return node.children.map((c) => {
      const v = this.evalPass(c, p, reach, false);
      for (let h = 0; h < v.length; h++) v[h] = norm[h] > 1e-12 ? v[h] / norm[h] : NaN;
      return v;
    });
  }

  nodeKind(node: Node): 'action' | 'terminal' | 'chance' { return node.t === K.Action ? 'action' : node.t === K.Chance ? 'chance' : 'terminal'; }
}
