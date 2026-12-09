# Data-backed feedback and recurring patterns (v1)

- **Code:** `src/learning/feedback.ts` and `src/learning/patterns.ts`, both pure.
- **Tests:** `tests/unit/learning/feedback.test.ts`.

## Feedback on one decision

`buildFeedback(decision, {stackAlternatives})` builds every sentence from fields of the decision record or from solver output passed in. Nothing is free-form.

| Part | Source |
|---|---|
| Header | Six-level grade plus loss: share of the pot and bb (cash), share of the prize pool (push/fold), or "approx., from chart frequencies" (preflop charts) |
| Mix | The solver's frequencies, e.g. "Solver: Fold 82%, Call 18%" |
| Concepts | One line per concept tag, `name: evidence`, taken from the tagger's evidence strings |
| Alternatives | Every action ordered by EV, with its difference to the best |
| What would change it | Only flips that can be computed (next table) |

The flips that can be computed:

| Flip | When it is shown | Computed from |
|---|---|---|
| Pot odds | Facing a bet, with hero equity known | "With ≥ X% equity (+gap), calling breaks even": the pot odds facing / (pot + facing) against hero equity |
| Blockers | \|combo − class\| ≥ 25 points | "Other QJs combos play Fold 80% (this combo 20%)": the solver's per-combo strategy minus `comboVsClass` |
| ICM vs. chip EV | Push/fold where the two disagree | The chip-EV and ICM frequencies for the class |
| Stack depth | Push/fold | The trainer re-solves the equilibrium with the hero's stack 5 bb shallower or 6 bb deeper, and reports the first depth where the ICM action flips |

**Detail level** (set from the *Feedback* selector, saved per browser):

| Level | Shows |
|---|---|
| Short | Header and the main concept |
| Standard | All concepts and the flips |
| Full | Everything above, plus the mix and the alternatives |

## Patterns across decisions

`detectPatterns(decisions)` looks at training decisions only:

- **Frequency leaks:** the significant binomial results from [grading](grading.md), grouped by **decision family**. The group must not depend on the player's choice, because tags such as overcall vs. overfold do.
  - Example: "Over your last 40 river spots in the BB after Bet (Overcalling), you checked or called 85%; the solver does ~40%."
- **Costly misses:** 3 or more moderate-or-worse mistakes in one family within the last 50 decisions, with the total EV lost.
- **Direction:** a sign test over misses tagged overfold vs. overcall, or overbluff vs. underbluff. It needs at least 8 misses and p < 0.05.

**When patterns are shown:** `nextPattern` shows at most one pattern after an answer. The pattern must be related to that decision's concepts and must not have been shown in the last 20 decisions. A *Practise this* button opens Review mistakes, or Concept mode for that concept.

Nothing is ever shown **before** a decision, so the trainer never reveals that a hand targets a weakness.

## Tests

- Feedback text is checked against fixtures, including the exact sentences and numbers.
- Flips appear only when they can be computed.
- Push/fold flips use re-solved values.
- Patterns:
  - a learner with a known leak (85% calls where the solver calls 40%) gets the right message within 40 decisions in at least 19 of 20 seeds;
  - a correct learner gets a false pattern in under 6% of 300 seeds;
  - costly-miss totals and direction (sign) tests are checked;
  - shown patterns respect the rate limit.
