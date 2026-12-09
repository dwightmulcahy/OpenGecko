# Learning dashboard (v1)

- **Data:** `src/learning/dashboard.ts`. `buildDashboard(profile, now, rng)` builds every panel's data, and `drilldown(concept, profile, now)` builds the concept detail. Both are pure.
- **View:** `src/ui/progress.ts`, the Trainer's **Progress** mode. Charts are plain SVG.
- **Tests:** `tests/unit/learning/dashboard.test.ts`, plus smoke tests.

## Panels

| Panel | Data |
|---|---|
| Overview | Training mastery (decision-weighted mean with a confidence band and its n), EV loss over the last 100 decisions, the last assessment score with its 95% range, transfer gap, reviews due |
| Mastery by concept | Bars colored by level, a whisker of ±(1 − confidence) × 25, the 14-day trend and n. Low-confidence rows are greyed out and labeled "not enough data". |
| Position × street | Training quality per hero position and street, with n |
| Accuracy by street / by format | Share of optimal or acceptable answers, with n |
| EV loss per week | **Separate, labeled lines** for training (solid) and unseen spots (dashed) |
| Most frequent / most expensive mistakes | Grouped by decision family, with a *Review* button that opens Review mistakes, or Concept mode |
| Improving / declining | The largest 14-day mastery changes, among concepts with enough confidence |
| Retention | Share of day-step reviews answered acceptable or better |
| Upcoming reviews | Items due per day over 14 days (hand-step items count as today) |
| Sessions | Date, main mode, hands, accuracy, EV loss |
| Assessments | Score with its 95% range, hands, EV loss |

**Drill-down:** clicking a concept shows the `explainMastery` lines and **exactly** the decisions behind the score (the same set `evidenceFor` uses, with assessment answers marked "unseen"). They can be filtered by grade and spot family. Each training decision has a *Replay* button that opens it in History.

**Honest numbers:** percentages show their n, and training and unseen numbers are never combined into one figure.

## Performance and layout

- **Speed:** `buildDashboard` handles 5,000 decisions in under 100 ms (tested).
- **Phones:** at 390 px the panels stack, tables scroll inside their own box, and the Trainer's mode bar wraps. A smoke test checks that nothing scrolls sideways.
