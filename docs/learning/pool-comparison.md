# Spot buckets and comparison with others (v1)

- **Code:** `src/learning/pool.ts` (pure) and `src/ui/compare.ts`, the *Compare with others* panel in **Progress**.
- **Tests:** `tests/unit/learning/pool.test.ts`, plus a smoke test.

## Spot buckets

`bucketOf(decision)` assigns every decision a standard bucket: **position · pot type · street · node**. Stats, leak finding and comparisons all share these buckets.

| Part | Values |
|---|---|
| Position | The hero's seat |
| Pot type | `SRP` / `3BP` / `4BP+` from the stack-to-pot ratio at the start of the hand (> 8 / > 2.5 / otherwise), `ICM` for push/fold, `SRP` for preflop chart spots |
| Street | preflop / flop / turn / river |
| Node | Preflop `open` / `vs-open`; push/fold `push` / `call` / `overcall`; postflop `first-in` / `facing-bet` / `facing-raise` |

**Action-frequency stats** (`statsOf`; one decision can feed several):

| Stat | Counted on | "Yes" means |
|---|---|---|
| c-bet | Flop with only checks before | Bet |
| fold to c-bet | Facing the first flop bet | Fold |
| check-raise | Facing a bet after the hero checked on that street | Raise |
| open raise / defend vs open | Preflop chart spots | Not fold |
| shove / call a shove | Push/fold | Not fold |

## Aggregates: counts only

`aggregate(decisions, label)` returns `{format: 'opengecko-stats', version: 1, label, players, decisions, buckets, stats}`.

- **What's counted:** per bucket, decisions, correct answers and EV-loss sums. Per stat, opportunities, your "yes" count, and the solver's "yes" frequency summed over the same decisions.
- **What's included:** only scored training decisions; assessments, worked examples and unscorable answers are left out.
- **What's never included:** hands, cards, dates, session ids or names (the label defaults to "Anonymous").

## Comparing

The player picks a reference:

| Reference | What it is |
|---|---|
| **GTO (solver frequencies)** | The solver's frequencies on the player's own decisions. Bucket accuracy is 100% by definition, so only action frequencies are flagged. |
| **Imported pool** | Stats files from study partners (*Export my stats* → share the file → *Import stats files*), merged with `mergeAggregates` |

**Output** (`compare`): deltas (you − reference) per bucket (accuracy, EV loss) and per stat, each with its n.

- **Flagged gaps:** a row is flagged when both sides have at least 10 decisions and a two-proportion |z| ≥ 2. The five biggest gaps are listed above the tables.
- **Import checks:** imported files are validated (format, version, counts that make sense), and unknown stats are dropped.

## Privacy

Everything runs in the browser and works offline. Data leaves only when the player clicks **Export my stats**, which downloads a file locally. No bundled "pool" dataset ships, because without an opt-in service there is no real pool data, and invented numbers would mislead. The built-in reference is the solver.

## Not in scope

- **Opt-in sync service:** a separate decision that needs a privacy review.
- **Hand-history import:** later.
- **Replay and export/import of trainer hands:** already in History (#13).
