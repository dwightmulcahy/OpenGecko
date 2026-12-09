# Scenario selection and training modes (v1)

- **Code:** `src/learning/select.ts`, a pure function of the profile, catalog, config and a seeded RNG.
- **Catalog:** `src/ui/catalog.ts`.
- **Parameters:** `config.selection`.
- **Tests:** `tests/unit/learning/select.test.ts`.

## Catalog

The catalog lists the decision classes the trainer can generate, along with the concepts each class exercises:

| Classes | Concepts |
|---|---|
| Preflop chart spots (`pre:<spot>`) | Opening / 3-bet / call / blind defense, plus hand selection |
| Push/fold preset × node (`pf:<preset>:<node>`) | ICM push / call / overcall, plus risk premium |
| Postflop street × facing-a-bet or first-in (`post:<street>:<facing\|first>`) | See below |

Postflop classes are offered once a tree is loaded, when the Drill filter asks for postflop, or after the first 10 hands. In that last case, a random river is solved on demand.

## Adaptive pick

**Constraints, checked before the draw:**

1. **Concept caps:** a concept that already holds 25% of the last 19 picks, or the last 2 picks, is excluded.
2. **Starvation:** a concept unseen for 39 picks is served immediately, labeled with its natural bucket.

**Stage 1: bucket.**

| Bucket | Default share | Contents |
|---|---|---|
| Weak | 40% | Recent major or critical mistake, or mastery ≤ 40 with confidence ≥ 0.4 |
| Partial | 25% | Mastery 41–80 |
| New | 20% | Never seen, or confidence < 0.4 |
| Mastered | 10% | Mastery above 80 |
| Challenge | 5% | Concepts with mastery above 40 and classes at or above the player's level |

- **Empty buckets:** an empty bucket passes its weight to the others in proportion.
- **Mix correction:** each weight is multiplied by `exp(10 × (target − realized share over the last 200 picks))`. This keeps the long-run mix on target even with starvation picks.
- **Adapting between sessions:** weights adapt once per session (an EMA with rate 0.3).
  - Mean mastery above 70 shifts 10 points from Weak to Challenge and New.
  - A previous-session error rate above 40% shifts 10 points from Challenge and New to Partial.

**Stage 2: concept.** Concepts are sampled by softmax at temperature 0.35 over this priority:

```
0.30·severity + 0.20·errorRate + 0.15·(1 − mastery/100) + 0.15·overdue + 0.10·importance + 0.10·novelty
  + 0.1 coverage bonus (a class of the concept covers a street / position / kind missing from the last 20 picks)
```

The terms are defined as follows:

- **severity:** the mean of `min(1, L/0.12)` over recent misses (the last 20 decisions on the concept).
- **errorRate:** `(misses + 1)/(n + 2)`.
- **overdue:** 0.5–1 for a due review item, higher the more overdue it is.
- **novelty:** `1/(1 + seen)`.

**Class choice:** the class within the concept is chosen by softmax. Classes covering a deficit get a bonus, and the class used last time gets a penalty.

**Generators:** they honor `avoidKeys`, so the same exact scenario never recurs within 50 decisions, and `avoidFamilies`, so the same family never recurs within 8. They aim at `targetFamily` when a review is due.

## Modes

| Mode | Preset |
|---|---|
| Adaptive | The full algorithm |
| Weaknesses | Buckets Weak 70 / Partial 30, with priority `(1 − mastery/100) × (0.5 + severity)` |
| Review mistakes | Scheduled items (due first, then the most lapsed) are served in their family. Exact repeats are allowed. The review badge appears only in this mode. With nothing to review, falls back to Adaptive. |
| Concept | Stays within the chosen concept and changes the class each hand |
| Challenge | Classes with difficulty ≥ level, where the level starts at 0.5 and rises by 0.1 after every 3 good answers in a row |
| Random | Uniform over classes with no adaptivity. With the Drill filter, this is the old preflop / postflop / push-fold trainer. |
| Assessment | Stratified across scenario kinds, with no adaptive weighting. Held-out sets come with #23. |

**Filters:** the Drill filter (preflop / postflop / push-fold) and the Format filter (cash / tournament) narrow the catalog in every mode.

**Logging:** each pick is logged as `select.pick`, with the bucket weights, the top 10 candidates and their priority terms. It is stored on the decision as `selection`, and nothing about it is shown before the answer.

## Simulation (tests, 10,000 seeded picks)

- The bucket mix lands within ±2 points of the configured shares.
- No concept goes above 25% of any 20-pick window, and none appears 3 times in a row.
- No exact repeat within 50 picks, and no family repeat within 8.
- Every concept appears within every 40 picks.
- Cold start: more than 85% of picks are New or Partial, at least 10 concepts appear in the first 40 picks, and all three scenario kinds appear in the first 20.
