# Live advisor (research study)

`src/advisor/` turns a table state into advice for the hero's current decision, tracks opponents, and logs every decision for a research study of real-time assistance in SNG play.

**Use:** only in a private ClubGG club set up for the study, where every member has agreed to take part. Players who haven't consented are never tracked: their stats aren't stored, and advice treats them with default frequencies. Exports contain pseudonyms, never screen names.

Automatic screen reading was dropped. Hands are entered by hand in the **Live** tab (`src/ui/live.ts`), opened in a narrow browser window beside ClubGG.

## Live tab

1. **Setup, once per SNG** (in chips): number of seats, each player's name as shown on ClubGG, stacks, which seat is you, the button, blinds, ante, payouts, and a **consented** box per player.
2. **Each hand:** "Next hand" moves the button and posts blinds and antes. Type your cards (e.g. `AsKd`, then Enter). The panel then asks for each player's action in turn:
   - Fold, Check/Call, size buttons (2x, 2.5x and 3x preflop; 33%, 50%, 75% and Pot postflop), any amount in bb, or All-in;
   - flop, turn and river cards are typed when each street starts.
3. **On your turn** the advice appears: the recommended action, every action's frequency and EV, the tracked stats it used, and how it was computed. Solves run in a worker (`src/advisor/worker.ts`), so the page stays responsive. Flops take a few seconds (heads-up flops use 5 × 4 sampled runouts).
4. **End of hand:** a hand where everyone folds pays out by itself. At showdown, type any shown cards (ranks fill in automatically when everyone's cards are known), or set the ranks by hand. Main and side pots are paid, and stacks carry over to the next hand.
5. **Panels:**
   - **Tracked players:** consenting players' stats, raw and smoothed.
   - **Research log:** decisions and hands as CSV with pseudonyms; a consent list, which contains names, for your records; and a reset.

Everything is kept in this browser (`localStorage`, key `opengecko.live.v1`). `HandFlow` (`handflow.ts`) does the bookkeeping: turn order (heads-up included), the big blind's option, minimum raises, raises capped at what others can call, all-in runouts, side pots and payouts. It is unit-tested.

## Pieces

| File | What it does |
|---|---|
| `state.ts` | `TableState`: seats, stacks and bets in bb, button, hero cards, board, pot, actions, payouts; position names (6- to 9-max and heads-up) |
| `preflop.ts` | **Short stacks** (≤ 12 bb, unopened): ICM shove/fold EV against each remaining player's calling range, one caller at a time (overcalls ignored). **Facing a single all-in:** ICM call/fold EV against the shover's range. **Deeper:** the starter charts (100 bb cash approximations) when a chart matches the spot. |
| `postflop.ts` | Solves the current street (flops on sampled runouts: `PostflopSolver` gained `runouts`) (with later streets) for 2 players (heads-up solver, ICM) or 3 (3-way solver; ICM on the river, chip EV earlier, flops on sampled runouts), walks the actions already taken (observed bet sizes are added to the tree) and reads the hero's frequencies and action EVs. **Ranges entering a street** come from the previous street's solve when the advisor saw it, otherwise from preflop actions narrowed by tracked VPIP/PFR. **Four or more players:** no advice. |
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
