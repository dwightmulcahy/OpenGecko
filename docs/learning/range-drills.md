# Range painting and frequency estimation (v1)

- **Code:** `src/learning/rangedrills.ts`, which is pure.
- **Tests:** `tests/unit/learning/rangedrills.test.ts`.

These are two range-level drills. The selector serves them as decision classes of their concepts (`pf.open_range`, `pf.blind_defense`, `pf.call_vs_open`, `post.cbet`, `post.value_bet`, `post.bluff_select`). They also have their own *Range drills* option in the Drill filter.

| Source | Drills |
|---|---|
| Preflop chart spots | Paint, or estimate, the opening range; for facing-an-open spots, the continuing range (3-bet or call), or the 3-bet range alone about a third of the time |
| A loaded solver tree | The betting range of the player acting first at its first decision |

## Frequency estimation

The player sets a 0–100% slider (arrow keys move it, Enter submits).

- **Truth** (`frequencyTruth`): the reach-weighted frequency of the asked actions at the node. Chart spots weight every combo equally.
- **Grade:** within ±5 points is optimal, ±10 acceptable, ±20 minor, and beyond that moderate.
- **Feedback** (`groupBreakdown`): the true number plus a breakdown by hand group: pairs / suited / offsuit preflop, or two pair or better / one pair / air and draws on a board.

## Range painting

The player paints the 13×13 grid by click or drag (works with touch) or with the arrow keys and Space; Enter submits.

- **Truth** (`classTruth`): the reach-weighted average frequency of the asked actions per class. For charts this is the resolved chart; for trees it is the solver's per-hand strategy and reach.
- **Score** (`scorePaint`): `1 − Σ|painted − truth|·combos / Σ combos`.
  - **Combo weighting:** an offsuit class (12 combos) weighs 3× a suited one (4).
  - **Denominator:** the combos of every class that is painted or played. The issue specified all combos, but then an empty grid would score about 90% on a tight range, so this departs from it.
  - **Mixed classes:** 30–70% classes count as correct either way.
  - **Symmetric:** for pure truths, swapping painted and truth gives the same score.
- **Error counts:** combos included that should be out, and combos left out that belong.
- **Grade:** overlap ≥ 90% is optimal, ≥ 80% acceptable, ≥ 65% minor, ≥ 50% moderate, otherwise major.
- **Feedback:** a diff grid in four colors (correct, should include, should exclude, mixed) with the true frequency as a bar, plus the biggest misses.

## Records

- Results are saved as `DecisionRecord`s with `scenario.kind: 'range' | 'frequency'`.
- The grade is set by the drill, and the concept tags carry **weight 0.3**, so painting adds to mastery but can't replace real decisions.
- The tagger never re-tags these records.
- They appear in the Progress dashboard by concept and enter the review schedule like any miss.
- They are never part of assessments.
