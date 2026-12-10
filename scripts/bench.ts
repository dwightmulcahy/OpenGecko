import { parseCards } from '../src/engine/cards';
import { parseRange } from '../src/engine/range';
import { PostflopSolver, parseSizes } from '../src/engine/solver';
import { MultiwaySolver } from '../src/engine/multiway';
const oop = '22-99,A2s-ATs,K2s-KTs,Q5s+,J7s+,T7s+,96s+,85s+,75s+,64s+,53s+,43s,A2o-AJo,K8o-KJo,Q9o+,J9o+,T9o,98o';
const ip = '22+,A2s+,K2s+,Q2s+,J4s+,T5s+,95s+,85s+,74s+,63s+,53s+,43s,A2o+,K7o+,Q8o+,J8o+,T8o+,97o+,87o';
const mk = (b: string, bet: string) => {
  const s = { bet: parseSizes(bet, false), raise: parseSizes('3x', true) };
  return new PostflopSolver({ board: parseCards(b), ranges: [parseRange(oop), parseRange(ip)], startingPot: 55, effectiveStack: 975,
    sizes: { flop: [s, s], turn: [s, s], river: [s, s] }, raiseCap: 1, allInThreshold: 0.1 });
};
for (const [b, bet] of [['Ks9d5c3h2s', '33,75,a'], ['Ks9d5c3h', '33,75'], ['Ks9d5c', '33']] as const) {
  let t = Date.now();
  const s = mk(b, bet);
  console.log(b, 'nodes', s.actionNodeCount, 'mem MB', (s.memoryEstimate() / 1e6).toFixed(0), 'build ms', Date.now() - t);
  if (s.memoryEstimate() > 3e9) continue;
  t = Date.now();
  const r = s.solve(b.length > 8 ? 300 : 60, 0.5, (p) => console.log('  it', p.iteration, 'expl%', p.exploitabilityPct.toFixed(3), 'ms', p.ms));
}

// 3-way river (issue #4): SB, BB, BTN in action order after BTN open + SB call + BB call
{
  const s3 = { bet: parseSizes('50', false), raise: parseSizes('3x', true) };
  const ranges = ['88-55,A5s-A3s,KTs,QTs,JTs,T9s,98s,87s', '99-66,A9s-A6s,K9s,Q9s,J9s,T8s,97s,76s', 'TT-77,AJs-ATs,KQs,KJs,QJs,AJo,KQo'] as const;
  let t = Date.now();
  const m = new MultiwaySolver({ board: parseCards('Ks9d5c3h2s'), ranges: ranges.map((r) => parseRange(r)) as never, startingPot: 7.5, effectiveStack: 97.5,
    sizes: [s3, s3, s3], raiseCap: 1 });
  console.log('3-way river', 'combos', m.hands.map((x) => x.length).join('/'), 'triples', m.triples, 'nodes', m.actionNodeCount, 'mem MB', (m.memoryEstimate() / 1e6).toFixed(1), 'build ms', Date.now() - t);
  t = Date.now();
  const r = m.solve(300, 0.5, (p) => console.log('  it', p.iteration, 'expl% (max player)', p.exploitabilityPct.toFixed(3), 'ms', p.ms), 50);
  console.log('3-way done', r.iteration, 'iterations', r.ms, 'ms; per player', r.exploitability.map((x) => x.toFixed(3)).join(' / '));
}
