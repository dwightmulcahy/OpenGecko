# Confidence ratings and predict-then-explain (v1)

- **Code:** `src/learning/metacognition.ts`, which is pure.
- **Tests:** `tests/unit/learning/metacognition.test.ts`.

## Confidence rating

After the player chooses an action and before the verdict, the trainer asks **Guess / Fairly sure / Certain** (keys Q / W / E). Enter or Escape skips it.

- **When it appears:** on by default (*Rate confidence* toggle). Never in Assessment, Random or full-hand play.
- **Decision time:** measured up to the action click, so the prompt's time is excluded.
- **Storage:** saved as `confidence` (1–3) on the decision.

What a rating changes:

| Case | Effect |
|---|---|
| **Certain but wrong** (`confidentMiss`) | Selection severity × 1.5. The review item restarts at step 0 whatever the grade (the shortest first review). |
| **Correct guess** (`luckyGuess`) | Mastery quality is capped at 0.6 (3 of 5): half-correct |

**Calibration** (`calibration`) gives accuracy within each rating, and the Progress view compares it with what the rating claims (Guess 40%, Fairly sure 70%, Certain 95%).

- **Brier score:** the mean of `(p(rating) − correct)²` over rated training answers, where 0 is perfect.
- **Overconfidence:** flagged when "Certain" answers are right less than 80% of the time (claimed 95% minus 15 points), once at least 5 exist.

## Predict, then explain

On about 1 in 6 postflop decisions in Adaptive or Concept mode (*Why questions* toggle), the trainer asks one "why" question before the action buttons unlock. It is never asked in Assessment or in full hands. Hero equity and range equity are computed exactly before the question is shown.

| Template | Question | Truth | Asked when |
|---|---|---|---|
| `pot_odds` | Is calling profitable on pot odds alone? | equity ≥ pot odds | Facing a bet, and \|equity − pot odds\| ≥ 10% |
| `value_bluff` | Is betting mainly for value or as a bluff? | equity ≥ 50% means value | Not facing a bet, solver bets ≥ 50%, and \|equity − 50%\| ≥ 10% |
| `blockers` | Do your cards block the villain's calls or their folds? | sign of the combo's aggressive-action frequency vs. its class | \|gap\| ≥ 25% |
| `range_adv` | Who has the range advantage? | the larger range equity | Range-equity gap ≥ 10% |

- **Choosing a template:** the one for the picked concept comes first.
- **Grading:** the answer is stored as `why` (template, concept, answer, truth, correct) and graded alongside the action. A right "why" with a wrong action, or the reverse, adds a short note.
- **Effect on mastery:** "why" accuracy per concept is blended in with weight 0.15 once there are at least 8 answers.

Both prompts can be turned off and never touch assessments.
