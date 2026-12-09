import type { SolverConfig } from '../engine/solver';

/** Shared state about the tree currently loaded in the solver worker. */
export const session = {
  solved: false,
  config: null as SolverConfig | null,
  exploitabilityPct: NaN,
  listeners: new Set<() => void>(),
  set(solved: boolean, config: SolverConfig | null, expl = NaN) {
    this.solved = solved; this.config = config; this.exploitabilityPct = expl;
    this.listeners.forEach((f) => f());
  },
};

export function actionColor(kind: string, idx: number, actions: { kind: string }[]): string {
  if (kind === 'fold') return '#3b82f6';
  if (kind === 'check' || kind === 'call') return '#30a46c';
  if (kind === 'allin') return '#7c3aed';
  const aggressive = actions.filter((a) => a.kind === 'bet' || a.kind === 'raise');
  const i = aggressive.indexOf(actions[idx]);
  const shades = ['#f4a3a3', '#ec6b6b', '#e5484d', '#b42318', '#7f1d1d'];
  const offset = Math.max(0, shades.length - aggressive.length - 1);
  return shades[Math.min(shades.length - 1, offset + i)];
}

export const STREET = (n: number) => (n === 3 ? 'Flop' : n === 4 ? 'Turn' : 'River');
export const PLAYER = (p: number) => (p === 0 ? 'OOP' : 'IP');
