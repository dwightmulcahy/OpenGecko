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

At construction, the solver lists every card-compatible **triple** of hands on the board. It precomputes each triple's winners for every set of live players.

A terminal's value for player p's hand is the sum, over triples containing it, of the two opponents' reach × p's net chips (share of the pot if p wins − p's investment). This is exact across all three hands. Cost is O(compatible triples) per terminal, about 126k triples for three ranges of 50–60 combos.

## What "solved" means

Three-player poker isn't a two-player zero-sum game, so CFR converges to an approximate equilibrium rather than a guaranteed Nash equilibrium.

- **Exploitability:** reported **per player**, as that player's best-response gain against the other two players' average strategies. The headline is the worst of the three, as % of the pot.
- **Chips are conserved:** the three root values sum to 0 (tested).

## Performance

`npm run bench` includes a 3-way river: BTN open, SB call, BB call, Ks9d5c3h2s. Ranges are 52/55/60 combos, one bet size and one 3× raise.

| Measure | Result |
|---|---|
| Size | 33 decision nodes, about 126k triples |
| 50 iterations | 0.55% of the pot in about 5.5 s |
| 100 iterations | 0.18% in about 11 s |

Measured with Node on one core. Turn and flop 3-way solves aren't supported. The triple tables grow with every runout, so a turn spot would need one table per river card.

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

- **Solver tab → 3 players.** River only: a 5-card board, three seats and ranges in action order (first to act, second, last), one bet/raise size set shared by all players. The browser walks the tree, shows each player's investment or fold, and paints the acting player's strategy (or any player's range) on the grid.
- **Trainer → Postflop → 3-way presets** (`MULTIWAY_PRESETS`): BTN open with SB and BB calls; CO open with BTN and BB calls; a 3-bet pot (SB 3-bets, BB and BTN call, SPR 3); the first spot on a paired monotone board. Each solves in 3–12 s on the bench (`npm run bench` runs all of them) (200 iterations or 0.3% of pot for the worst player). Decisions are dealt by walking the average strategy and stopping at a random node; the hero is whoever acts there. Grading uses `actionEVs` (EV loss as % of pot); decisions are captured with `spot.players`, `spotGroup: '3-way'` and the family tag `3way`. The table shows both opponents, their bets and folds.
- Loading any heads-up tree (Solver or Trainer) replaces the 3-way tree in the worker; the trainer then falls back to the heads-up spot picker.

Due 3-way reviews are served from the background variation cache (see `docs/learning/variations.md`).

Not yet: 3-way flop/turn trees (#52), unequal stacks (#51), full 3-way hands in "Play full hands" (#50).
