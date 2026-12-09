# Concept mastery (v1)

- **Code:** `src/learning/mastery.ts`, which is pure (`now` is always passed in).
- **Parameters:** `config.mastery`.
- **Tests:** `tests/unit/learning/mastery.test.ts`, with simulated learners.

## Evidence

The evidence for concept `c` is every graded decision tagged with `c`. Unscorable decisions and decisions migrated from the old stats are left out. Decision `i` has:

- **Weight:** `wᵢ` = the tag weight, × 1.5 when the grade is `critical`.
- **Recency:** `rᵢ = 0.5^(age / 60 days)`.
- **Quality:** `qᵢ` = 1 for optimal or acceptable, 0 for critical, otherwise `1 − min(1, L / 0.12)`.

A miss is shared among all of its concepts in proportion to their tag weights, because each concept counts the decision with its own weight.

## Score

1. **Smoothed quality.** Start from the prior Beta(2, 2), which centers on 50. Then `α = 2 + Σ wᵢrᵢqᵢ`, `β = 2 + Σ wᵢrᵢ(1 − qᵢ)` and `p = α / (α + β)`.
2. **Familiar vs. transfer.**
   - `p_familiar` covers decisions in families seen before.
   - `T` covers first encounters of a family.
   - Each is Beta-smoothed with prior strength 4, centered on `p`, so a missing group falls back to `p`.
   - Blend: `0.75·p_familiar + 0.25·T`.
3. **Decay.** Let `d` be the days since the concept was last practiced. The blend is pulled toward the prior: `prior + (blend − prior) × 0.9^(d/30)`, a 10% pull for every 30 days.
4. **Variety.** `D = min(1, distinct families / 6)`. A family is the scenario key without specific cards: for example the street, seat, line shape and board texture. While `D < 1`, the score is capped at **80**.
5. **Retention.** A *spaced review* is an exposure at least 0.75 days (18 h) after the previous exposure to the concept, so a next-day session counts. `R = (Σ q of spaced reviews + 5·p) / (n_reviews + 5)`. With fewer than **3** spaced reviews, the score is capped at **90**.
6. **Leaks.** Each open frequency leak for the concept (see [grading](grading.md)) subtracts **10** points.

```
mastery = clamp(100 × decayed_blend, capped by gates, − 10 × open leaks, 0, 100)
```

## Confidence

```
n_eff      = (Σ wᵢrᵢ)² / Σ (wᵢrᵢ)²
confidence = min(D, 1 − 1 / sqrt(1 + n_eff × decay / 8))
```

Confidence is labeled **low** below 0.4, **medium** from 0.4 to 0.7, and **high** above 0.7. Decay lowers confidence as well as the score, so a concept left alone comes back into rotation.

## Levels

| Score | Level |
|---|---|
| 0–20 | Significant weakness |
| 21–40 | Developing |
| 41–60 | Intermediate |
| 61–80 | Proficient |
| 81–95 | Advanced |
| 96–100 | Mastered, but only with high confidence, `D = 1`, `R ≥ 0.85` and at least 3 spaced reviews. Otherwise the level stays Advanced. |

## Explanation

`explainMastery(c, decisions, {now, leaks})` returns:

- every term: `p`, `p_familiar`, `T`, `D`, `R`, the number of reviews, `n_eff`, decay, leak penalty and the gates applied;
- readable lines;
- the five most influential decisions, ranked by `w × r × |q − p|`.

## Simulated learners (tests)

| Learner | Expected behavior |
|---|---|
| 10 correct answers in one family | ≤ 80 |
| 300 correct answers in one sitting | ≤ 90 |
| The same answers spread over 30 days | > 95 and "mastered" |
| Improving, 30% → 95% accuracy | Score rises; confidence rises |
| Struggling, 20% accuracy | < 40 (10 seeds) |
| Inconsistent, 55% accuracy over 20 hands | 35–70, medium confidence |
| Skilled, 95% accuracy | Passes 80 within 60 decisions (10 seeds) |
| Skilled, then a 90-day pause | Score falls by more than 5; confidence falls |
| High mastery, one critical mistake | Drops by less than 10 |
| High mastery, 30 critical mistakes | Drops by more than 15 |
