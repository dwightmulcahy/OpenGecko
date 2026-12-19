/*
 * Heads-up postflop solver: vector-form Discounted CFR (Brown & Sandholm 2019)
 * over a public betting tree with full card-removal handling.
 * Player 0 = OOP, player 1 = IP. Utilities are net chips relative to the root,
 * where each player has already put startingPot/2 in.
 */
import { COMBO_C1, COMBO_C2, NUM_COMBOS, cardToString } from './cards';
import { evaluate } from './evaluator';
import { icm as icmEquity } from './icm';
import type { Range } from './range';

export type BetSize = { kind: 'pot'; v: number } | { kind: 'mult'; v: number } | { kind: 'allin' };
export interface StreetSizes { bet: BetSize[]; raise: BetSize[] }
export type Street = 'flop' | 'turn' | 'river';

export interface SolverConfig {
  board: number[];               // 3, 4 or 5 cards
  ranges: [Range, Range];        // [OOP, IP], 1326 weights
  startingPot: number;
  effectiveStack: number;
  /** sizes[street][player] */
  sizes: Record<Street, [StreetSizes, StreetSizes]>;
  raiseCap: number;              // max raises per street (after the first bet)
  /** Add an all-in option when stack-to-pot after a bet would be below this (0 = off). */
  allInThreshold?: number;
  /**
   * Deal only a seeded sample of turn cards (and river cards after each) instead of every card: a
   * flop tree with every runout is too slow for live advice. Default: every card.
   */
  runouts?: { turns: number; rivers: number; seed?: number };
  /**
   * Tournament context (issue #5): terminal payoffs become ICM prize equity instead of chips.
   * `stacks` are every player's chips behind at the start of this street (the two in the hand
   * included), `players` the indexes of [OOP, IP] in it. Values are reported in chip-equivalents
   * (prize share x total chips / total payouts) so they read like chips; the game is no longer zero-sum.
   */
  icm?: IcmContext;
}

export interface IcmContext { stacks: number[]; payouts: number[]; players: [number, number] }

export function parseSizes(text: string, allowMult: boolean): BetSize[] {
  const out: BetSize[] = [];
  for (const tokRaw of text.split(/[,\s]+/)) {
    const tok = tokRaw.trim().toLowerCase();
    if (!tok) continue;
    if (tok === 'a' || tok === 'allin' || tok === 'all-in') out.push({ kind: 'allin' });
    else if (tok.endsWith('x')) {
      if (!allowMult) throw new Error(`'${tok}': multiplier sizes are only valid for raises`);
      const v = Number(tok.slice(0, -1));
      if (!(v > 1)) throw new Error(`Bad raise multiplier '${tok}'`);
      out.push({ kind: 'mult', v });
    } else {
      const v = Number(tok.replace('%', ''));
      if (!(v > 0)) throw new Error(`Bad size '${tok}'`);
      out.push({ kind: 'pot', v: v / 100 });
    }
  }
  return out;
}

export type ActionKind = 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin';
export interface Action { kind: ActionKind; amount: number; label: string }

const enum T { Action, Chance, Fold, Showdown }

interface BaseNode { t: T }
export interface ActionNode extends BaseNode {
  t: T.Action;
  player: 0 | 1;
  actions: Action[];
  children: Node[];
  regrets: Float32Array | null;   // [a * nHands + h]
  cumStrat: Float32Array | null;
  pot: number;                     // total pot when this node is reached
  invested: [number, number];      // total chips put in (incl. starting pot halves)
  board: number[];
}
export interface ChanceNode extends BaseNode {
  t: T.Chance;
  cards: number[];
  /** Weight of each child (see buildChance). */
  f: number;
  children: Node[];
  board: number[];
  pot: number;
  invested: [number, number];
}
interface FoldNode extends BaseNode { t: T.Fold; folder: 0 | 1; invested: [number, number]; pot: number; board: number[] }
interface ShowdownNode extends BaseNode { t: T.Showdown; invested: [number, number]; pot: number; board: number[]; boardKey: string }
export type Node = ActionNode | ChanceNode | FoldNode | ShowdownNode;

interface BoardEval { str: Int32Array[]; order: Int32Array[] }

export interface SolveProgress { iteration: number; exploitability: number; exploitabilityPct: number; ms: number }

export class PostflopSolver {
  readonly cfg: SolverConfig;
  readonly root: Node;
  /** Per player: hand combo ids, cards, initial weights. */
  readonly hands: Int32Array[] = [];
  readonly c1: Uint8Array[] = [];
  readonly c2: Uint8Array[] = [];
  readonly w0: Float32Array[] = [];
  /** Index of the same combo in the opponent's list, or -1. */
  private readonly sameIdx: Int32Array[] = [];
  /** handsWithCard[p][card] = indices of p's hands that contain card. */
  private readonly handsWithCard: Int32Array[][] = [];
  private readonly boardCache = new Map<string, BoardEval>();
  private iteration = 0;
  /** ICM payoffs, keyed by the two investments (many terminals share them). */
  private readonly icmCache = new Map<string, number[]>();
  private icmBase: number[] = [];
  private icmScale = 1;
  actionNodeCount = 0;
  allocated = false;

  constructor(cfg: SolverConfig) {
    if (cfg.board.length < 3 || cfg.board.length > 5) throw new Error('Board must have 3-5 cards');
    if (new Set(cfg.board).size !== cfg.board.length) throw new Error('Duplicate board cards');
    if (!(cfg.startingPot > 0) || !(cfg.effectiveStack >= 0)) throw new Error('Bad pot or stack');
    this.cfg = cfg;
    for (let p = 0; p < 2; p++) {
      const ks: number[] = [];
      for (let k = 0; k < NUM_COMBOS; k++) {
        if (cfg.ranges[p][k] > 0 && !cfg.board.includes(COMBO_C1[k]) && !cfg.board.includes(COMBO_C2[k])) ks.push(k);
      }
      if (!ks.length) throw new Error(`${p ? 'IP' : 'OOP'} range is empty (after board removal)`);
      this.hands.push(Int32Array.from(ks));
      this.c1.push(Uint8Array.from(ks.map((k) => COMBO_C1[k])));
      this.c2.push(Uint8Array.from(ks.map((k) => COMBO_C2[k])));
      this.w0.push(Float32Array.from(ks.map((k) => cfg.ranges[p][k])));
      const hw: number[][] = Array.from({ length: 52 }, () => []);
      ks.forEach((k, i) => { hw[COMBO_C1[k]].push(i); hw[COMBO_C2[k]].push(i); });
      this.handsWithCard.push(hw.map((a) => Int32Array.from(a)));
    }
    for (let p = 0; p < 2; p++) {
      const pos = new Map<number, number>();
      this.hands[1 - p].forEach((k, i) => pos.set(k, i));
      this.sameIdx.push(Int32Array.from(this.hands[p], (k) => pos.get(k) ?? -1));
    }
    const half = cfg.startingPot / 2;
    if (cfg.icm) {
      const { stacks, payouts, players } = cfg.icm;
      if (players[0] === players[1] || !(stacks[players[0]] > 0) || !(stacks[players[1]] > 0) || stacks.some((x) => !(x >= 0)) || !payouts.length) throw new Error('Bad ICM context');
      // chips each of the two had before putting in the starting pot (which they contested equally)
      this.icmBase = stacks.slice();
      this.icmBase[players[0]] += half; this.icmBase[players[1]] += half;
      this.icmScale = this.icmBase.reduce((a, b) => a + b, 0) / payouts.reduce((a, b) => a + b, 0);
    }
    this.root = this.buildStreet(cfg.board, [half, half], cfg.effectiveStack);
  }

  // ------------------------------------------------------------------ tree
  private street(board: number[]): Street { return board.length === 3 ? 'flop' : board.length === 4 ? 'turn' : 'river'; }

  private buildStreet(board: number[], invested: [number, number], stack: number): Node {
    const pot = invested[0] + invested[1];
    if (stack <= 0) return this.buildRunout(board, invested);
    return this.buildAction(board, 0, [0, 0], invested, stack, 0, false, pot);
  }

  private buildRunout(board: number[], invested: [number, number]): Node {
    const pot = invested[0] + invested[1];
    if (board.length === 5) return { t: T.Showdown, invested, pot, board, boardKey: this.boardKeyOf(board) };
    return this.buildChance(board, invested, 0);
  }

  private buildChance(board: number[], invested: [number, number], stack: number): ChanceNode {
    const unseen: number[] = [], children: Node[] = [];
    for (let c = 0; c < 52; c++) if (!board.includes(c)) unseen.push(c);
    // with N unseen cards and K dealt, each child weighs N / (K·(N − 4)): exactly 1/(N − 4) when every card
    // is dealt, and in expectation for a sample (a hand pair blocks 4 of the N)
    const cards = this.sampleRunout(board, unseen);
    for (const c of cards) children.push(stack > 0 ? this.buildStreet([...board, c], invested, stack) : this.buildRunout([...board, c], invested));
    return { t: T.Chance, cards, children, board, pot: invested[0] + invested[1], invested, f: unseen.length / (cards.length * (unseen.length - 4)) };
  }

  /** Every unseen card, or the seeded sample set by `runouts` (the same sample for the same board). */
  private sampleRunout(board: number[], unseen: number[]): number[] {
    const ro = this.cfg.runouts, want = ro ? (board.length === 3 ? ro.turns : ro.rivers) : unseen.length;
    if (!(want < unseen.length)) return unseen;
    let x = ((ro?.seed ?? 1) * 2654435761 + board.reduce((a, c) => a * 53 + c + 1, 7)) >>> 0;
    const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
    const pool = unseen.slice();
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    return pool.slice(0, Math.max(1, want)).sort((a, b) => a - b);
  }

  private closeStreet(board: number[], invested: [number, number], stackLeft: number): Node {
    if (board.length === 5) {
      return { t: T.Showdown, invested, pot: invested[0] + invested[1], board, boardKey: this.boardKeyOf(board) };
    }
    return this.buildChance(board, invested, stackLeft);
  }

  /**
   * @param to street contributions so far; @param stack remaining stack at street start (equal for both)
   */
  private buildAction(board: number[], player: 0 | 1, to: [number, number], startInv: [number, number],
    stack: number, raises: number, ipChecked: boolean, streetPot: number): Node {
    const o = (1 - player) as 0 | 1;
    const invested: [number, number] = [startInv[0] + to[0], startInv[1] + to[1]];
    const pot = invested[0] + invested[1];
    const sizes = this.cfg.sizes[this.street(board)][player];
    const actions: Action[] = [], children: Node[] = [];
    const add = (a: Action, child: Node) => { actions.push(a); children.push(child); };
    const fmt = (x: number) => (Math.round(x * 100) / 100).toString();
    const facing = to[o] - to[player];

    const amounts = (list: BetSize[], isRaise: boolean): number[] => {
      const res = new Set<number>();
      for (const s of list) {
        let target: number;
        if (s.kind === 'allin') target = stack;
        else if (!isRaise) target = s.v * streetPot;
        else if (s.kind === 'mult') target = s.v * to[o];
        else target = to[o] + s.v * (streetPot + 2 * to[o]);
        target = Math.round(target * 100) / 100;
        if (target >= stack * 0.995) target = stack;
        const minRaiseTo = isRaise ? to[o] + Math.max(facing, 1e-9) : 0;
        if (target <= to[o] || (isRaise && target < minRaiseTo && target < stack)) continue;
        res.add(target);
      }
      const thr = this.cfg.allInThreshold ?? 0;
      if (thr > 0 && res.size && !res.has(stack)) {
        const mx = Math.max(...res);
        const potAfter = streetPot + 2 * mx;
        if ((stack - mx) / potAfter < thr) res.add(stack);
      }
      return [...res].sort((a, b) => a - b);
    };

    if (facing <= 0) {
      // check
      if (player === 0) add({ kind: 'check', amount: 0, label: 'Check' }, this.buildAction(board, 1, to, startInv, stack, raises, false, streetPot));
      else add({ kind: 'check', amount: 0, label: 'Check' }, this.closeStreet(board, invested, stack));
      for (const amt of amounts(sizes.bet, false)) {
        const nt: [number, number] = [...to] as [number, number];
        nt[player] = amt;
        add({ kind: amt >= stack ? 'allin' : 'bet', amount: amt, label: amt >= stack ? `All-in ${fmt(amt)}` : `Bet ${fmt(amt)}` },
          this.buildAction(board, o, nt, startInv, stack, 0, ipChecked, streetPot));
      }
    } else {
      add({ kind: 'fold', amount: 0, label: 'Fold' }, { t: T.Fold, folder: player, invested, pot, board });
      const ct: [number, number] = [...to] as [number, number];
      ct[player] = to[o];
      const callInv: [number, number] = [startInv[0] + ct[0], startInv[1] + ct[1]];
      add({ kind: 'call', amount: to[o], label: 'Call' }, this.closeStreet(board, callInv, stack - to[o]));
      if (raises < this.cfg.raiseCap && to[o] < stack) {
        for (const amt of amounts(sizes.raise, true)) {
          const nt: [number, number] = [...to] as [number, number];
          nt[player] = amt;
          add({ kind: amt >= stack ? 'allin' : 'raise', amount: amt, label: amt >= stack ? `All-in ${fmt(amt)}` : `Raise ${fmt(amt)}` },
            this.buildAction(board, o, nt, startInv, stack, raises + 1, ipChecked, streetPot));
        }
      }
    }
    this.actionNodeCount++;
    return { t: T.Action, player, actions, children, regrets: null, cumStrat: null, pot, invested, board };
  }

  private boardKeyOf(board: number[]) { return [...board].sort((a, b) => a - b).join('.'); }

  /** Bytes needed for regrets + cumulative strategy (float32). */
  memoryEstimate(): number {
    let bytes = 0;
    const walk = (n: Node) => {
      if (n.t === T.Action) { bytes += n.actions.length * this.hands[n.player].length * 8; n.children.forEach(walk); }
      else if (n.t === T.Chance) n.children.forEach(walk);
    };
    walk(this.root);
    // Showdown evaluation cache
    let boards = 0;
    const seen = new Set<string>();
    const walk2 = (n: Node) => {
      if (n.t === T.Showdown) { if (!seen.has(n.boardKey)) { seen.add(n.boardKey); boards++; } }
      else if (n.t === T.Action || n.t === T.Chance) n.children.forEach(walk2);
    };
    walk2(this.root);
    bytes += boards * (this.hands[0].length + this.hands[1].length) * 8;
    return bytes;
  }

  allocate() {
    const walk = (n: Node) => {
      if (n.t === T.Action) {
        const size = n.actions.length * this.hands[n.player].length;
        n.regrets = new Float32Array(size);
        n.cumStrat = new Float32Array(size);
        n.children.forEach(walk);
      } else if (n.t === T.Chance) n.children.forEach(walk);
    };
    walk(this.root);
    this.allocated = true;
  }

  private boardEval(key: string, board: number[]): BoardEval {
    let e = this.boardCache.get(key);
    if (e) return e;
    const seven = new Uint8Array(7);
    for (let i = 0; i < 5; i++) seven[2 + i] = board[i];
    const str: Int32Array[] = [], order: Int32Array[] = [];
    for (let p = 0; p < 2; p++) {
      const n = this.hands[p].length, s = new Int32Array(n);
      const live: number[] = [];
      for (let i = 0; i < n; i++) {
        const a = this.c1[p][i], b = this.c2[p][i];
        if (board.includes(a) || board.includes(b)) { s[i] = -1; continue; }
        seven[0] = a; seven[1] = b;
        s[i] = evaluate(seven, 7);
        live.push(i);
      }
      live.sort((x, y) => s[x] - s[y]);
      str.push(s); order.push(Int32Array.from(live));
    }
    e = { str, order };
    this.boardCache.set(key, e);
    return e;
  }

  // ------------------------------------------------------------- utilities
  private cardSum = new Float64Array(52);

  /**
   * ICM payoffs for a terminal, relative to each player's equity before the hand, in chip-equivalents:
   * [win0, lose0, tie0, win1, lose1, tie1] (ties restore both stacks, so they are 0). "Win" means taking the pot.
   */
  private icmPayoffs(inv: [number, number]): number[] {
    const key = `${inv[0]},${inv[1]}`;
    let v = this.icmCache.get(key);
    if (v) return v;
    const { payouts, players } = this.cfg.icm!;
    const base = this.icmBase, scale = this.icmScale;
    const before = icmEquity(base, payouts);
    const eqWith = (winner: number | null) => {
      const st = base.slice();
      const [a, b] = players;
      st[a] -= inv[0]; st[b] -= inv[1];
      if (winner === null) { st[a] += inv[0]; st[b] += inv[1]; }
      else st[players[winner]] += inv[0] + inv[1];
      return icmEquity(st, payouts);
    };
    const w0 = eqWith(0), w1 = eqWith(1), t = eqWith(null);
    const rel = (eq: number[], p: number) => (eq[players[p]] - before[players[p]]) * scale;
    v = [rel(w0, 0), rel(w1, 0), rel(t, 0), rel(w1, 1), rel(w0, 1), rel(t, 1)];
    this.icmCache.set(key, v);
    return v;
  }

  /** Values of player p's hands at a fold or showdown terminal (chip EV, or ICM when configured). */
  private terminalValues(node: FoldNode | ShowdownNode, p: number, reachOpp: Float32Array, out: Float32Array) {
    if (!this.cfg.icm) {
      if (node.t === T.Fold) this.foldValues(p, reachOpp, node.folder === p ? -node.invested[p] : node.invested[node.folder], out);
      else this.showdownValues(p, node, reachOpp, out);
      return;
    }
    const v = this.icmPayoffs(node.invested), win = v[p * 3], lose = v[p * 3 + 1];
    if (node.t === T.Fold) this.foldValues(p, reachOpp, node.folder === p ? lose : win, out);
    else this.showdownValues(p, node, reachOpp, out, win, lose);
  }

  private foldValues(p: number, reachOpp: Float32Array, payoff: number, out: Float32Array) {
    const o = 1 - p, cs = this.cardSum;
    cs.fill(0);
    let total = 0;
    const oc1 = this.c1[o], oc2 = this.c2[o];
    for (let i = 0; i < reachOpp.length; i++) {
      const r = reachOpp[i];
      if (r === 0) continue;
      total += r; cs[oc1[i]] += r; cs[oc2[i]] += r;
    }
    const pc1 = this.c1[p], pc2 = this.c2[p], same = this.sameIdx[p];
    for (let h = 0; h < out.length; h++) {
      const s = same[h];
      out[h] = payoff * (total - cs[pc1[h]] - cs[pc2[h]] + (s >= 0 ? reachOpp[s] : 0));
    }
  }

  /** Showdown values: win x (weaker opponent hands) + lose x (stronger); ties are 0 (each takes back what it put in). */
  private showdownValues(p: number, node: ShowdownNode, reachOpp: Float32Array, out: Float32Array, win = node.invested[p], lose = -node.invested[p]) {
    const o = 1 - p, ev = this.boardEval(node.boardKey, node.board);
    const sp = ev.str[p], so = ev.str[o], op = ev.order[p], oo = ev.order[o];
    const pc1 = this.c1[p], pc2 = this.c2[p], oc1 = this.c1[o], oc2 = this.c2[o];
    const cs = this.cardSum;
    out.fill(0);
    // wins: opponent strictly weaker
    cs.fill(0);
    let sum = 0, j = 0;
    for (let ii = 0; ii < op.length; ii++) {
      const h = op[ii], s = sp[h];
      while (j < oo.length && so[oo[j]] < s) {
        const k = oo[j++], r = reachOpp[k];
        if (r !== 0) { sum += r; cs[oc1[k]] += r; cs[oc2[k]] += r; }
      }
      out[h] = win * (sum - cs[pc1[h]] - cs[pc2[h]]);
    }
    // losses: opponent strictly stronger
    cs.fill(0);
    sum = 0; j = oo.length - 1;
    for (let ii = op.length - 1; ii >= 0; ii--) {
      const h = op[ii], s = sp[h];
      while (j >= 0 && so[oo[j]] > s) {
        const k = oo[j--], r = reachOpp[k];
        if (r !== 0) { sum += r; cs[oc1[k]] += r; cs[oc2[k]] += r; }
      }
      out[h] += lose * (sum - cs[pc1[h]] - cs[pc2[h]]);
    }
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
  private cfr(node: Node, p: number, reachOpp: Float32Array, df: { pos: number; neg: number; strat: number }): Float32Array {
    const nP = this.hands[p].length;
    const out = new Float32Array(nP);
    // Pruning: if the opponent never reaches this subtree, all counterfactual values are zero.
    if (node.t === T.Action || node.t === T.Chance) {
      let any = false;
      for (let i = 0; i < reachOpp.length; i++) if (reachOpp[i] !== 0) { any = true; break; }
      if (!any) return out;
    }
    switch (node.t) {
      case T.Fold:
      case T.Showdown:
        this.terminalValues(node, p, reachOpp, out);
        return out;
      case T.Chance: {
        const o = 1 - p, f = node.f;
        const childReach = new Float32Array(reachOpp.length);
        for (let i = 0; i < node.cards.length; i++) {
          const c = node.cards[i];
          childReach.set(reachOpp);
          for (const k of this.handsWithCard[o][c]) childReach[k] = 0;
          const v = this.cfr(node.children[i], p, childReach, df);
          const blocked = this.handsWithCard[p][c];
          for (const k of blocked) v[k] = 0;
          for (let h = 0; h < nP; h++) out[h] += v[h];
        }
        for (let h = 0; h < nP; h++) out[h] *= f;
        return out;
      }
      case T.Action: {
        const A = node.actions.length, n = this.hands[node.player].length;
        const strat = new Float32Array(A * n);
        this.regretMatch(node, strat);
        if (node.player === p) {
          const vals: Float32Array[] = [];
          for (let a = 0; a < A; a++) {
            const v = this.cfr(node.children[a], p, reachOpp, df);
            vals.push(v);
            for (let h = 0; h < n; h++) out[h] += strat[a * n + h] * v[h];
          }
          const R = node.regrets!, pos = df.pos, neg = df.neg;
          for (let a = 0; a < A; a++) {
            const v = vals[a], base = a * n;
            for (let h = 0; h < n; h++) {
              const i = base + h, r = R[i];
              R[i] = r * (r > 0 ? pos : neg) + (v[h] - out[h]);
            }
          }
        } else {
          const S = node.cumStrat!, g = df.strat;
          for (let a = 0; a < A; a++) {
            const childReach = new Float32Array(n), base = a * n;
            for (let h = 0; h < n; h++) {
              const i = base + h, cr = reachOpp[h] * strat[i];
              childReach[h] = cr;
              S[i] = S[i] * g + cr;
            }
            const v = this.cfr(node.children[a], p, childReach, df);
            for (let h = 0; h < nP; h++) out[h] += v[h];
          }
        }
        return out;
      }
    }
  }

  /** One DCFR iteration (both players). */
  step() {
    if (!this.allocated) this.allocate();
    const t = ++this.iteration;
    const alpha = 1.5, beta = 0.5, gamma = 2;
    const ta = Math.pow(t - 1, alpha), tb = Math.pow(t - 1, beta);
    const df = {
      pos: t > 1 ? ta / (ta + 1) : 0,
      neg: t > 1 ? tb / (tb + 1) : 0,
      strat: Math.pow((t - 1) / t, gamma),
    };
    for (let p = 0; p < 2; p++) this.cfr(this.root, p, this.w0[1 - p], df);
  }

  // ---------------------------------------------------- evaluation passes
  /** Values for player p's hands when p best-responds (br=true) or plays average strategy. */
  private evalPass(node: Node, p: number, reachOpp: Float32Array, br: boolean): Float32Array {
    const nP = this.hands[p].length;
    const out = new Float32Array(nP);
    switch (node.t) {
      case T.Fold:
      case T.Showdown:
        this.terminalValues(node, p, reachOpp, out);
        return out;
      case T.Chance: {
        const o = 1 - p, f = node.f;
        const childReach = new Float32Array(reachOpp.length);
        for (let i = 0; i < node.cards.length; i++) {
          const c = node.cards[i];
          childReach.set(reachOpp);
          for (const k of this.handsWithCard[o][c]) childReach[k] = 0;
          const v = this.evalPass(node.children[i], p, childReach, br);
          for (const k of this.handsWithCard[p][c]) v[k] = 0;
          for (let h = 0; h < nP; h++) out[h] += v[h];
        }
        for (let h = 0; h < nP; h++) out[h] *= f;
        return out;
      }
      case T.Action: {
        const A = node.actions.length, n = this.hands[node.player].length;
        const strat = this.averageStrategy(node);
        if (node.player === p) {
          if (br) out.fill(-Infinity);
          for (let a = 0; a < A; a++) {
            const v = this.evalPass(node.children[a], p, reachOpp, br);
            for (let h = 0; h < n; h++) {
              if (br) { if (v[h] > out[h]) out[h] = v[h]; }
              else out[h] += strat[a * n + h] * v[h];
            }
          }
        } else {
          const childReach = new Float32Array(n);
          for (let a = 0; a < A; a++) {
            for (let h = 0; h < n; h++) childReach[h] = reachOpp[h] * strat[a * n + h];
            const v = this.evalPass(node.children[a], p, childReach, br);
            for (let h = 0; h < nP; h++) out[h] += v[h];
          }
        }
        return out;
      }
    }
  }

  /** Total weight of compatible (OOP hand, IP hand) pairs at the root. */
  private pairWeight(): number {
    const tmp = new Float32Array(this.hands[0].length);
    this.foldValues(0, this.w0[1], 1, tmp);
    let s = 0;
    for (let h = 0; h < tmp.length; h++) s += tmp[h] * this.w0[0][h];
    return s;
  }

  /**
   * Exploitability in chips (chip-equivalents under ICM): mean over the two players of
   * (best-response value − value of the average strategy). Under chip EV the game is zero-sum and the
   * second term cancels; under ICM it doesn't, so each player's gain is measured against its own value.
   */
  exploitability(): number {
    const norm = this.pairWeight();
    let total = 0;
    for (let p = 0; p < 2; p++) {
      const br = this.evalPass(this.root, p, this.w0[1 - p], true), cur = this.evalPass(this.root, p, this.w0[1 - p], false);
      let s = 0;
      for (let h = 0; h < br.length; h++) s += (br[h] - cur[h]) * this.w0[p][h];
      total += s / norm;
    }
    return total / 2;
  }

  /** Each player's value of the average strategy at the root, per hand weight (chip-equivalents under ICM). */
  rootValues(): [number, number] {
    const norm = this.pairWeight();
    return [0, 1].map((p) => {
      const v = this.evalPass(this.root, p, this.w0[1 - p], false);
      let s = 0;
      for (let h = 0; h < v.length; h++) s += v[h] * this.w0[p][h];
      return s / norm;
    }) as [number, number];
  }

  solve(maxIter: number, targetPct: number, onProgress?: (p: SolveProgress) => boolean | void, checkEvery = 10): SolveProgress {
    const t0 = Date.now();
    let last: SolveProgress = { iteration: 0, exploitability: Infinity, exploitabilityPct: Infinity, ms: 0 };
    for (let i = 1; i <= maxIter; i++) {
      this.step();
      if (i % checkEvery === 0 || i === maxIter) {
        const ex = this.exploitability();
        last = { iteration: this.iteration, exploitability: ex, exploitabilityPct: (100 * ex) / this.cfg.startingPot, ms: Date.now() - t0 };
        if (onProgress?.(last) === false) break;
        if (last.exploitabilityPct <= targetPct) break;
      }
    }
    return last;
  }

  get iterations() { return this.iteration; }

  // --------------------------------------------------------- navigation
  /**
   * Walks `path` (action indices at action nodes, card ids at chance nodes) and returns
   * the node plus both players' reach (weights after strategy and card removal).
   */
  walk(path: number[]): { node: Node; reach: [Float32Array, Float32Array] } {
    let node = this.root;
    const reach: [Float32Array, Float32Array] = [Float32Array.from(this.w0[0]), Float32Array.from(this.w0[1])];
    for (const step of path) {
      if (node.t === T.Action) {
        const n = this.hands[node.player].length;
        const strat = this.averageStrategy(node);
        const r = reach[node.player];
        for (let h = 0; h < n; h++) r[h] *= strat[step * n + h];
        node = node.children[step];
      } else if (node.t === T.Chance) {
        const i = node.cards.indexOf(step);
        if (i < 0) throw new Error(`Card ${cardToString(step)} cannot be dealt here`);
        for (let p = 0; p < 2; p++) for (const k of this.handsWithCard[p][step]) reach[p][k] = 0;
        node = node.children[i];
      } else throw new Error('Path continues past a terminal node');
    }
    return { node, reach };
  }

  /**
   * Per-hand EV (in chips, counting money already in the pot at this node as up for grabs)
   * and equity-free summary for both players at `path`.
   */
  nodeInfo(path: number[]) {
    const { node, reach } = this.walk(path);
    const ev: Float32Array[] = [];
    for (let p = 0; p < 2; p++) {
      const o = 1 - p;
      const v = this.evalPass(node, p, reach[o], false);
      const compat = new Float32Array(v.length);
      this.foldValues(p, reach[o], 1, compat);
      const e = new Float32Array(v.length).fill(NaN);
      const inv = this.cfg.icm ? 0 : node.invested[p]; // ICM: change in prize equity (chip-equivalents)
      for (let h = 0; h < v.length; h++) if (compat[h] > 1e-9 && reach[p][h] > 0) e[h] = v[h] / compat[h] + inv;
      ev.push(e);
    }
    let strategy: Float32Array | null = null;
    if (node.t === T.Action) strategy = this.averageStrategy(node);
    return { node, reach, ev, strategy };
  }

  /** EV of each action for the acting player's hands at an action node (same base as nodeInfo). */
  actionEVs(path: number[]): Float32Array[] {
    const { node, reach } = this.walk(path);
    if (node.t !== T.Action) throw new Error('Not an action node');
    const p = node.player, o = 1 - p;
    const compat = new Float32Array(this.hands[p].length);
    this.foldValues(p, reach[o], 1, compat);
    return node.children.map((child) => {
      const v = this.evalPass(child, p, reach[o], false);
      const inv = this.cfg.icm ? 0 : node.invested[p];
      for (let h = 0; h < v.length; h++) v[h] = compat[h] > 1e-9 ? v[h] / compat[h] + inv : NaN;
      return v;
    });
  }

  nodeKind(node: Node): 'action' | 'chance' | 'fold' | 'showdown' {
    return node.t === T.Action ? 'action' : node.t === T.Chance ? 'chance' : node.t === T.Fold ? 'fold' : 'showdown';
  }
}
