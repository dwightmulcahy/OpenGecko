# Grading and frequency leaks (v1)

- **Code:** `src/learning/grading.ts` and `src/learning/leaks.ts`.
- **Thresholds:** `config.grading` and `config.leaks` in `src/learning/config.ts`.
- **Tests:** `tests/unit/learning/grading.test.ts`.

## Normalized EV loss `L`

| Spot | `L` |
|---|---|
| Cash postflop | EV loss (bb) / pot at the decision |
| Push/fold (ICM) | Prize-pool share lost / the average stack's share (1 / players). EVs are stored in % of the pool, so a loss of 1% of the pool with 3 players gives `L = 0.03`. |
| Preflop charts | There are no EVs, so `L = (max freq − chosen freq) × 0.015`. The record is flagged `evApprox: true` and kept out of EV trend charts. |

Scaling the pot and all EVs by the same factor leaves `L` unchanged (property-tested). For push/fold, the same share of the pool lost gives the same `L` at any stack depth.

## Grade

The rules are checked in this order, where `f` is the solver's frequency for the chosen action:

| Grade | Rule (defaults) |
|---|---|
| `unscorable` | Any of:<br>• a frequency is missing, or `L` is unknown;<br>• solver exploitability is over 2% of the pot;<br>• every action's EV is within solver precision (1e-4) and no action has ≥ 50% frequency (true indifference). |
| `critical` | Facing a bet with `f < 0.5`, and either folding with hero equity ≥ 99% (folding the nuts) or calling with equity ≤ 0.1% (drawing dead) |
| `optimal` | `f ≥ 0.5`, or the chosen action is the solver's most frequent |
| `acceptable` | `f ≥ 0.10` (a valid mixed action), or `L ≤ tol`, where `tol = max(0.5%, 2 × exploitability)` |
| `minor` | `L ≤ 2%` |
| `moderate` | `L ≤ 5%` |
| `major` | `L ≤ 12%` |
| `critical` | `L > 12%` |

- **Exploitability and tolerance:** a looser solve widens the acceptable band, so solver noise isn't counted against the player.
- **Mixed actions:** a mixed action played at least 10% of the time is never graded worse than `acceptable` (property-tested over generated solver outputs).
- **Legacy mapping:** for the existing stats, rating and history colors:
  - optimal → perfect
  - acceptable → good
  - unscorable → good, and the rating doesn't move
  - minor and moderate → inaccuracy
  - major and critical → mistake

## Frequency leaks

- **Grouping:** decisions are grouped by **(primary concept, decision family)**. Within a bucket, actions fall into fold, check/call and bet/raise.
- **Test for each group:**
  - `k` is the number of times the player took the group.
  - The expected rate `p̄` is the solver's average frequency for the group over the **same** decisions.
  - The test is an exact two-sided binomial test of `k` out of `n` at rate `p̄`, Holm-corrected across groups at α = 0.05.
- **When a leak is reported:** only when `n ≥ 12`, the result is significant, and `|k/n − p̄| ≥ 15 points`. Before 12 samples nothing is reported, and a single mixed choice is never a mistake.
- **Message:** e.g. "you check/call 78% here; solver ~40% (23 hands)".
- **Simulation tests:**
  - A player who always takes a 20–40% line is flagged within 12–40 decisions (50 seeds).
  - A correctly mixing player is flagged in under 6% of 1,000 seeded runs of 40 decisions.

Leaks feed concept mastery as a separate frequency component (#19), and the pattern messages are used in feedback.
