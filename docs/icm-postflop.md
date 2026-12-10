# ICM postflop solving (issue #5)

`SolverConfig.icm = { stacks, payouts, players }` switches the postflop solver from chip EV to **ICM prize equity**.

| Field | Meaning |
|---|---|
| `stacks` | Every player's chips behind at the start of the street, including the two in the hand |
| `payouts` | Prize for each place |
| `players` | Indexes of [OOP, IP] in `stacks` |

## Payoffs

At a fold or showdown terminal, the final stacks are worked out from each player's stack before the hand (stack behind + their half of the starting pot) and the two investments:

- **Win** (the other folds, or a better hand at showdown): the winner adds the pot.
- **Tie:** each player takes back what they put in, so ties are worth 0.
- **Players not in the hand:** stacks unchanged.

Each payoff is the player's Malmuth–Harville equity after the hand minus their equity before it. It is reported in **chip-equivalents**: prize share × total chips / total payouts, so the numbers read like chips. Terminals with the same investments share one cached ICM evaluation.

Under winner-take-all with two players, ICM is linear and the solve matches chip EV (tested). With more players or a ladder, the game is **not zero-sum**: both players lose equity to the rest of the table (tested).

## Exploitability

Exploitability is the mean over the two players of (best-response value − value of the average strategy), each measured against that player's own value. Under chip EV the second term cancels, which is the old zero-sum formula, so existing results are unchanged. `rootValues()` returns each player's value at the root.

## Where it shows up

- **Solver tab:**
  - a *Tournament (ICM)* checkbox with payouts and the other players' stacks, which the presets fill in;
  - the preset *River · final-table bubble · BTN vs BB, ICM* (5 left, 4 paid 40/27/19/14, others 12/35/8 bb);
  - per-player values are labeled **$EV Δ**.
- **Trainer:**
  - ICM trees are graded on $EV loss, in chip-equivalents and % of the pot;
  - the title shows the payouts and the other players' stacks;
  - stats use an "ICM · …" category and learning records are tagged `format: 'tournament'`;
  - a random river with the Format filter set to *Tournament* loads the ICM preset.
- **Preflop:** push/fold already solves ICM short-stack ranges (see `docs/icm-validation.md`).

## Validation

- **ICM values** match published calculator examples exactly, or to within 0.1% (`tests/unit/pushfold.test.ts`):
  - 500/300/200 with $50/$30/$20 gives $38.39 / $32.75 / $28.86;
  - after a bust, 700/300/0 gives $44 / $36 / $20;
  - 6,000/2,000/1,200/800 with $500/$300/$200 gives $404.74 / $263.39 / $194.29 / $137.58.
- **Solver** (`tests/unit/icmSolver.test.ts`):
  - winner-take-all equals chip EV;
  - in a bubble, the bluff-catcher calls less and the bettor bluffs more (risk premium);
  - the game is non-zero-sum;
  - general-sum exploitability converges below 0.1% of the pot;
  - payoffs equal direct ICM differences;
  - bad contexts are rejected.

## Not covered

MTT bubbles across many tables, where an exact ICM over the whole field is intractable, would need a field model or a Monte Carlo approximation; that would be a separate issue. Postflop ICM covers a final table or a sit-and-go, up to about 9 players with exact Malmuth–Harville.
