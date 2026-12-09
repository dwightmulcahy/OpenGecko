// Concept taxonomy v1 (issue #17). Ids are stable: stored decisions and mastery refer to them.
export const TAXONOMY_VERSION = 1;

export type ConceptGroup = 'preflop' | 'postflop' | 'tournament';
export interface Concept { id: string; name: string; group: ConceptGroup; streets: string[]; importance: number; description: string }

const PRE = ['preflop'], POST = ['flop', 'turn', 'river'];
const c = (id: string, name: string, group: ConceptGroup, streets: string[], importance: number, description: string): Concept =>
  ({ id, name, group, streets, importance, description });

export const CONCEPTS: Concept[] = [
  c('pf.open_range', 'Opening ranges', 'preflop', PRE, 0.9, 'Which hands to raise first in from each seat.'),
  c('pf.position', 'Position', 'preflop', PRE, 0.7, 'Ranges widen as you get closer to the button.'),
  c('pf.blind_defense', 'Blind defense', 'preflop', PRE, 0.8, 'Defending the blinds against opens with the right width.'),
  c('pf.3bet', '3-betting', 'preflop', PRE, 0.8, 'Which hands re-raise an open, for value and as bluffs.'),
  c('pf.4bet', '4-betting', 'preflop', PRE, 0.6, 'Responding to 3-bets (no drill spot yet).'),
  c('pf.call_vs_open', 'Calling opens', 'preflop', PRE, 0.7, 'Which hands flat an open instead of 3-betting or folding.'),
  c('pf.hand_selection', 'Hand selection', 'preflop', PRE, 0.5, 'Playability: suitedness, connectedness, card removal.'),
  c('post.cbet', 'Continuation betting', 'postflop', ['flop'], 0.8, 'Betting the flop after the action checks to you.'),
  c('post.bet_sizing', 'Bet sizing', 'postflop', POST, 0.7, 'Choosing the size the solver uses for this hand.'),
  c('post.value_bet', 'Value betting', 'postflop', POST, 0.9, 'Betting strong hands that get called by worse.'),
  c('post.bluff_select', 'Bluff selection', 'postflop', POST, 0.8, 'Choosing which weak hands bet and which give up.'),
  c('post.overbluff', 'Overbluffing', 'postflop', POST, 0.7, 'Betting weak hands the solver checks.'),
  c('post.underbluff', 'Underbluffing', 'postflop', POST, 0.7, 'Checking weak hands the solver bets.'),
  c('post.pot_odds', 'Pot odds', 'postflop', POST, 0.9, 'Equity needed to call versus equity you have.'),
  c('post.overfold', 'Overfolding', 'postflop', POST, 0.9, 'Folding hands the solver continues with.'),
  c('post.overcall', 'Overcalling', 'postflop', POST, 0.9, 'Continuing with hands the solver folds.'),
  c('post.blockers', 'Blockers', 'postflop', POST, 0.6, 'Your cards change what the opponent can have, and so the play.'),
  c('post.range_adv', 'Range advantage', 'postflop', POST, 0.7, 'Whose whole range has more equity on this board.'),
  c('post.nut_adv', 'Nut advantage', 'postflop', POST, 0.7, 'Who has more of the very strongest hands.'),
  c('post.board_texture', 'Board texture', 'postflop', POST, 0.6, 'How paired, suited and connected boards change strategy.'),
  c('post.spr', 'Stack-to-pot ratio', 'postflop', POST, 0.5, 'Low SPR commits stacks; strategy gets simpler and more all-in.'),
  c('post.equity_realization', 'Equity realization', 'postflop', POST, 0.6, 'Raw equity overstates what a hand wins when it can be bet off it.'),
  c('post.turn_river_aggr', 'Turn and river aggression', 'postflop', ['turn', 'river'], 0.7, 'Barreling and checking back on later streets.'),
  c('icm.push', 'ICM shoving', 'tournament', PRE, 0.9, 'Which hands shove first in under ICM.'),
  c('icm.call', 'ICM calling', 'tournament', PRE, 0.9, 'Calling shoves when busting costs prize money.'),
  c('icm.overcall', 'ICM overcalling', 'tournament', PRE, 0.7, 'Calling after a shove and a call: needs a very strong hand.'),
  c('icm.risk_premium', 'Risk premium', 'tournament', PRE, 0.8, 'Extra equity ICM demands over chip EV to risk your stack.'),
];

export const CONCEPT_BY_ID = new Map(CONCEPTS.map((x) => [x.id, x]));
export const CONCEPT_ORDER = new Map(CONCEPTS.map((x, i) => [x.id, i]));
