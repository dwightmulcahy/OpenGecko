# ICM push/fold: comparison with published results

OpenGecko's push/fold solver (`src/engine/pushfold.ts`) was checked against published push/fold equilibria for 3-handed play. All figures are **% of hands** (by combos) unless stated.

## Setup

Reference spot used throughout: three players with **10 bb each** (counted before the blinds), blinds 0.5/1, no antes, payouts **50/30/20**. OpenGecko model: Malmuth–Harville ICM, a 169×169 all-in equity table with card removal, and fictitious play (400 iterations in the app; 2,000 shown for reference). Split pots count as half a win. Since #14 the BB may overcall a BTN shove that the SB called: the 3-way all-in, with side pots, is valued from the three pairwise equities (product model).

## 1. TrainingSharks: ICM push/fold charts, 3-handed 50/30/20

Source: [trainingsharks.com/push-fold/icm](https://trainingsharks.com/push-fold/icm). It uses the same simplifications as OpenGecko: Malmuth–Harville, no antes, equal stacks counted before blinds, no 3-way all-ins, and ties as half a win. It is solved with CFR+ over a 169×169 matrix (200k runouts per matchup).

| SB vs BB after the BTN folds | Published | OpenGecko (400 it.) | OpenGecko (2,000 it.) |
|---|---|---|---|
| SB shove, ICM | 64.5% | 64.8% | 64.7% |
| BB call, ICM | 23.3% | 23.4% | 23.3% |
| BB equity needed to call, ICM | 52.4% | 52.4% | 52.4% |
| SB shove, chip EV | 58.3% | 58.3% | 58.3% |
| BB call, chip EV | 37.4% | 37.5% | 37.4% |
| BB equity needed to call, chip EV | 45.0% | 45.0% | 45.0% |

All within 0.3 points. The chip-EV pair (58.3% / 37.4%) is also the well-known heads-up Nash result at 10 bb, which is what SB vs BB reduces to under chip EV.

## 2. HoldemResources Calculator, 3-handed 50/30/20, as quoted on 2+2

Source: a Two Plus Two thread, [3 handed unexploitable shoves](https://forumserver.twoplustwo.com/23/no-limit-tournaments/3-handed-unexploitable-shoves-1311066/), quoting HoldemResources for 2,000-chip stacks at 100/200 (10 bb each), 50/30/20: BTN push 27%, SB call 7.1%, BB overcall 1.8%.

| BTN first in | HoldemResources | OpenGecko (400 it.) | OpenGecko (2,000 it.) |
|---|---|---|---|
| BTN push, ICM | 27% | 25.2% | 25.0% |
| SB call vs BTN, ICM | 7.1% | 7.1% | 6.8% |
| BB overcall after SB calls | 1.8% | 2.5% | 2.2% |

The SB call matches, and the BB overcall is close (2.2–2.5% vs 1.8%). The BTN shove stays about 2 points tighter.

Adding overcalls barely moved it: without them, OpenGecko gives 25.1% and 24.4%. So the remaining gap isn't the overcall. The likely causes are two simplifications that don't exist in HoldemResources:
- Card removal is only applied between the two players in a pot, not against the third.
- The 3-way pot equity comes from the product model rather than exact enumeration.

A small gap of this size usually changes only a few borderline hands.

## Verdict

- **Blind vs blind (SB first in, BB call):** matches a published solver with the same model to within 0.3 points, under both ICM and chip EV, including the break-even equities.
- **BTN first in:** within about 2 points of HoldemResources. The SB call against a BTN shove matches, and the BB overcall is within 0.7 points.
- **Convergence:** 400 iterations (the app's setting, ~0.4 s) are within about 0.7 points of 2,000 iterations.

A regression test (`tests/unit/pushfold.test.ts`) pins the TrainingSharks figures so solver changes can't drift silently.
