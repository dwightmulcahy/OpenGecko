/**
 * Three-player river solver (issue #4). Vector-form discounted CFR over one street.
 *
 * - Players are indexed in action order (0 acts first). Equal stacks, so there are no side pots.
 * - A fold removes a player; the hand ends when one player is left, or goes to showdown when every
 *   live player who is not all-in has acted since the last bet and matched it.
 * - Terminal values use the list of card-compatible hand triples on the board, with each
 *   triple's winners precomputed per set of live players, so card removal between all three
 *   hands is exact. Cost per terminal is O(compatible triples), fine for narrow ranges.
 * - Three-player games aren't two-player zero-sum: CFR gives an approximate equilibrium. We report
 *   each player's best-response gain against the others' average strategies ("exploitability").
 */
import { COMBO_C1, COMBO_C2, NUM_COMBOS } from './cards';
import { evaluate } from './evaluator';
import type { Range } from './range';
import type { Action, BetSize } from './solver';

export interface MultiwayConfig {
  /** Five river cards. */
  board: number[];
  /** Ranges in action order. */
  ranges: [Range, Range, Range];
  /** Pot before the river; each player contributed a third. */
  startingPot: number;
  /** Equal effective stack behind for all three. */
  effectiveStack: number;
  /** Per player, in action order. */
  sizes: [{ bet: BetSize[]; raise: BetSize[] }, { bet: BetSize[]; raise: BetSize[] }, { bet: BetSize[]; raise: BetSize[] }];
  raiseCap: number;
}

const enum K { Action, Terminal }
interface ActionNode {
  t: K.Action; player: number; actions: Action[]; children: Node[];
  regrets: Float32Array | null; cumStrat: Float32Array | null;
  pot: number; invested: [number, number, number]; live: number;
}
interface TerminalNode { t: K.Terminal; live: number; invested: [number, number, number]; pot: number }
type Node = ActionNode | TerminalNode;

export interface MultiwayProgress { iteration: number; exploitability: [number, number, number]; exploitabilityPct: number; ms: number }

const popcount = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1);

export class MultiwaySolver {
  readonly cfg: MultiwayConfig;
  readonly root: Node;
  readonly hands: Int32Array[] = [];
  readonly w0: Float32Array[] = [];
  /** Compatible triples: hand indexes per player. */
  private readonly tri: [Int32Array, Int32Array, Int32Array];
  /** Winners bitmask per triple, per live mask (lazily). */
  private readonly winners = new Map<number, Uint8Array>();
  private readonly strength: Int32Array[] = [];
  private iteration = 0;
  actionNodeCount = 0;
  private allocated = false;

  constructor(cfg: MultiwayConfig) {
    if (cfg.board.length !== 5) throw new Error('The 3-way solver handles river spots (5 board cards)');
    if (new Set(cfg.board).size !== 5) throw new Error('Duplicate board cards');
    if (!(cfg.startingPot > 0) || !(cfg.effectiveStack >= 0)) throw new Error('Bad pot or stack');
    this.cfg = cfg;
    for (let p = 0; p < 3; p++) {
      const ks: number[] = [];
      for (let k = 0; k < NUM_COMBOS; k++) if (cfg.ranges[p][k] > 0 && !cfg.board.includes(COMBO_C1[k]) && !cfg.board.includes(COMBO_C2[k])) ks.push(k);
      if (!ks.length) throw new Error(`Player ${p + 1} range is empty (after board removal)`);
      this.hands.push(Int32Array.from(ks));
      this.w0.push(Float32Array.from(ks.map((k) => cfg.ranges[p][k])));
      this.strength.push(Int32Array.from(ks, (k) => evaluate([COMBO_C1[k], COMBO_C2[k], ...cfg.board])));
    }
    // compatible triples (no shared cards)
    const a0: number[] = [], a1: number[] = [], a2: number[] = [];
    const cards = (p: number, i: number) => [COMBO_C1[this.hands[p][i]], COMBO_C2[this.hands[p][i]]];
    for (let i = 0; i < this.hands[0].length; i++) {
      const [x1, x2] = cards(0, i);
      for (let j = 0; j < this.hands[1].length; j++) {
        const [y1, y2] = cards(1, j);
        if (y1 === x1 || y1 === x2 || y2 === x1 || y2 === x2) continue;
        for (let k = 0; k < this.hands[2].length; k++) {
          const [z1, z2] = cards(2, k);
          if (z1 === x1 || z1 === x2 || z2 === x1 || z2 === x2 || z1 === y1 || z1 === y2 || z2 === y1 || z2 === y2) continue;
          a0.push(i); a1.push(j); a2.push(k);
        }
      }
    }
    if (!a0.length) throw new Error('No card-compatible hand combinations');
    this.tri = [Int32Array.from(a0), Int32Array.from(a1), Int32Array.from(a2)];
    const third = cfg.startingPot / 3;
    this.root = this.build(0, [0, 0, 0], [third, third, third], 0b111, 0b111, 0);
  }

  get triples() { return this.tri[0].length; }

  // ------------------------------------------------------------------ tree
  private build(player: number, to: [number, number, number], start: [number, number, number], live: number, pending: number, raises: number): Node {
    const invested: [number, number, number] = [start[0] + to[0], start[1] + to[1], start[2] + to[2]];
    const pot = invested[0] + invested[1] + invested[2];
    if (popcount(live) === 1 || pending === 0) return { t: K.Terminal, live, invested, pot };
    const stack = this.cfg.effectiveStack;
    const maxTo = Math.max(...[0, 1, 2].filter((q) => live & (1 << q)).map((q) => to[q]));
    const facing = maxTo - to[player];
    const allIn = (q: number) => to[q] >= stack - 1e-9;
    const nextOf = (pend: number, lv: number, from: number) => {
      for (let d = 1; d <= 3; d++) { const q = (from + d) % 3; if (pend & lv & (1 << q)) return q; }
      return -1;
    };
    const go = (nt: [number, number, number], lv: number, pend: number, r: number) => {
      const nx = nextOf(pend, lv, player);
      return nx < 0 ? this.build(0, nt, start, lv, 0, r) : this.build(nx, nt, start, lv, pend, r);
    };
    const others = (lv: number, me: number, nt: [number, number, number]) => {
      let m = 0;
      for (let q = 0; q < 3; q++) if (q !== me && lv & (1 << q) && nt[q] < stack - 1e-9) m |= 1 << q;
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
        if (s.kind === 'allin') t = stack;
        else if (!isRaise) t = s.v * pot;
        else if (s.kind === 'mult') t = s.v * maxTo;
        else t = maxTo + s.v * (pot + facing);
        t = Math.round(t * 100) / 100;
        if (t >= stack * 0.995) t = stack;
        if (t <= maxTo || (isRaise && t < maxTo + facing && t < stack)) continue;
        res.add(t);
      }
      return [...res].sort((x, y) => x - y);
    };
    const me = 1 << player;
    if (facing <= 1e-9) {
      add({ kind: 'check', amount: 0, label: 'Check' }, go(to, live, pending & ~me, raises));
      if (!allIn(player)) for (const amt of targets(sizes.bet, false)) {
        const nt: [number, number, number] = [...to] as [number, number, number]; nt[player] = amt;
        add({ kind: amt >= stack ? 'allin' : 'bet', amount: amt, label: amt >= stack ? `All-in ${fmt(amt)}` : `Bet ${fmt(amt)}` }, go(nt, live, others(live, player, nt), 0));
      }
    } else {
      add({ kind: 'fold', amount: 0, label: 'Fold' }, go(to, live & ~me, pending & ~me, raises));
      const ct: [number, number, number] = [...to] as [number, number, number]; ct[player] = Math.min(maxTo, stack);
      add({ kind: 'call', amount: ct[player], label: 'Call' }, go(ct, live, pending & ~me, raises));
      if (raises < this.cfg.raiseCap && maxTo < stack) for (const amt of targets(sizes.raise, true)) {
        const nt: [number, number, number] = [...to] as [number, number, number]; nt[player] = amt;
        add({ kind: amt >= stack ? 'allin' : 'raise', amount: amt, label: amt >= stack ? `All-in ${fmt(amt)}` : `Raise ${fmt(amt)}` }, go(nt, live, others(live, player, nt), raises + 1));
      }
    }
    this.actionNodeCount++;
    return { t: K.Action, player, actions, children, regrets: null, cumStrat: null, pot, invested, live };
  }

  /** Bytes for regrets + cumulative strategy, plus the triple tables. */
  memoryEstimate(): number {
    let bytes = this.triples * 12 * 1.5;
    const walk = (n: Node) => { if (n.t !== K.Action) return; bytes += 8 * n.actions.length * this.hands[n.player].length; n.children.forEach(walk); };
    walk(this.root);
    return bytes;
  }

  private allocate() {
    const walk = (n: Node) => {
      if (n.t !== K.Action) return;
      const sz = n.actions.length * this.hands[n.player].length;
      n.regrets = new Float32Array(sz); n.cumStrat = new Float32Array(sz);
      n.children.forEach(walk);
    };
    walk(this.root);
    this.allocated = true;
  }

  // ------------------------------------------------------------- utilities
  private winnersFor(live: number): Uint8Array {
    let w = this.winners.get(live);
    if (w) return w;
    const n = this.triples, [a0, a1, a2] = this.tri, s = this.strength;
    w = new Uint8Array(n);
    for (let t = 0; t < n; t++) {
      const st = [s[0][a0[t]], s[1][a1[t]], s[2][a2[t]]];
      let best = -Infinity;
      for (let q = 0; q < 3; q++) if (live & (1 << q) && st[q] > best) best = st[q];
      let m = 0;
      for (let q = 0; q < 3; q++) if (live & (1 << q) && st[q] === best) m |= 1 << q;
      w[t] = m;
    }
    this.winners.set(live, w);
    return w;
  }

  /**
   * Counterfactual value of player p's hands at a terminal: Σ over compatible triples of the two
   * opponents' reach × p's net chips (share of the pot if p wins − p's investment).
   */
  private terminalValues(node: TerminalNode, p: number, reach: Float32Array[], out: Float32Array) {
    const [a0, a1, a2] = this.tri, idx = [a0, a1, a2];
    const o1 = (p + 1) % 3, o2 = (p + 2) % 3;
    const ap = idx[p], ao1 = idx[o1], ao2 = idx[o2], r1 = reach[o1], r2 = reach[o2];
    const inv = node.invested[p], pot = node.pot, n = this.triples;
    if (popcount(node.live) === 1) {
      const u = node.live & (1 << p) ? pot - inv : -inv;
      for (let t = 0; t < n; t++) out[ap[t]] += r1[ao1[t]] * r2[ao2[t]] * u;
      return;
    }
    if (!(node.live & (1 << p))) {
      for (let t = 0; t < n; t++) out[ap[t]] -= r1[ao1[t]] * r2[ao2[t]] * inv;
      return;
    }
    const w = this.winnersFor(node.live), bit = 1 << p;
    const share = [0, pot, pot / 2, pot / 3];
    for (let t = 0; t < n; t++) {
      const m = w[t];
      const u = (m & bit ? share[popcount(m)] : 0) - inv;
      out[ap[t]] += r1[ao1[t]] * r2[ao2[t]] * u;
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
  private cfr(node: Node, p: number, reach: Float32Array[], df: { pos: number; neg: number; strat: number }): Float32Array {
    const out = new Float32Array(this.hands[p].length);
    if (node.t === K.Terminal) { this.terminalValues(node, p, reach, out); return out; }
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
    const [a0, a1, a2] = this.tri;
    let s = 0;
    for (let t = 0; t < this.triples; t++) s += this.w0[0][a0[t]] * this.w0[1][a1[t]] * this.w0[2][a2[t]];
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
    let reach = this.w0.map((w) => Float32Array.from(w));
    for (const a of path) {
      if (node.t !== K.Action) throw new Error('Path goes past a terminal');
      const q = node.player, n = this.hands[q].length, strat = this.averageStrategy(node);
      const cr = new Float32Array(n);
      for (let h = 0; h < n; h++) cr[h] = reach[q][h] * strat[a * n + h];
      reach = reach.slice(); reach[q] = cr;
      node = node.children[a];
    }
    return { node, reach, strategy: node.t === K.Action ? this.averageStrategy(node) : null };
  }

  /** Expected net chips of each action for the acting player's hands (NaN where the hand can't be held). */
  actionEVs(path: number[]): Float32Array[] {
    const { node, reach } = this.nodeInfo(path);
    if (node.t !== K.Action) throw new Error('Not an action node');
    const p = node.player;
    // normaliser: opponents' compatible reach for each hand
    const norm = new Float32Array(this.hands[p].length);
    this.terminalValues({ t: K.Terminal, live: 1 << p, invested: [0, 0, 0], pot: 1 }, p, reach, norm);
    return node.children.map((c) => {
      const v = this.evalPass(c, p, reach, false);
      for (let h = 0; h < v.length; h++) v[h] = norm[h] > 1e-12 ? v[h] / norm[h] : NaN;
      return v;
    });
  }

  nodeKind(node: Node): 'action' | 'terminal' { return node.t === K.Action ? 'action' : 'terminal'; }
}
