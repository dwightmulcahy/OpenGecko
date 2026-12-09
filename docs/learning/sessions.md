# Worked examples, hints and structured sessions (v1)

- **Code:** `src/learning/sessions.ts`, which is pure.
- **Tests:** `tests/unit/learning/sessions.test.ts`, plus a smoke test.

## Stages per concept (`stageOf`)

| Stage | When | What the player sees |
|---|---|---|
| Worked example | Confidence < 0.2 and no worked example shown yet for the concept | The concept's description, the solver's frequencies (and EVs), and "the solver mostly plays X". Then the player picks the solver's action as a check. |
| Help | Mastery < 40 | A **Hint** button with one solver-backed clue (`hintFor`) |
| Independent | Mastery ≥ 40 | Normal drills |

Stages apply in Adaptive, Weaknesses and Concept modes. They never apply in Random, Review, Challenge or Assessment. Range drills skip the worked-example stage.

**Worked examples:** the answer is stored with `worked: true`. It isn't mastery evidence (the answer was shown) and it isn't scheduled. The concept is marked in `settings.workedShown`.

**Hints:** a hint caps the decision's quality at 3 of 5 (0.6), and its use is stored as `hint: true`. Every hint is computed from data:

| Spot | Hint |
|---|---|
| Postflop, blocker effect | The solver plays this combo N% differently from others of its class (per-combo strategy) |
| Postflop, facing a bet | The price: "calling X bb to win Y bb needs Z% equity" |
| Preflop | The chart's range size: "the BTN opens about 43% of all hands here" |
| Push/fold | The ICM risk premium for two-way calls, otherwise the effective stack |

Stage changes, worked examples shown and hints used are logged.

## Structured sessions

These apply in Adaptive mode with *Sessions* on (the default). Length is 10, 20 (default), 30 or 50 hands; turning *Sessions* off restores continuous play.

| Hands (of 20) | Phase | Selection |
|---|---|---|
| 1–2 | Warm-up | Only the partially mastered and mastered buckets (`WARMUP_WEIGHTS`) |
| 3–17 | Main | The adaptive selector, interleaved |
| 18–19 | Close: reviews | Due review items in Review mode, if any are due |
| 20 | Close: new concept | One concept from the current filters that the player has never seen, served as a worked example |

**Summary** (`sessionSummary`), built from the session's records (worked and unscorable answers left out):

- hands, accuracy and EV loss per hand;
- concepts whose mastery moved, before → after, with confidence;
- the three costliest mistakes;
- when the next reviews are due;
- one focus suggestion from the pattern detector.

Each session's decisions share a session id, so the dashboard lists them as one session. Leaving early keeps the partial session.
