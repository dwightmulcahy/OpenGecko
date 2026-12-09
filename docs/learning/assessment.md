# Assessment pool and unseen-spot metrics (v1)

- **Code:** `src/learning/assessment.ts`, which is pure.
- **Parameters:** `config.assessment`.
- **Tests:** `tests/unit/learning/assessment.test.ts`.

## Held-out partition

`isHeldOut(familyKey)` hashes `poolVersion | familyKey` (FNV-1a with a finalizer) into [0, 1) and reserves the lowest **15%** for assessment. Bumping `poolVersion` draws a new pool.

- **Training never uses held-out families.** This applies to preflop hand-class sampling, push/fold preset × node × stack band, postflop walks, and every variation (`preflopVariation` rejects them).
- **Assessments use only held-out families,** and only ones the player has never met (`seenFamilies`). `pickFamily(candidates, source, seen)` enforces both rules.

## An assessment

- **Size:** 30 spots, planned by `planAssessment`. The catalog entries are shuffled and sampled systematically in proportion to the mean taxonomy importance of their concepts. Weighting is by importance, **not** by the player's weaknesses.
- **Postflop:** postflop entries are included only when a tree is loaded. An entry with no fresh held-out family is replaced by another preflop or push/fold entry.
- **Conditions:**
  - no animation and no hints;
  - no feedback until the end;
  - decision time is recorded;
  - no adaptive weighting.
- **Separate records:** answers are stored with `source: 'assessment'` and an `assessmentId`. They are left out of the rating, training stats, scheduler, selector bucket stats and pick history.
- **Effect on mastery:** they feed only the transfer term `T`. The training estimate `p` ignores them.
- **When it's offered** (`assessmentDue`):
  - a baseline after 20 training hands;
  - then after 7 days (with some training since) or 300 training hands;
  - always optional, from the stats panel or the *Assessment* mode.

## Metrics

| Function | Reports |
|---|---|
| `assessmentResults` | For each assessment: normalized EV loss and quality per decision, each with a 95% bootstrap interval (1,000 resamples), grade counts, and mean decision time |
| `transferGaps` | Per concept, tag-weighted training quality minus unseen quality. A gap ≥ 15 points with 8 or more samples on each side raises a **memorization warning**. |
| `trainingVsUnseen` | Overall training vs. unseen quality. Shown in the stats panel ("Unseen spots") and in the assessment summary. |

## Tests

- The partition takes about 15% of the preflop and push/fold family spaces, it is deterministic, and changing `poolVersion` redraws it.
- Training and assessment never share a family. Training generators and variations stay out of the partition, and assessment stays inside it.
- Assessments never repeat a seen family.
- Plans match the importance-weighted target: χ²(4) < 18.47 over 400 seeded runs.
- Simulated learners:
  - a memorizer's unseen results stay flat and the gap warning appears;
  - a genuine improver gets better on unseen spots and gets no warning.
- Assessment answers don't change bucket stats, pick history or mastery's `p`, only `T`.
