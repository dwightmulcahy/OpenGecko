// Background turn-variation solver (issue #22). One turn solve at a time in its own worker, only
// while the page is visible and no foreground solve runs; results are cached by family in IndexedDB.
import { cfg as lcfg } from '../learning/config';
import { configHash, familyKey, postflopFamily } from '../learning/capture';
import { addWithCap, planRiver3Jobs, planTurnJobs, sizeOf, type CachedDecision, type River3Job, type TurnJob } from '../learning/varcache';
import { boardForTexture } from '../learning/variation';
import { learningLog } from '../learning/log';
import { MULTIWAY_PRESETS, SPOT_PRESETS, multiwayConfig, presetConfig } from '../data/spots';
import { cardsToString } from '../engine/cards';
import type { MultiNodeView, NodeView } from '../engine/worker';
import { backgroundClient } from './client';
import { getLearningProfile } from './learningStore';
import { session } from './session';
import { variationStore } from './varStore';

let timer = 0, running: string | null = null, stopped = false;
const inFlight = new Set<string>();
/** Families whose last attempt failed or didn't converge: retried after a cool-down. */
const failedAt = new Map<string, number>();
const RETRY_MS = 30 * 60_000;

const TURN_PRESET = () => SPOT_PRESETS().find((p) => p.name.startsWith('Turn'))!;

/** Snapshots the root decision and every decision one action later on the same street. */
async function snapshot(job: TurnJob, cfg: ReturnType<typeof presetConfig>, positions: [string, string], expl: number, now: number): Promise<CachedDecision[]> {
  const hash = configHash({ board: cfg.board, pot: cfg.startingPot, stack: cfg.effectiveStack, sizes: cfg.sizes });
  const node = (path: number[]) => backgroundClient.request<NodeView>({ type: 'node', path });
  const out: CachedDecision[] = [];
  const take = async (path: number[], line: string[]) => {
    const v = await node(path);
    if (v.kind !== 'action' || !v.strategy) return null;
    const evs = await backgroundClient.request<Float32Array[]>({ type: 'actionEVs', path });
    const fam = familyKey('postflop', postflopFamily('turn', positions[v.player], line, v.board));
    const e: CachedDecision = { key: `${hash}:${path.join('.')}`, configHash: hash, familyKey: fam, texture: job.texture, board: [...v.board], path, line, positions,
      config: cfg, exploitabilityPct: expl, view: v, evs, bytes: 0, createdAt: now, lastUsed: now, uses: 0 };
    e.bytes = sizeOf(e);
    out.push(e);
    return v;
  };
  const root = await take([], []);
  if (root) for (let a = 0; a < root.actions.length; a++) {
    const child = await node([a]);
    // only decisions still on the turn (a chance node means the river comes next)
    if (child.kind === 'action') await take([a], [`${positions[root.player]} ${root.actions[a].label}`]);
  }
  return out;
}

async function runJob(job: TurnJob) {
  const preset = TURN_PRESET();
  const board = boardForTexture(job.texture, 4, Math.random);
  if (!board) { failedAt.set(job.familyKey, Date.now()); learningLog.emit('bg.skip', { family: job.familyKey, reason: 'no board with that texture' }); return; }
  const cfg = presetConfig(preset, cardsToString(board));
  const v = lcfg().variation;
  running = job.familyKey; inFlight.add(job.familyKey);
  const t0 = performance.now();
  learningLog.emit('bg.start', { family: job.familyKey, board: cardsToString(board) });
  try {
    await backgroundClient.request({ type: 'build', config: cfg, maxBytes: 1e9 });
    const res = await backgroundClient.request<{ exploitabilityPct: number }>({ type: 'solve', maxIter: v.bgIterations, targetPct: v.bgTargetPct });
    if (stopped) return;
    // an unconverged solve would grade as unscorable: don't cache it
    if (res.exploitabilityPct > lcfg().grading.maxExploitability * 100) { failedAt.set(job.familyKey, Date.now()); learningLog.emit('bg.skip', { family: job.familyKey, reason: `exploitability ${res.exploitabilityPct.toFixed(2)}%` }); return; }
    const entries = await snapshot(job, cfg, preset.positions, res.exploitabilityPct, Date.now());
    const evicted = await addWithCap(variationStore(), entries, v.cacheBytes);
    learningLog.emit('bg.done', { family: job.familyKey, decisions: entries.length, families: [...new Set(entries.map((e) => e.familyKey))], evicted: evicted.length, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    failedAt.set(job.familyKey, Date.now());
    learningLog.emit('bg.error', { family: job.familyKey, error: (e as Error).message });
  } finally {
    backgroundClient.terminate(); // free the tree's memory
    running = null; inFlight.delete(job.familyKey);
  }
}

/** 3-way river (issue #50): solve a preset with the hero's seat on a new board of the family's texture, snapshot every decision. */
async function runJob3(job: River3Job) {
  const fits = MULTIWAY_PRESETS().map((p, i) => [p, i] as const).filter(([p]) => (p.positions as string[]).includes(job.seat));
  const [preset, pi] = fits[Math.floor(Math.random() * fits.length)] ?? [];
  const board = preset && boardForTexture(job.texture, 5, Math.random);
  if (!preset || !board) { failedAt.set(job.familyKey, Date.now()); learningLog.emit('bg.skip', { family: job.familyKey, reason: preset ? 'no board with that texture' : 'no 3-way preset with that seat' }); return; }
  const cfg = multiwayConfig(preset, cardsToString(board));
  const v = lcfg().variation;
  running = job.familyKey; inFlight.add(job.familyKey);
  const t0 = performance.now();
  learningLog.emit('bg.start', { family: job.familyKey, board: cardsToString(board) });
  try {
    await backgroundClient.request({ type: 'build3', config: cfg, maxBytes: 1e9 });
    const res = await backgroundClient.request<{ exploitabilityPct: number }>({ type: 'solve', maxIter: v.bgIterations, targetPct: v.bgTargetPct });
    if (stopped) return;
    if (res.exploitabilityPct > lcfg().grading.maxExploitability * 100) { failedAt.set(job.familyKey, Date.now()); learningLog.emit('bg.skip', { family: job.familyKey, reason: `exploitability ${res.exploitabilityPct.toFixed(2)}%` }); return; }
    const hash = configHash({ board: cfg.board, pot: cfg.startingPot, stack: cfg.effectiveStack, preset: preset.name });
    const now = Date.now(), entries: CachedDecision[] = [];
    // every decision in the tree (a river tree has a few dozen nodes)
    const walk = async (path: number[], line: string[]): Promise<void> => {
      const nv = await backgroundClient.request<MultiNodeView>({ type: 'node', path });
      if (nv.kind !== 'action' || !nv.strategy) return;
      const evs = await backgroundClient.request<Float32Array[]>({ type: 'actionEVs', path });
      const fam = familyKey('postflop', [...postflopFamily('river', preset.positions[nv.player], line, nv.board), '3way']);
      const e: CachedDecision = { key: `${hash}:${path.join('.')}`, configHash: hash, familyKey: fam, texture: job.texture, board: [...nv.board], path, line, positions: [...preset.positions],
        players: 3, preset: pi, config: cfg, exploitabilityPct: res.exploitabilityPct, view: nv, evs, bytes: 0, createdAt: now, lastUsed: now, uses: 0 };
      e.bytes = sizeOf(e);
      entries.push(e);
      for (let a = 0; a < nv.actions.length; a++) await walk([...path, a], [...line, `${preset.positions[nv.player]} ${nv.actions[a].label}`]);
    };
    await walk([], []);
    const evicted = await addWithCap(variationStore(), entries, v.cacheBytes);
    learningLog.emit('bg.done', { family: job.familyKey, decisions: entries.length, families: [...new Set(entries.map((e) => e.familyKey))], evicted: evicted.length, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    failedAt.set(job.familyKey, Date.now());
    learningLog.emit('bg.error', { family: job.familyKey, error: (e as Error).message });
  } finally {
    backgroundClient.terminate();
    running = null; inFlight.delete(job.familyKey);
  }
}

async function tick() {
  if (running || stopped || session.busy || (typeof document !== 'undefined' && document.hidden)) return;
  const p = getLearningProfile();
  const now = Date.now(), hand = p.handClock ?? 0;
  const items = (p.schedule ?? []).map((it) => ({ familyKey: it.familyKey, due: it.dueHand !== null ? hand >= it.dueHand : (it.dueAt ?? 0) <= now }));
  const turn = items.some((it) => it.familyKey.startsWith('postflop:turn:')), three = items.some((it) => it.familyKey.endsWith(':3way'));
  if (!turn && !three) return;
  const cooling = new Set([...failedAt].filter(([, t]) => now - t < RETRY_MS).map(([f]) => f));
  const cached = await variationStore().families(), skip = new Set([...inFlight, ...cooling]), max = lcfg().variation.bgQueue;
  const jobs = planTurnJobs(items, cached, skip, max), jobs3 = planRiver3Jobs(items, cached, skip, max);
  // due work first; turn before 3-way when both are equally urgent
  const dueOf = (f: string) => items.some((it) => it.familyKey === f && it.due);
  if (jobs.length && (dueOf(jobs[0].familyKey) || !jobs3.length || !dueOf(jobs3[0].familyKey))) void runJob(jobs[0]);
  else if (jobs3.length) void runJob3(jobs3[0]);
}

/** Starts the idle loop (idempotent). Foreground solves stop a running background solve. */
export function startBackgroundSolver() {
  if (timer) return;
  stopped = false;
  timer = window.setInterval(() => void tick(), lcfg().variation.bgPollMs);
  session.busyListeners.add((busy) => { if (busy && running) { backgroundClient.terminate(); learningLog.emit('bg.paused', { family: running }); } });
}
export const backgroundStatus = () => ({ running, queued: inFlight.size });
