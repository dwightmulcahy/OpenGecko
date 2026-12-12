# Scenario variations and contrast pairs (v1)

- **Code:** `src/learning/variation.ts`, which is pure (RNG injected).
- **Parameters:** `config.variation`.
- **Tests:** `tests/unit/learning/variation.test.ts`.

When a review item comes due, the trainer serves a **variation** of the missed family instead of the same hand. A variation is used only once its **concept predicate** holds on the chart or solver output.

## Kinds

The shares below are configurable as fractions of review picks.

| Kind | Share | What changes |
|---|---|---|
| Exact | 10% | Nothing. Only in Review mistakes mode or on the first review after a critical miss. |
| Near | 40% | Same family with new cards: the same or a neighboring hand class with the same correct action (preflop), stacks in the same band (push/fold), or a new board with the same texture class (river) |
| Concept | 35% | A different family that tests the same concept: a related chart spot, another stack band, or a new random river |
| Contrast | 15% | The correct action changes: a neighboring class or related spot where the chart's top action differs, or a push/fold class with the other action. Served only right after a near or concept variation of the same item. |

## Concept predicates

`holds(concept, input)` returns `{ok, evidence}`. The input is the pre-answer output for the hero's combo: action frequencies, whether hero faces a bet, SPR, combo vs. class frequency, and ICM vs. chip-EV frequency.

| Concept | Holds when |
|---|---|
| `post.blockers` | The combo's frequency differs from its class average by ≥ 25 points |
| `post.overcall` | Hero faces a bet and the solver folds ≥ 60% |
| `post.overfold` | Hero faces a bet and the solver continues ≥ 60% |
| `post.value_bet`, `post.underbluff` | Not facing a bet, and aggression ≥ 60% |
| `post.overbluff` | Not facing a bet, and aggression ≤ 40% |
| `post.bet_sizing` | At least two sizes, with ≥ 30% aggression |
| `post.spr` | SPR ≤ 2.5 |
| `icm.risk_premium` | ICM and chip-EV frequencies differ by ≥ 50 points |
| `pf.blind_defense` | Hero is in the SB or BB |
| `pf.open_range` | An open (RFI) spot |
| `pf.3bet` | A facing-an-open spot |
| … | Concepts without a predicate hold by default |

**SPR guard:** postflop scenarios with SPR below 0.5 are rejected for every concept.

**Retries:** generation is tried up to 8 times. After that the trainer falls back to the plain family scenario and logs `variation.fallback`. Each variation served is logged as `variation.served` with its evidence and stored on the decision (`scenario.variation`, `scenario.variationOf`).

## By scenario kind

| Kind | Generator | Validation |
|---|---|---|
| Preflop | `preflopVariation`: neighboring classes on the 13×13 grid of the same type (pair, suited or offsuit), and related spots (other opens, or the same hero / villain facing an open) | Chart lookup, which is instant |
| Push/fold | `pushfoldParams` changes stacks in or out of the hero's band; `pushfoldClass` keeps or flips the action | The equilibrium is re-solved. The dealt class must pass the predicate, for example ICM vs. chip-EV disagreement. This also applies to ordinary adaptive picks. |
| River | `boardForTexture` and `sameTextureBoard` produce a new valid board of the same texture class | A full re-solve (about 1 s), then the node and hand must pass the predicate during the walk. Only trainer-made rivers are replaced, never a tree loaded in the Solver tab. |
| Turn | Solved **in the background** (below) on a new board of the same texture class with the turn preset | A full solve in its own worker. Not cached when exploitability is above 2% of the pot. Decisions are served only once cached. |
| Flop | Not generated in the browser | — |

## Memorization doesn't pay (test)

The test sets up a learner who knows the exact answer for 200 trained scenarios and guesses everywhere else. On near, concept and contrast variations, that learner scores within 5 points of a random learner, because variations never reproduce a trained key. A skilled learner (one who applies the chart) scores 100%.

## Background turn solves and the cache

- **What gets solved** (`src/ui/bgSolver.ts`): turn review families with nothing in the cache (`planTurnJobs`), due ones first. Each solve uses a random valid board of the family's texture class and the *Turn · BTN vs BB* preset.
- **When it runs:**
  - in its own worker (`backgroundClient`), one solve at a time;
  - only while the page is visible;
  - never during a foreground solve: a Solver-tab or trainer solve sets `session.busy`, which stops the background worker;
  - the worker is terminated after each job to free the tree's memory;
  - after a failure or an unconverged solve, the family cools down for 30 minutes before it is retried.
- **What is stored** (`src/learning/varcache.ts`): the root decision and every turn decision one action later. Each entry holds the node view, per-hand action EVs, line, board, config and exploitability. Entries are written to IndexedDB (`src/ui/varStore.ts`, database `opengecko-variations`) under their family key, falling back to memory when IndexedDB is unavailable.
- **Cache size:** capped at `variation.cacheBytes` (200 MB). The least recently used entries are evicted first; sizes count typed arrays exactly.
- **Serving:** when a due turn review is picked, the trainer takes the least-used cached decision for that family (`chooseCached`) and presents it without the solver, recorded as a near variation. With nothing cached yet, it falls back to the loaded tree and **never waits**.
- **Parameters:** `variation.bgIterations` (400), `bgTargetPct` (1% of the pot), `bgPollMs` (10 s), `bgQueue` (3).

## 3-way river reviews (issue #50)

Families tagged `3way` (`postflop:river:<seat>:<line>:<texture>:3way`) are pre-solved the same way as turn reviews:

- `planRiver3Jobs` picks scheduled 3-way families with nothing cached (due first). The background solver picks a 3-way preset that seats the hero, deals a new river with the family's texture, solves it (`build3`, same `bgIterations` / `bgTargetPct`, same exploitability gate and cool-down) and snapshots **every** decision in the tree (a river tree has a few dozen nodes), each stored under its own family with `players: 3` and the preset index.
- A due 3-way review is served from the cache (`serveCached3`) as a `near` variation with no solve; with nothing cached it falls back to the loaded tree or the spot picker.
- When turn and 3-way jobs are both waiting, the due one goes first; turn wins ties.

### Turn and flop (issue #62)

`planThreeWayJobs` plans 3-way families on the streets listed in `variation.bg3wayStreets` (default `['river', 'turn']`; add `'flop'` to opt in).

- Turn and flop jobs use the preset's first bet size with no raises. Flops use 5 × 4 sampled runouts with a random seed.
- Only the first street's decisions are stored, up to `variation.bg3wayMaxDecisions` (40), so the cache never holds per-runout snapshots.
- They follow the same rules as other background jobs: they start only while the tab is visible and no foreground solve is running, one job at a time, in the background worker. A foreground solve stops them, and since #62 a stopped job isn't counted as a failure, so it's retried at the next idle tick instead of after the 30-minute cool-down.
- Review mode offers postflop entries for the earliest street with a scheduled 3-way family, so a due turn or flop review can be served from the cache.
