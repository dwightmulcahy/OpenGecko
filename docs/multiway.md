# 3-way postflop solving (issue #4)

`src/engine/multiway.ts` adds `MultiwaySolver`, a **three-player river** solver. The heads-up `PostflopSolver` is untouched and remains the fast path.

## Model

- **Players:** indexed in action order; player 0 acts first (e.g. SB, BB, BTN).
- **Stacks:** the starting pot came from the three players equally. Stacks are equal, so there are no side pots.
- **Actions:**
  - bet sizes per player (pot fraction or all-in);
  - raise sizes as a multiplier or pot fraction after calling;
  - a raise cap per street.
- **Folds:** a fold removes the player. The hand ends when one player is left.
- **End of street:** showdown happens when every live player who is not all-in has acted since the last bet and matched it.

## Values with card removal

The solver never lists hand triples (issue #52). For player p's hand h at a terminal it needs the opponents' joint reach over **card-disjoint pairs** (j, k) that don't touch h, split by how j and k compare with h:

- Each player's hands are sorted by strength once. At a showdown, hero hands are swept in strength order while four running sets grow: each opponent's hands that are strictly weaker (A) and weaker or equal (L). A folded opponent contributes all its hands (F).
- Each set keeps its total reach S, reach per card P[c] and reach per combo d[k]. For a pair of sets X, Y, Q = Σ_c P_X[c]·P_Y[c] and D = Σ_k d_X[k]·d_Y[k] are updated as hands are added, so the reach over card-disjoint pairs is S_X·S_Y − Q + D.
- Hands touching the hero's two cards (a handful per hero hand) are removed by inclusion–exclusion.
- Pot shares follow from the four combinations: both weaker (whole pot), one tie (half), both tie (a third). Folds and folded heroes use the total compatible reach.

This is exact (tested against triple enumeration for every live set, with ties and shared cards) and costs about O(n) per hero hand group instead of O(n³). On the river presets it is about 16× faster than the triple version.

## Turn spots (issue #52)

A 4-card board adds a **chance node** wherever the turn betting closes with two or more players in. It has one child subtree per unseen card (48), each with its own regrets and strategies.

- **Card removal:** at a river card c, every player's hands holding c get zero reach, and the hero's values for hands holding c are dropped. Each subtree's value is weighted 1/42 (the river cards left once the board and all three hands are known), so turn values stay in chips per hand.
- **Showdown strengths** are computed per river card, on first use.
- **All-in on the turn:** with equal stacks everyone left is all-in, so the river is dealt straight to showdown.
- **Tested:** a check-down tree's root values match enumeration over every compatible triple and river card; chips are conserved; every player's exploitability falls.

The turn preset (BTN open, SB and BB call, Ks9d5c3h, one 50% bet size, no raises, 42/38/36 combos) has about 3,500 decision nodes. It reaches 0.5% of the pot in about 60 iterations, about 25 s in Node and about 20 s in the browser. Turn 3-way reviews are background-solved too, with one bet size and only the turn's decisions stored. Flop ones can be enabled with `variation.bg3wayStreets` (see `docs/learning/variations.md`).

## Flop spots: sampled runouts (issue #52)

A full 3-way flop tree (every turn, then every river) is far too big. Flop spots therefore set `runouts: { turns, rivers, seed }`: each turn chance node deals the same `turns` cards, and each river chance node deals `rivers` cards for that turn. The cards are picked at random from a seeded generator, so the same seed gives the same tree.

- **Weighting:** with N unseen cards and K dealt, each child weighs f = N / (K·(N − 6)). A hand triple blocks 6 of the N cards, so its runouts total 1 in expectation, and exactly 1 when every card is dealt. With every card dealt, values match enumeration over all turns and rivers exactly (unit test, check-down tree).
- **What "solved" means:** exploitability is measured on the sampled tree. It shows convergence on those runouts, not distance from the full-runout equilibrium; the Solver tab says "on the sampled runouts".
- **Preset:** "Flop · 3-way · BTN open, SB and BB call" (Ks9d5c, 5 turns × 4 rivers, one 50% bet size, no raises) has about 7,600 decision nodes and needs about 5 MB. The trainer solves it to 1% of the pot in about 20 s in the browser; 100 iterations reach 0.22% in about 47 s in Node.
- **Trainer:** decisions are spread evenly over the flop, turn and river, with turn and river cards taken from the sample. Full hands deal from the sample and redeal if every sampled card is in someone's hand.

## Unequal stacks and side pots (issue #51)

`MultiwayConfig.stacks` gives each player's stack behind; `effectiveStack` fills all three when it's absent.

- **Betting:** a player never puts in more than the deepest opponent still in can match; an "all-in" size means exactly that. A short stack facing a bigger bet can only call all-in for less. All-in players get no more actions, and a player can't bet or raise when nobody left could respond. On turn trees, only players with chips left act on the river.
- **Payoffs:** `sidePots(live, invested)` splits each terminal into one pot per investment level of a live player. Folded players' chips go into the levels they reached. Each pot goes to the best hand among the live players who reached that level; an uncalled excess goes back to its owner. In the sweep, each pot uses the matching showdown, three-way or hero against one opponent, with the other only removing cards. With equal stacks there's a single pot, and results match the equal-stack solver exactly.
- **Tests:** payoffs match a chip-by-chip brute force for every live set with investments 10/25/40. Unit tests cover pot layers, the short stack's tree (all-in caps, isolation raises, no raise when only all-in players remain), chip conservation and convergence.
- **App:** the Solver tab has a stack input per seat. The trainer has a preset with a short-stacked BB (12.5 bb behind) and shows each seat's own stack. Full hands pay out the main and side pots separately and say who gets uncalled chips back.

## ICM (tournament $EV) payoffs (issue #61)

`MultiwayConfig.icm = { stacks, payouts, players }` lists every stack at the table (bb behind), the payouts, and the table seats of the three players in action order. The players' stacks behind come from it. Values become Malmuth–Harville equity changes in chip-equivalents (scale = total chips / total payouts), like the heads-up ICM solver (`docs/icm-postflop.md`).

- **Why not the sweep:** under ICM a player's payoff depends on who wins each pot, even after folding. The strength sweep can't tell which opponent wins when the hero loses. ICM spots therefore keep the card-compatible hand triples, each with its ranking class (the signs of s0−s1, s0−s2, s1−s2: 27 classes). Each terminal gets a 27 × 3 table of ICM payoffs: final stacks after paying every pot (side pots included) to the best eligible hand, split on ties.
- **Scope:** river only, because the triple count would grow with every runout. On the preset (126k triples) 100 iterations take about 5.6 s, against about 0.5 s for chip EV.
- **Exploitability** is measured per player (best response − current), because ICM is not zero-sum.
- **Tests:**
  - winner-take-all payouts reproduce chip EV;
  - a hand-computed spot with 4 players left (3 in the hand), payouts 50/30/20 and a side pot matches Malmuth–Harville for three outcomes (outright win with a side pot, a split that busts the short stack, a fold with uncalled chips);
  - per-player convergence below 0.5%.
- **App:**
  - Solver tab: a "Tournament (ICM)" checkbox, payouts and other players' stacks.
  - Trainer preset "River · 3-way · final-table bubble (ICM)": 4 left, 3 paid, BB short.
  - Decisions are recorded as `tournament`, with the category "ICM · 3-way …" and grading in $EV loss.
  - Background review solves use cash presets only.

## What "solved" means

Three-player poker isn't a two-player zero-sum game, so CFR converges to an approximate equilibrium rather than a guaranteed Nash equilibrium.

- **Exploitability:** reported **per player**, as that player's best-response gain against the other two players' average strategies. The headline is the worst of the three, as % of the pot.
- **Chips are conserved:** the three root values sum to 0 (tested).

## Performance

`npm run bench` includes a 3-way river: BTN open, SB call, BB call, Ks9d5c3h2s. Ranges are 52/55/60 combos, one bet size and one 3× raise.

| Measure | Result |
|---|---|
| Size | 33 decision nodes, 126,389 compatible triples (not stored) |
| 100 iterations | 0.28% of the pot in about 0.7 s (the triple version took about 11 s) |

All four presets solve 100 iterations in 0.45–0.75 s (Node, one core). Turn spots are supported (below); flop 3-way solves aren't yet (#52).

## Worker API

- **Build:** `build3` with a `MultiwayConfig` builds a 3-way tree, after a memory check.
- **Solve:** `solve` runs the 3-way tree whenever one is loaded. Progress reports `perPlayer` exploitability.
- **Inspect:** `node` returns a `MultiNodeView` (per-player arrays of length 3, plus `live`, the bitmask of players still in). `actionEVs` returns each action's expected net chips for the acting player's hands.

## Tests (`tests/unit/multiway.test.ts`)

- **Tree shape:** action order, a fold that continues the hand, both players folding, and pot sizes.
- **Dominated hand:** a hand that can never win folds to every bet (≥ 99.9%).
- **Quads:** never fold.
- **Chips are conserved:** the three root values sum to 0.
- **Convergence:** exploitability falls, and is reported per player.
- **Errors:** bad input is rejected.

## In the app

- **Solver tab → 3 players.** Turn or river: a 4- or 5-card board (a turn tree has a river card picker at each deal), three seats and ranges in action order (first to act, second, last), one bet/raise size set shared by all players. The browser walks the tree, shows each player's investment or fold, and paints the acting player's strategy (or any player's range) on the grid.
- **Trainer → Postflop → 3-way presets** (`MULTIWAY_PRESETS`): BTN open with SB and BB calls (river, and a turn version that solves in about 20 s, half of whose decisions come from the river); CO open with BTN and BB calls; a 3-bet pot (SB 3-bets, BB and BTN call, SPR 3); the first spot on a paired monotone board. Each solves in under a second on the bench (`npm run bench` runs all of them) (200 iterations or 0.3% of pot for the worst player). Decisions are dealt by walking the average strategy and stopping at a random node; the hero is whoever acts there. Grading uses `actionEVs` (EV loss as % of pot); decisions are captured with `spot.players`, `spotGroup: '3-way'` and the family tag `3way`. The table shows both opponents, their bets and folds.
- Loading any heads-up tree (Solver or Trainer) replaces the 3-way tree in the worker; the trainer then falls back to the heads-up spot picker.

Due 3-way reviews are served from the background variation cache (see `docs/learning/variations.md`).

- **Play full hands** with a 3-way tree loaded deals all three hands without card overlaps. The hero is a random seat; both opponents play their dealt hands by the solver's average strategy, and the river card on turn trees avoids all six hole cards. Every hero decision is graded and saved to the hand history. At the end, live opponents' cards are shown, the pot goes to the best hand (split on ties), and stacks are updated.

Flop trees use sampled runouts (above).
