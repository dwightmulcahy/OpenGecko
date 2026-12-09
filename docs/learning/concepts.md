# Concept taxonomy and tagger (v1)

The learning engine tags every scorable decision with up to three **concepts**: the poker ideas that decision tests. Mastery (#19), scheduling (#20) and selection (#21) all work per concept.

- **Taxonomy:** `src/learning/concepts.ts` (`TAXONOMY_VERSION`).
- **Tagger:** `src/learning/tagger.ts` (`TAGGER_VERSION`).
- **Thresholds:** `src/learning/config.ts` → `tagger`.
- **Fixture tests:** `tests/unit/learning/tagger.test.ts`.

## How tagging works

1. A decision is **scorable** when it has solver frequencies and a chosen action. Records migrated from the old stats aren't scorable, so they get no tags.
2. A decision is a **miss** when either:
   - its normalized EV loss is above `missLoss` (1% of the pot, or 1% of the prize pool) and the chosen action's solver frequency is under 50%; or
   - when EV is unknown (preflop charts), the chosen frequency is under 15% and isn't the most frequent action.
3. The rules below each return `{id, weight, evidence}`. **Correct answers are tagged too**, at lower weights. That way mastery measures skill at the concept, not just a count of errors.
4. Tags under `minWeight` (0.3) are dropped. The top `maxTags` (3) are kept by weight, with ties broken by taxonomy order, and the heaviest is marked **primary**.
5. If no rule fires, a scorable decision gets the broad concept for its spot type, at weight 0.3: `pf.hand_selection`, `icm.push`/`icm.call`/`icm.overcall`, `post.pot_odds` when facing a bet, `post.cbet` on the flop, otherwise `post.turn_river_aggr`.
6. Hero equity, range equity and nut share arrive after the answer, from the equity worker. When they do, the record is **re-tagged**. Stored records from an older `TAGGER_VERSION` are re-tagged on load.

## Notation

Throughout this page:

- `F` is the solver's fold frequency.
- `C` is its continue frequency (1 − F).
- `A` is its aggressive frequency (all bet, raise and all-in actions).
- `e` is the hero's equity against the villain's reach-weighted range at this node.
- `o` is the pot odds: facing / (pot + facing).
- "miss" is as defined above.

Weights are given as **miss / correct**.

## Rules

### Preflop

| Concept | Fires when | Weight |
|---|---|---|
| `pf.open_range` | Spot `rfi-*` | 0.9 / 0.6 |
| `pf.position` | Spot `rfi-*` | 0.45 / 0.3 |
| `pf.blind_defense` | Spot `*-vs-*` with hero SB or BB | 0.8 / 0.55 |
| `pf.3bet` | The pivot action is a 3-bet. The pivot is the action you chose if you missed (along with the chart's main action), otherwise the chart's main action. | 0.85 / 0.5 |
| `pf.call_vs_open` | The pivot action is a call, or you missed and both the pivot and the chart action are folds | 0.8 / 0.5 (0.6 for folds) |
| `pf.hand_selection` | Every preflop decision. The evidence mentions suit effects when the combo differs from its class by at least 25 points. | 0.4 / 0.3 |
| `pf.4bet` | No drill spot yet | none |

### Postflop, facing a bet

| Concept | Fires when | Weight |
|---|---|---|
| `post.pot_odds` | You folded or called (not raised) | 0.65 / 0.45 |
| `post.overcall` | You continued and F ≥ `solverPlay` (0.6). Also fires on a correct fold when F ≥ 0.6. | 0.9 / 0.4 (correct fold 0.5) |
| `post.overfold` | You folded and C ≥ 0.6. Also fires on a correct continue when C ≥ 0.6. | 0.9 / 0.4 (correct continue 0.5) |
| `post.equity_realization` | A miss where you continued with F ≥ 0.6 even though e ≥ o: raw equity beats the price, but the solver still folds | 0.6 |

### Postflop, not facing a bet

| Concept | Fires when | Weight |
|---|---|---|
| `post.bluff_select` | e < `bluffEquity` (0.35) | 0.8 when the miss is an over- or underbluff, 0.6 for another miss, 0.45 when correct |
| `post.overbluff` | A miss, e < 0.35, you bet, and A < 0.4 | 0.7 |
| `post.underbluff` | A miss, e < 0.35, you checked, and A ≥ 0.6 | 0.7 |
| `post.value_bet` | e > `valueEquity` (0.6) | 0.85 for a missed bet (A ≥ 0.6, you checked); 0.7 for a thin bet (A < 0.4, you bet); otherwise 0.6 / 0.45 |
| `post.cbet` | Flop with no bet or raise in the line so far | 0.6 / 0.35 |
| `post.turn_river_aggr` | Turn or river miss | 0.5 |

### Postflop, any node

| Concept | Fires when | Weight |
|---|---|---|
| `post.bet_sizing` | You chose an aggressive action, there is more than one size, and the solver's top size holds at least `sizeShare` (70%) of A while yours holds under 30%. When you chose the top size, a light 0.3 tag is added instead. | 0.75 / 0.45 |
| `post.blockers` | For some action, \|this combo's frequency − the reach-weighted average of the other combos of its class\| ≥ `blockerGap` (0.25). This comes from the solver's per-combo strategy (`comboVsClass`), not a hand-class heuristic. | 0.75 if you missed against the blocker's direction; otherwise 0.4 + min(0.2, gap/4) |
| `post.range_adv` | \|range-equity gap\| ≥ `rangeGap` (0.1) and the miss goes the way the advantage explains: passive when you have the advantage and A ≥ 0.5, or aggressive when you lack it and A < 0.5 | 0.6 |
| `post.nut_adv` | The same, using the nut-share gap ≥ `nutGap` (0.08). Nut share is the reach-weighted share of a range with ≥ 85% equity against the other range. | 0.55 |
| `post.board_texture` | A miss on a monotone, paired or connected board | 0.35 |
| `post.spr` | A miss with SPR ≤ `lowSpr` (2.5) | 0.4 |

### Push/fold (ICM)

Let `gap` = the ICM frequency − the chip-EV frequency for this hand class. ICM and chip EV **disagree** when |gap| ≥ `icmGap` (0.25).

| Concept | Fires when | Weight |
|---|---|---|
| `icm.push` | A shove node (BTN or SB first in) | 0.85 / 0.55, raised to at least 0.8 when they disagree |
| `icm.call` | A two-way calling node | Same as `icm.push` |
| `icm.overcall` | BB facing a shove and a call | 0.9 / 0.6 |
| `icm.risk_premium` | Risk premium ≥ `riskPremium` (5 points) and (they disagree or you missed). Also fires on a miss where they disagree but there is no risk premium (3-way spots). | 0.85 for a miss where you called, otherwise 0.6; 0.5 without a premium |

The **risk premium** (`riskPremium()` in `src/learning/features.ts`) is the equity needed to call under ICM minus the equity needed in chip EV. Each is (fold − lose) / (win − lose), computed from stacks after the hand, with blinds of 0.5/1 and the folded player's blind as dead money.

## Guarding against wrong attribution

- **Correct answers are tagged too.** Mastery sees successes per concept, not only failures.
- **Multiple attribution:** mastery (#19) spreads a miss across its tags in proportion to weight, so no single concept takes all the blame.
- **Explainable:** every tag carries an evidence string with the numbers behind it.
- **Tested:** about 60 labeled fixtures cover every concept with a drill spot. A stability check re-tags serialized records and expects identical tags.
