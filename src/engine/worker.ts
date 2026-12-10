/// <reference lib="webworker" />
import { PostflopSolver, type SolverConfig } from './solver';
import { MultiwaySolver, type MultiwayConfig } from './multiway';
import { computeEquity } from './equity';
import { solvePushFold, type PFConfig } from './pushfold';
import type { Range } from './range';

export type WorkerRequest =
  | { id: number; type: 'build'; config: SolverConfig; maxBytes: number }
  | { id: number; type: 'build3'; config: MultiwayConfig; maxBytes: number }
  | { id: number; type: 'solve'; maxIter: number; targetPct: number }
  | { id: number; type: 'stop' }
  | { id: number; type: 'node'; path: number[] }
  | { id: number; type: 'actionEVs'; path: number[] }
  | { id: number; type: 'equity'; ranges: Range[]; board: number[]; dead: number[]; samples?: number }
  | { id: number; type: 'pushfold'; config: PFConfig };

/** A node of a 3-way tree (issue #4): per-player arrays of length 3, `live` = bitmask of players still in. */
export interface MultiNodeView {
  players: 3;
  kind: 'action' | 'terminal' | 'chance';
  /** Chance nodes: river cards that can be dealt. */
  cards: number[];
  player: number;
  actions: { kind: string; amount: number; label: string }[];
  board: number[];
  pot: number;
  invested: number[];
  live: number;
  hands: Int32Array[];
  reach: Float32Array[];
  strategy: Float32Array | null;
}

export interface NodeView {
  kind: 'action' | 'chance' | 'fold' | 'showdown';
  player: number;
  actions: { kind: string; amount: number; label: string }[];
  cards: number[];
  board: number[];
  pot: number;
  invested: [number, number];
  hands: [Int32Array, Int32Array];
  reach: [Float32Array, Float32Array];
  ev: [Float32Array, Float32Array];
  strategy: Float32Array | null;
}

let solver: PostflopSolver | null = null;
/** The 3-way solver, when the last build was a 3-way tree. */
let multi: MultiwaySolver | null = null;
let stopFlag = false;
const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    switch (req.type) {
      case 'build3': {
        solver = null; multi = null;
        const m = new MultiwaySolver(req.config);
        const bytes = m.memoryEstimate();
        if (bytes > req.maxBytes) {
          post({ id: req.id, error: `3-way tree needs ~${(bytes / 1e6).toFixed(0)} MB (limit ${(req.maxBytes / 1e6).toFixed(0)} MB). Narrow the ranges or use fewer sizes.` });
          return;
        }
        multi = m;
        post({ id: req.id, result: { bytes, actionNodes: m.actionNodeCount, hands: m.hands.map((x) => x.length), triples: m.triples } });
        return;
      }
      case 'build': {
        solver = null; multi = null;
        const s = new PostflopSolver(req.config);
        const bytes = s.memoryEstimate();
        if (bytes > req.maxBytes) {
          post({ id: req.id, error: `Tree needs ~${(bytes / 1e6).toFixed(0)} MB (limit ${(req.maxBytes / 1e6).toFixed(0)} MB). Use fewer bet sizes, a lower raise cap, narrower ranges, or start on a later street.` });
          return;
        }
        s.allocate();
        solver = s;
        post({ id: req.id, result: { bytes, actionNodes: s.actionNodeCount, hands: [s.hands[0].length, s.hands[1].length] } });
        return;
      }
      case 'solve': {
        if (multi) {
          stopFlag = false;
          const t0 = Date.now();
          let last = null;
          for (let done = 0; done < req.maxIter && !stopFlag;) {
            const n = Math.min(10, req.maxIter - done);
            for (let i = 0; i < n; i++) multi.step();
            done += n;
            const ex = multi.exploitability();
            last = { iteration: multi.iterations, exploitability: Math.max(...ex), perPlayer: ex, exploitabilityPct: (100 * Math.max(...ex)) / multi.cfg.startingPot, ms: Date.now() - t0 };
            post({ id: req.id, progress: last });
            if (last.exploitabilityPct <= req.targetPct) break;
            await new Promise((r) => setTimeout(r, 0));
          }
          post({ id: req.id, result: last });
          return;
        }
        if (!solver) throw new Error('Build a tree first');
        stopFlag = false;
        const t0 = Date.now();
        let last = null;
        const chunk = 10;
        for (let done = 0; done < req.maxIter && !stopFlag;) {
          const n = Math.min(chunk, req.maxIter - done);
          for (let i = 0; i < n; i++) solver.step();
          done += n;
          const ex = solver.exploitability();
          last = { iteration: solver.iterations, exploitability: ex, exploitabilityPct: (100 * ex) / solver.cfg.startingPot, ms: Date.now() - t0 };
          post({ id: req.id, progress: last });
          if (last.exploitabilityPct <= req.targetPct) break;
          await new Promise((r) => setTimeout(r, 0)); // let 'stop' messages through
        }
        post({ id: req.id, result: last });
        return;
      }
      case 'stop':
        stopFlag = true;
        post({ id: req.id, result: true });
        return;
      case 'node': {
        if (multi) {
          const info = multi.nodeInfo(req.path);
          const n = info.node as unknown as { player?: number; actions?: { kind: string; amount: number; label: string }[]; cards?: number[]; pot: number; invested: number[]; live: number };
          const view: MultiNodeView = {
            players: 3, kind: multi.nodeKind(info.node), player: n.player ?? -1, actions: n.actions ? n.actions.map((a) => ({ ...a })) : [], cards: n.cards ? [...n.cards] : [],
            board: info.board, pot: n.pot, invested: [...n.invested], live: n.live, hands: multi.hands.slice(), reach: info.reach, strategy: info.strategy,
          };
          post({ id: req.id, result: view });
          return;
        }
        if (!solver) throw new Error('No solved tree');
        const info = solver.nodeInfo(req.path);
        const n = info.node as any;
        const view: NodeView = {
          kind: solver.nodeKind(info.node), player: n.player ?? -1,
          actions: n.actions ? n.actions.map((a: any) => ({ ...a })) : [],
          cards: n.cards ?? [], board: n.board, pot: n.pot, invested: [...n.invested] as [number, number],
          hands: [solver.hands[0], solver.hands[1]], reach: info.reach, ev: info.ev as [Float32Array, Float32Array],
          strategy: info.strategy,
        };
        post({ id: req.id, result: view });
        return;
      }
      case 'actionEVs': {
        if (multi) { post({ id: req.id, result: multi.actionEVs(req.path) }); return; }
        if (!solver) throw new Error('No solved tree');
        post({ id: req.id, result: solver.actionEVs(req.path) });
        return;
      }
      case 'pushfold': {
        post({ id: req.id, result: solvePushFold(req.config) });
        return;
      }
      case 'equity': {
        post({ id: req.id, result: computeEquity(req.ranges, req.board, req.dead, req.samples) });
        return;
      }
    }
  } catch (err) {
    post({ id: req.id, error: (err as Error).message ?? String(err) });
  }
};
