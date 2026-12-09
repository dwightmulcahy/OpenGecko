# Spaced repetition by concept (v1)

- **Code:** `src/learning/scheduler.ts`, which is pure (clock and RNG are injected).
- **Parameters:** `config.schedule`.
- **Tests:** `tests/unit/learning/scheduler.test.ts`.

## Items

A review item is a **(concept, decision family)** pair, for example `post.overcall | postflop:river:BB:Bet:K-r`. It is never a specific hand. When an item is due, the trainer serves a new scenario from that family:

- **Preflop:** the same chart spot and hand class, with new suits.
- **Postflop:** a decision from the loaded tree whose street, seat, line shape and board texture match.
- **Push/fold:** the same preset and node, with new stacks in the same stack band.

The exact missed hand is never replayed.

**When items are created:** a miss (minor or worse) on a decision creates an item for its **primary concept** and family at step 0, unless that item already exists.

**What counts as a review:** a later training decision in the same family, carrying that concept among its tags, made while the item is due. Unscorable decisions and assessment decisions don't count. Every training decision advances the profile's **hand clock** (`handClock`), and that clock is saved with the profile, so hand steps carry over between sessions.

## Schedule

| Step | Interval |
|---|---|
| 0 | 3–7 hands (uniformly random, so timing isn't predictable) |
| 1 | 10–20 hands |
| 2 | 30–50 hands |
| 3–9 | 1, 3, 7, 14, 30, 60 and 90 days, each × ease / 2.3 |

## Update (SM-2 style)

Each grade maps to a quality score:

| Grade | Quality |
|---|---|
| optimal | 5 |
| acceptable | 4 |
| minor | 3 |
| moderate | 2 |
| major | 1 |
| critical | 0 |

How quality changes the item:

- **Quality ≥ 4:** move up one step. Ease changes by `0.1 − (5−q)(0.08 + 0.02(5−q))`, which is +0.1 for 5 and ±0 for 4.
- **Quality 3:** stay on the same step; ease − 0.05.
- **Quality ≤ 2:** quality 2 (moderate) goes back two steps; quality ≤ 1 (major or critical) goes back to step 0. Either way, ease − 0.2 and `lapses` + 1.
- **Ease limits:** ease starts at 2.3 and stays between 1.3 and 2.8. A lapse lowers ease but doesn't reset it.
- **Mixed-strategy spots:** these are spots where at least two actions are played ≥ 20% of the time.
  - Reviews of quality ≥ 2 there are buffered in `pending`.
  - After 3 of them, the item gets one update using the rounded mean quality.
  - That way a single valid mixed choice isn't punished.

**Why not plain SM-2 or FSRS:** poker results are graded EV losses rather than recall events, and many hands are interchangeable for one concept. SM-2's ease factor is borrowed. Items also carry `stability` and `difficulty` fields, so FSRS can be fitted later (after about 1,000 reviews per player) without changing the data.

## Timing

**Due:** hand steps are due once `handClock ≥ dueHand`; day steps are due once the wall time passes `dueAt`.

**Overdue:** `overdueRatio = 1 + (now − due) / interval`. The selector (#21) uses it as priority, with a per-session cap so a backlog is never served all at once.

**`explainSchedule(item, clock)`** returns the step label, ease, last quality, due text and up to 20 history entries.

## Migration and UI

- **Migration:** the old exact-hand preflop queue (`opengecko.review.preflop.v1`) is converted into concept items that are due right away. The postflop queue was never saved, so there is nothing to convert.
- **Badge:** reviews are never announced before the player answers. The "Review: you missed this spot earlier" badge no longer appears. It may come back only in an explicit *Review mistakes* mode (#21).

## Simulations (tests)

| Learner | Result |
|---|---|
| Always correct | Reaches the 30-day step on review 7 (the limit is 8). |
| 50% accuracy | Spends more than 75% of reviews in the hand steps (20 seeds × 50 reviews). |
| One miss after a long correct run | Back to step 0, ease down by 0.2, and ease still above the starting value. |
