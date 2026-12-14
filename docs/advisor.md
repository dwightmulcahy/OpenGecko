# Live advisor (research study)

`src/advisor/` turns a table state into advice for the hero's current decision, tracks opponents, and logs every decision for a research study of real-time assistance in SNG play.

**Use:** only in a private ClubGG club set up for the study, where every member has agreed to take part. Players who haven't consented are never tracked: their stats aren't stored, and advice treats them with default frequencies. Exports contain pseudonyms, never screen names.

The macOS companion app (screen reader and side window) builds on this module and is a separate step; this module has no UI and no I/O.

## Pieces

| File | What it does |
|---|---|
| `state.ts` | `TableState`: seats, stacks and bets in bb, button, hero cards, board, pot, actions, payouts; position names (6- to 9-max and heads-up) |
| `preflop.ts` | **Short stacks** (≤ 12 bb, unopened): ICM shove/fold EV against each remaining player's calling range, one caller at a time (overcalls ignored). **Facing a single all-in:** ICM call/fold EV against the shover's range. **Deeper:** the starter charts (100 bb cash approximations) when a chart matches the spot. |
| `postflop.ts` | Solves the current street (with later streets) for 2 players (heads-up solver, ICM) or 3 (3-way solver; ICM on the river, chip EV earlier, flops on sampled runouts), walks the actions already taken (observed bet sizes are added to the tree) and reads the hero's frequencies and action EVs. **Ranges entering a street** come from the previous street's solve when the advisor saw it, otherwise from preflop actions narrowed by tracked VPIP/PFR. **Four or more players:** no advice. |
| `tracker.ts` | Per-player VPIP, PFR, 3-bet, shove first in, calling a shove, c-bet, fold to c-bet. Estimates are smoothed toward population defaults with a prior of 12 opportunities. |
| `ranges.ts` | Hand classes ranked by equity against a random hand; "top x%" ranges; preflop equity against a range. |
| `research.ts` | Consent registry, salted pseudonyms (FNV-1a), decision log (recommended action, all frequencies and EVs, whether tracking changed the inputs, the action taken) and hand log, as CSV. |
| `index.ts` | `LiveAdvisor`: `advise(state)` for the hero's turn, `handComplete(final, heroNet)` to update stats and the log. |

## How tracking changes advice

- **Shoving:** each remaining player's call-shove frequency sets their calling range (top x%), which changes the fold probability and the equity when called.
- **Calling a shove:** the shover's first-in shove frequency sets their range.
- **Postflop:** VPIP/PFR set the preflop ranges that enter the solve; c-bet and fold-to-c-bet are recorded for the paper but don't change advice yet.
- Each advice lists the tracked inputs it used (`exploit`), and the log records whether any were used, so results with and without tracking can be compared.

## Limits

- Push/fold ignores overcalls and side pots; call/fold assumes players behind fold.
- Charts are cash 100 bb approximations, not SNG ranges.
- Postflop trees are small (one or two bet sizes, one raise), and solves stop at 300 iterations or 0.5% of the pot.
