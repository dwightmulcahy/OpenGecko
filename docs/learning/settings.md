# Learning settings (v1)

- **Code:** `src/learning/config.ts`. It holds `LearningConfig`, `DEFAULTS`, `SETTINGS` (the documented ranges), `resolveConfig` (clamping) and `cfg()` (the active config).
- **Dialog:** `src/ui/settings.ts`, opened with the **⚙ Settings** button in the Trainer.
- **Tests:** `tests/unit/learning/settings.test.ts` and `constants.test.ts`.

## How it works

- **One config:** every engine module reads its parameters from `cfg()`, the active `LearningConfig`.
- **Loading:** the player's settings are saved in `LearningProfile.settings.config`, so they follow a signed-in player to other devices. On load they pass through `resolveConfig`.
- **Safe values:** `resolveConfig` drops unknown or wrongly typed values, clamps every numeric setting to its documented range, normalizes the bucket mix and keeps ease in order. Bad input never breaks the trainer; it falls back to the defaults (the `settings.reset` log event).
- **No new hard-coded numbers:** a ratchet test (`constants.test.ts`) counts numeric literals in the other engine modules against `constants.allow.json`. A new hard-coded number fails CI unless it moves into the config, or the allow-list is raised on purpose in review (for example a tagger rule weight).
- **Assessment:** assessments ignore personal settings. They use `DEFAULTS.assessment` and fixed conditions: no prompts, hints or worked examples.

## Simple settings

| Setting | Default | Effect |
|---|---|---|
| Adaptive training | on | Off: Adaptive mode deals uniform random drills (`adaptive.enabled`) |
| Focus | cash and tournament | Format filter (`focus.format`), also in the Trainer bar |
| Sessions | on | Structured sessions with warm-up, main block, close and a summary (`session.structured`) |
| Session length | 20 | 10, 20, 30 or 50 hands (`session.length`) |
| Feedback detail | standard | Short, standard or full (`feedback.detail`) |
| Confidence prompt | on | Guess / Fairly sure / Certain before the verdict (`feedback.confidencePrompt`) |
| Why questions | on (1 in 6) | Predict-then-explain rate (`feedback.predictExplainRate`, 0 = off) |
| Hints | on | Hint button in the help stage (`feedback.hints`) |
| Review intensity | normal | Light: `frequencyMultiplier` 0.7, weak bucket −10 points (to partial and mastered). Normal: 1.0 with the default mix. Intense: 1.4, weak bucket +10 points (from new and mastered). |

## Advanced settings (every numeric parameter)

| Path | Setting | Default | Range | Issue |
|---|---|---|---|---|
| `maxDecisions` | Decision records kept | 3000 | 100–10000 | #16 |
| `logSize` | Log size | 500 | 10–5000 | #16 |
| `selection.buckets.weak` | Bucket mix: weak | 0.4 | 0–1 | #21 |
| `selection.buckets.partial` | Bucket mix: partial | 0.25 | 0–1 | #21 |
| `selection.buckets.new` | Bucket mix: new | 0.2 | 0–1 | #21 |
| `selection.buckets.mastered` | Bucket mix: mastered | 0.1 | 0–1 | #21 |
| `selection.buckets.challenge` | Bucket mix: challenge | 0.05 | 0–1 | #21 |
| `selection.temperature` | Softmax temperature | 0.35 | 0.05–2 | #21 |
| `selection.adaptRate` | Bucket mix adaptation rate (0 = off) | 0.3 | 0–1 | #21 |
| `selection.maxConceptShare` | Max concept share per window | 0.25 | 0.1–1 | #21 |
| `selection.noRepeatKey` | No exact repeat within (hands) | 50 | 1–500 | #21 |
| `selection.noRepeatFamily` | No family repeat within (hands) | 8 | 1–100 | #21 |
| `selection.starveAfter` | Starvation floor after (hands) | 40 | 5–500 | #21 |
| `schedule.frequencyMultiplier` | Review frequency multiplier | 1 | 0.5–2 | #20 |
| `schedule.easeStart` | Starting ease | 2.3 | 1.3–2.8 | #20 |
| `schedule.easeMin` | Minimum ease | 1.3 | 1–2.8 | #20 |
| `schedule.easeMax` | Maximum ease | 2.8 | 1.3–4 | #20 |
| `grading.tolerance` | EV tolerance (share of pot) | 0.005 | 0–0.05 | #18 |
| `grading.minor` | Minor error up to (share of pot) | 0.02 | 0.005–0.1 | #18 |
| `grading.moderate` | Moderate error up to | 0.05 | 0.01–0.2 | #18 |
| `grading.major` | Major error up to | 0.12 | 0.02–0.5 | #18 |
| `leaks.minSamples` | Frequency leak: minimum sample | 12 | 5–100 | #18 |
| `leaks.minGap` | Frequency leak: minimum gap | 0.15 | 0.05–0.5 | #18 |
| `leaks.alpha` | Frequency leak: significance level | 0.05 | 0.001–0.2 | #18 |
| `mastery.priorAlpha` | Mastery prior α | 2 | 0.5–10 | #19 |
| `mastery.priorBeta` | Mastery prior β | 2 | 0.5–10 | #19 |
| `mastery.halfLifeDays` | Recency half-life (days) | 60 | 7–365 | #19 |
| `mastery.decayPerPeriod` | Decay per 30 days | 0.1 | 0–0.5 | #19 |
| `mastery.varietyFamilies` | Families needed for variety | 6 | 1–20 | #19 |
| `mastery.retentionReviewsFor90` | Spaced reviews needed above 90 | 3 | 0–20 | #19 |
| `difficulty.challengeStepAfter` | Challenge: step up after good answers | 3 | 1–10 | #21 |
| `feedback.predictExplainRate` | "Why" question rate | 0.1667 | 0–1 | #26 |
| `feedback.whyMargin` | "Why" minimum truth margin | 0.1 | 0.05–0.5 | #26 |
| `session.length` | Session length (hands) | 20 | 10–50 | #28 |
| `patterns.showEvery` | Show a pattern at most every (hands) | 20 | 1–200 | #24 |
| `drills.tagWeight` | Range drill weight in mastery | 0.3 | 0–1 | #27 |


## Other fixed parameters

Some parameters are part of `LearningConfig` but have no Advanced field, because they are structural or tied to the tests:

- tagger thresholds (`tagger.*`);
- the rest of grading (`grading.*`);
- schedule steps (`schedule.handSteps`, `schedule.daySteps`);
- variation shares (`variation.*`);
- assessment (`assessment.*`);
- session phases (`session.warmup`, `session.closeReviews`, `session.workedBelowConfidence`, `session.helpBelowMastery`);
- pattern detection (`patterns.*`);
- drill grading (`drills.*`).

They can still be overridden programmatically through `resolveConfig`, and each one is clamped or type-checked.
