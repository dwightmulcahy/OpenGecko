// Push/fold (ICM) drill helpers: tournament presets, scenarios, table frames and explanations.
import { CLASS_COMBOS } from '../engine/cards';
import { PF_NODE_INFO, PF_NODES, rangeShare, type PFNode, type PFResult } from '../engine/pushfold';
import type { Seat, TableState } from './table';

export interface PFPreset { id: string; name: string; short: string; payouts: number[]; note: string }
export const PF_PRESETS: PFPreset[] = [
  { id: 'sng', name: 'SNG final three · 50/30/20', short: 'SNG 50/30/20', payouts: [0.5, 0.3, 0.2], note: 'Third place still pays 20%, so busting costs a lot.' },
  { id: 'sat', name: 'Satellite · top 2 win a seat', short: 'Satellite', payouts: [0.5, 0.5, 0], note: 'First and second win the same seat: survival is everything.' },
  { id: 'wta', name: 'Winner takes all (chip EV)', short: 'Winner takes all', payouts: [1, 0, 0], note: 'With one prize, prize equity is proportional to chips: ICM equals chip EV.' },
];

export const PF_SEATS: Seat[] = ['BTN', 'SB', 'BB'];

export interface PFScenario { preset: PFPreset; stacks: [number, number, number]; node: PFNode }

export function randomScenario(presetId = ''): PFScenario {
  const preset = PF_PRESETS.find((p) => p.id === presetId) ?? PF_PRESETS[Math.floor(Math.random() * PF_PRESETS.length)];
  const st = () => 5 + Math.round(Math.random() * 20);
  const stacks: [number, number, number] = [st(), st(), st()];
  const node = PF_NODES[Math.floor(Math.random() * PF_NODES.length)];
  return { preset, stacks, node };
}

/**
 * A fresh scenario in a push/fold family "pushfold:<preset>:<node>:<stack band>" (see learning/capture):
 * same preset and node, new stacks with the hero's stack in the same band.
 */
export function scenarioForFamily(family: string): PFScenario | null {
  const [, presetId, node, band] = family.split(':');
  const preset = PF_PRESETS.find((p) => p.id === presetId);
  if (!preset || !PF_NODES.includes(node as PFNode)) return null;
  const range: Record<string, [number, number]> = { s: [5, 7], m: [8, 12], l: [13, 18], x: [19, 25] };
  const [lo, hi] = range[band] ?? [5, 25];
  const st = () => 5 + Math.round(Math.random() * 20);
  const stacks: [number, number, number] = [st(), st(), st()];
  stacks[PF_NODE_INFO[node as PFNode].hero] = lo + Math.round(Math.random() * (hi - lo));
  return { preset, stacks, node: node as PFNode };
}

/** Pick a class to drill: half the time one where ICM and chip EV disagree or the strategy mixes. */
export function pickClass(icmS: Float32Array, chipS: Float32Array): number {
  const interesting: number[] = [];
  for (let i = 0; i < 169; i++) if (Math.abs(icmS[i] - chipS[i]) > 0.5 || (icmS[i] > 0.1 && icmS[i] < 0.9)) interesting.push(i);
  if (interesting.length && Math.random() < 0.5) return interesting[Math.floor(Math.random() * interesting.length)];
  let x = Math.random() * 1326;
  for (let i = 0; i < 169; i++) { x -= CLASS_COMBOS[i].length; if (x <= 0) return i; }
  return 168;
}

/** Table states: blinds posted, then the actions before hero's decision. */
export function pfFrames(sc: PFScenario, heroCards: number[]): { frames: TableState[]; final: TableState } {
  const [btn, sb, bb] = sc.stacks;
  const hero = PF_SEATS[PF_NODE_INFO[sc.node].hero];
  const seats: TableState['seats'] = { UTG: { status: 'empty', stack: 0 }, HJ: { status: 'empty', stack: 0 }, CO: { status: 'empty', stack: 0 } };
  const sbPost = Math.min(0.5, sb), bbPost = Math.min(1, bb);
  const st = (s: Seat): TableState['seats'][Seat] => (s === hero ? { status: 'hero', stack: 0 } : { status: 'waiting', stack: 0 });
  seats.BTN = { ...st('BTN')!, stack: btn };
  seats.SB = { ...st('SB')!, stack: sb - sbPost, bet: sbPost };
  seats.BB = { ...st('BB')!, stack: bb - bbPost, bet: bbPost };
  const frames: TableState[] = [];
  const snap = (toAct: Seat, justActed?: Seat) => frames.push({ hero, seats: structuredClone(seats), pot: 0, board: [], heroCards, toAct, justActed });
  snap('BTN');
  const shove = (s: Seat, stack: number) => { seats[s] = { status: s === hero ? 'hero' : 'villain', stack: 0, bet: stack, action: `All-in ${stack}` }; };
  const fold = (s: Seat) => { seats[s] = { ...seats[s]!, status: 'folded' }; };
  switch (sc.node) {
    case 'btnPush': break;
    case 'sbCallVsBtn': shove('BTN', btn); snap('SB', 'BTN'); break;
    case 'bbCallVsBtn': shove('BTN', btn); snap('SB', 'BTN'); fold('SB'); snap('BB', 'SB'); break;
    case 'sbPush': fold('BTN'); snap('SB', 'BTN'); break;
    case 'bbCallVsSb': fold('BTN'); snap('SB', 'BTN'); shove('SB', sb); snap('BB', 'SB'); break;
    case 'bbOvercall': {
      shove('BTN', btn); snap('SB', 'BTN');
      const call = Math.min(sb, btn);
      seats.SB = { status: 'villain', stack: sb - call, bet: call, action: call >= sb ? `All-in ${call}` : `Call ${call}` };
      snap('BB', 'SB');
      break;
    }
  }
  const final = { ...frames[frames.length - 1], toAct: hero, justActed: undefined };
  return { frames, final };
}

const p0 = (x: number) => `${Math.round(x * 100)}%`;

export function explainPushFold(sc: PFScenario, cls: string, icmR: PFResult, chipR: PFResult, classIdx: number, equityVsRange: number | null): string[] {
  const info = PF_NODE_INFO[sc.node];
  const [base, third] = info.act === 'Push' ? ['shove', 'shoves'] : ['call', 'calls'];
  const out: string[] = [];
  out.push(`${sc.preset.name}: stacks BTN ${sc.stacks[0]} · SB ${sc.stacks[1]} · BB ${sc.stacks[2]} bb. ${sc.preset.note}`);
  const i = icmR.strategy[sc.node][classIdx], c = chipR.strategy[sc.node][classIdx];
  out.push(`${cls}: ICM ${third} ${p0(i)} of the time; chip EV would ${base} ${p0(c)}.`);
  const reqI = icmR.required[sc.node], reqC = chipR.required[sc.node];
  if (reqI !== undefined && reqC !== undefined) {
    out.push(`Calling needs ${p0(reqI)} equity under ICM versus ${p0(reqC)} in chip EV: a risk premium of ${Math.round((reqI - reqC) * 100)} points.` +
      (equityVsRange !== null ? ` ${cls} has ${p0(equityVsRange)} against the shoving range.` : ''));
  }
  out.push(`Whole range: ICM ${third} ${p0(rangeShare(icmR.strategy[sc.node]))} of hands here, chip EV ${p0(rangeShare(chipR.strategy[sc.node]))}.`);
  return out;
}
