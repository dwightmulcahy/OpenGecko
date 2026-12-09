// Deterministic concept tagger (issue #17): SpotFeatures + solver output → concept tags with evidence.
// Rules are documented in docs/learning/concepts.md; bump TAGGER_VERSION whenever one changes.
import { CONCEPT_ORDER } from './concepts';
import { cfg as conf, type TaggerConfig } from './config';
import type { ActionRecord, ConceptTag, DecisionRecord } from './types';

export const TAGGER_VERSION = 1;

const AGG = new Set(['bet', 'raise', 'allin']);
const pctS = (x: number) => `${Math.round(x * 100)}%`;
const sumFreq = (as: ActionRecord[], pred: (a: ActionRecord) => boolean) => as.reduce((s, a) => s + (pred(a) ? a.freq ?? 0 : 0), 0);

/** Whether a decision has enough solver data to grade and tag. */
export const isScorable = (d: Pick<DecisionRecord, 'actions' | 'chosen'>) =>
  d.chosen >= 0 && d.chosen < d.actions.length && d.actions.some((a) => a.freq !== null);

interface Ctx {
  d: DecisionRecord; cfg: TaggerConfig; a: ActionRecord; miss: boolean;
  folded: boolean; aggressive: boolean; passive: boolean;
  solverFold: number; solverAgg: number; solverCont: number;
}

/**
 * Tags a decision. Correct answers are tagged too (with lower weights) so mastery measures
 * concept skill, not only error counts. Keeps the top `maxTags` tags of weight ≥ `minWeight`;
 * the heaviest is marked primary.
 */
export function tagDecision(d: DecisionRecord, cfg: TaggerConfig = conf().tagger): ConceptTag[] {
  if (!isScorable(d)) return [];
  const a = d.actions[d.chosen];
  const maxFreq = Math.max(...d.actions.map((x) => x.freq ?? 0));
  const chosenFreq = a.freq ?? 0;
  const miss = d.evLossNorm !== null && !d.evApprox ? d.evLossNorm > cfg.missLoss && chosenFreq < 0.5 : chosenFreq < 0.15 && chosenFreq < maxFreq;
  const ctx: Ctx = {
    d, cfg, a, miss,
    folded: a.kind === 'fold', aggressive: AGG.has(a.kind), passive: a.kind === 'check' || a.kind === 'call' || a.kind === 'fold',
    solverFold: sumFreq(d.actions, (x) => x.kind === 'fold'),
    solverAgg: sumFreq(d.actions, (x) => AGG.has(x.kind)),
    solverCont: sumFreq(d.actions, (x) => x.kind !== 'fold'),
  };
  const out: ConceptTag[] = [];
  const add = (id: string, weight: number, evidence: string) => {
    const w = Math.min(1, Math.max(0, +weight.toFixed(3)));
    const prev = out.find((t) => t.id === id);
    if (prev) { if (w > prev.weight) { prev.weight = w; prev.evidence = evidence; } return; }
    out.push({ id, weight: w, evidence });
  };
  if (d.scenario.kind === 'preflop') preflopRules(ctx, add);
  else if (d.scenario.kind === 'pushfold') pushfoldRules(ctx, add);
  else postflopRules(ctx, add);
  if (!out.some((t) => t.weight >= cfg.minWeight)) add(...fallback(ctx));
  return finalize(out, cfg);
}

type Add = (id: string, weight: number, evidence: string) => void;

function preflopRules({ d, a, miss }: Ctx, add: Add) {
  const id = d.spot.spotId ?? '';
  const hero = d.spot.heroPos, cls = d.spot.handClass;
  const best = d.actions.reduce((b, x, i) => ((x.freq ?? 0) > (d.actions[b].freq ?? 0) ? i : b), 0);
  const solverPlay = d.actions[best];
  const chart = `chart: ${d.actions.map((x) => `${x.label} ${pctS(x.freq ?? 0)}`).join(', ')}`;
  if (id.startsWith('rfi-')) {
    add('pf.open_range', miss ? 0.9 : 0.6, `${cls} from ${hero}: ${chart}`);
    add('pf.position', miss ? 0.45 : 0.3, `${hero} opening range width`);
  } else if (/-vs-/.test(id)) {
    if (hero === 'BB' || hero === 'SB') add('pf.blind_defense', miss ? 0.8 : 0.55, `${cls} in the ${hero} vs a ${d.spot.villainPos} open: ${chart}`);
    // which action carried the decision: what you did if you missed, otherwise the solver's play
    const pivot = miss ? [a, solverPlay] : [solverPlay];
    if (pivot.some((x) => x.kind === 'raise')) add('pf.3bet', miss ? 0.85 : 0.5, `${cls}: you chose ${a.label}; ${chart}`);
    if (pivot.some((x) => x.kind === 'call')) add('pf.call_vs_open', miss ? 0.8 : 0.5, `${cls}: you chose ${a.label}; ${chart}`);
    if (miss && pivot.every((x) => x.kind === 'fold')) add('pf.call_vs_open', 0.6, `${cls}: folded vs ${chart}`);
  }
  const blocker = d.spot.comboVsClass ? Math.max(...d.spot.comboVsClass.map(Math.abs)) : 0;
  add('pf.hand_selection', miss ? 0.4 : 0.3, blocker >= 0.25 ? `${cls}: suits change this combo's play by ${pctS(blocker)}` : `${cls} playability`);
}

function pushfoldRules({ d, cfg, a, miss }: Ctx, add: Add) {
  const icm = d.spot.icm;
  if (!icm) return;
  const node = icm.node, cls = d.spot.handClass;
  const gap = icm.icmFreq - icm.chipFreq;
  const disagree = Math.abs(gap) >= cfg.icmGap;
  const ev = `${cls}: ICM ${d.actions[1].label.toLowerCase()} ${pctS(icm.icmFreq)}, chip EV ${pctS(icm.chipFreq)}`;
  const base = miss ? 0.85 : 0.55;
  if (node === 'bbOvercall') add('icm.overcall', miss ? 0.9 : 0.6, ev);
  else if (/Push$/.test(node)) add('icm.push', disagree ? Math.max(base, 0.8) : base, ev);
  else add('icm.call', disagree ? Math.max(base, 0.8) : base, ev);
  const rp = icm.riskPremium;
  if (rp != null && rp >= cfg.riskPremium && (disagree || miss)) {
    add('icm.risk_premium', miss && a.kind !== 'fold' ? 0.85 : 0.6, `risk premium ${pctS(rp)}: ICM needs that much more equity than chip EV to call`);
  } else if (disagree && miss) {
    add('icm.risk_premium', 0.5, `${ev}: the prize structure, not the chips, decides this hand`);
  }
}

function postflopRules(ctx: Ctx, add: Add) {
  const { d, cfg, a, miss, folded, aggressive, solverFold, solverAgg, solverCont } = ctx;
  const s = d.spot, eq = s.heroEquity;
  const facing = s.facingBb > 0;
  const eqTxt = eq === null ? '' : `your equity ${pctS(eq)}`;
  if (facing) {
    const odds = s.potOdds ?? 0;
    const oddsTxt = `${eqTxt ? eqTxt + ' vs ' : ''}${pctS(odds)} pot odds`;
    if (!aggressive) add('post.pot_odds', miss ? 0.65 : 0.45, `need ${pctS(odds)} equity to call${eqTxt ? '; ' + eqTxt : ''}`);
    if (!folded && solverFold >= cfg.solverPlay) {
      add('post.overcall', miss ? 0.9 : 0.4, `solver folds ${pctS(solverFold)}; ${oddsTxt}`);
      if (miss && eq !== null && eq >= odds) add('post.equity_realization', 0.6, `${eqTxt} beats ${pctS(odds)} pot odds, but the solver folds ${pctS(solverFold)}: that equity doesn't get realized`);
    }
    if (folded && solverCont >= cfg.solverPlay) add('post.overfold', miss ? 0.9 : 0.4, `solver continues ${pctS(solverCont)}; ${oddsTxt}`);
    if (folded && solverFold >= cfg.solverPlay && !miss) add('post.overcall', 0.5, `correct fold: solver folds ${pctS(solverFold)}`);
    if (!folded && solverCont >= cfg.solverPlay && !miss) add('post.overfold', 0.5, `correct continue: solver continues ${pctS(solverCont)}`);
  } else {
    const checked = a.kind === 'check';
    if (eq !== null && eq < cfg.bluffEquity) {
      const overbluff = aggressive && solverAgg < 1 - cfg.solverPlay, underbluff = checked && solverAgg >= cfg.solverPlay;
      if (miss && (overbluff || underbluff)) {
        add('post.bluff_select', 0.8, `${eqTxt}; you ${checked ? 'checked' : 'bet'}, the solver bets ${pctS(solverAgg)}`);
        add(overbluff ? 'post.overbluff' : 'post.underbluff', 0.7, `${eqTxt}; solver bets this combo ${pctS(solverAgg)}`);
      } else add('post.bluff_select', miss ? 0.6 : 0.45, `${eqTxt}; solver bets ${pctS(solverAgg)}`);
    }
    if (eq !== null && eq > cfg.valueEquity) {
      if (miss && checked && solverAgg >= cfg.solverPlay) add('post.value_bet', 0.85, `${eqTxt}; you checked, the solver bets ${pctS(solverAgg)}`);
      else if (miss && aggressive && solverAgg < 1 - cfg.solverPlay) add('post.value_bet', 0.7, `thin value: ${eqTxt} but the solver checks ${pctS(1 - solverAgg)}`);
      else add('post.value_bet', miss ? 0.6 : 0.45, `${eqTxt}; solver bets ${pctS(solverAgg)}`);
    }
    const aggressionSoFar = s.line.some((l) => /\b(Bet|Raise|All-in)\b/i.test(l.split(' ').slice(1).join(' ')) && !/^(Flop|Turn|River) /.test(l));
    if (s.street === 'flop' && !aggressionSoFar) add('post.cbet', miss ? 0.6 : 0.35, `flop checked to you; solver bets ${pctS(solverAgg)}`);
    if ((s.street === 'turn' || s.street === 'river') && miss) add('post.turn_river_aggr', 0.5, `${s.street}: you ${checked ? 'checked' : a.label.toLowerCase()}, solver bets ${pctS(solverAgg)}`);
  }
  // sizing: you were aggressive but the solver's aggression is on another size
  const aggs = d.actions.filter((x) => AGG.has(x.kind));
  if (aggressive && aggs.length > 1 && solverAgg > 0) {
    const top = aggs.reduce((b, x) => ((x.freq ?? 0) > (b.freq ?? 0) ? x : b));
    const share = (top.freq ?? 0) / solverAgg, mine = (a.freq ?? 0) / solverAgg;
    if (top !== a && share >= cfg.sizeShare && mine < 0.3) add('post.bet_sizing', miss ? 0.75 : 0.45, `solver puts ${pctS(share)} of its aggression on ${top.label}; you chose ${a.label}`);
    else if (top === a) add('post.bet_sizing', 0.3, `${a.label} is the solver's main size (${pctS(share)})`);
  }
  // blockers: this combo's play differs from the rest of its class (card removal), per the solve
  if (s.comboVsClass) {
    let bi = 0;
    s.comboVsClass.forEach((g, i) => { if (Math.abs(g) > Math.abs(s.comboVsClass![bi])) bi = i; });
    const g = s.comboVsClass[bi];
    if (Math.abs(g) >= cfg.blockerGap) {
      const towardChosen = (bi === d.chosen) === (g > 0);
      add('post.blockers', miss && !towardChosen ? 0.75 : 0.4 + Math.min(0.2, Math.abs(g) / 4),
        `this ${s.handClass} ${g > 0 ? 'plays' : 'avoids'} ${d.actions[bi].label} ${pctS(Math.abs(g))} ${g > 0 ? 'more' : 'less'} than other ${s.handClass} combos`);
    }
  }
  // range / nut advantage, only when the mistake goes the way the advantage explains
  const passiveMiss = miss && !aggressive && solverAgg >= 0.5, aggroMiss = miss && aggressive && solverAgg < 0.5;
  if (s.rangeEquity) {
    const gap = s.rangeEquity[0] - s.rangeEquity[1];
    if ((gap >= cfg.rangeGap && passiveMiss) || (gap <= -cfg.rangeGap && aggroMiss)) {
      add('post.range_adv', 0.6, `range equity ${pctS(s.rangeEquity[0])} vs ${pctS(s.rangeEquity[1])}: ${gap > 0 ? 'you' : 'they'} have the range advantage`);
    }
  }
  if (s.nutShare) {
    const gap = s.nutShare[0] - s.nutShare[1];
    if ((gap >= cfg.nutGap && passiveMiss) || (gap <= -cfg.nutGap && aggroMiss)) {
      add('post.nut_adv', 0.55, `nut share ${pctS(s.nutShare[0])} vs ${pctS(s.nutShare[1])}: ${gap > 0 ? 'you' : 'they'} hold more of the nuts`);
    }
  }
  if (miss && s.texture && (s.texture.monotone || s.texture.paired || s.texture.connected)) {
    add('post.board_texture', 0.35, `${[s.texture.monotone && 'monotone', s.texture.paired && 'paired', s.texture.connected && 'connected'].filter(Boolean).join(', ')} board`);
  }
  if (miss && s.spr !== null && s.spr <= cfg.lowSpr) add('post.spr', 0.4, `SPR ${s.spr.toFixed(1)}: stacks are committed`);
}

/** Every scorable decision gets at least one tag: the broad concept its spot type belongs to. */
function fallback({ d, a, solverAgg }: Ctx): [string, number, string] {
  const s = d.spot;
  if (d.scenario.kind === 'preflop') return ['pf.hand_selection', 0.3, `${s.handClass} playability`];
  if (d.scenario.kind === 'pushfold') return [s.icm?.node === 'bbOvercall' ? 'icm.overcall' : /Push$/.test(s.icm?.node ?? '') ? 'icm.push' : 'icm.call', 0.3, `${s.handClass} push/fold`];
  if (s.facingBb > 0) return ['post.pot_odds', 0.3, `facing ${s.facingBb} bb into ${s.potBb} bb; you chose ${a.label}`];
  if (s.street === 'flop') return ['post.cbet', 0.3, `flop: solver bets ${pctS(solverAgg)}`];
  return ['post.turn_river_aggr', 0.3, `${s.street}: solver bets ${pctS(solverAgg)}`];
}

function finalize(tags: ConceptTag[], cfg: TaggerConfig): ConceptTag[] {
  const kept = tags.filter((t) => t.weight >= cfg.minWeight)
    .sort((x, y) => y.weight - x.weight || (CONCEPT_ORDER.get(x.id)! - CONCEPT_ORDER.get(y.id)!))
    .slice(0, cfg.maxTags);
  if (kept.length) kept[0].primary = true;
  return kept;
}

/** Re-tags a record in place when its tags are missing or from an older tagger. */
export function retag(d: DecisionRecord, cfg?: TaggerConfig, force = false): boolean {
  if (d.scenario.kind === 'range' || d.scenario.kind === 'frequency') return false; // tagged by the drill
  if (!force && d.taggerVersion === TAGGER_VERSION) return false;
  d.concepts = tagDecision(d, cfg);
  d.taggerVersion = TAGGER_VERSION;
  return true;
}
