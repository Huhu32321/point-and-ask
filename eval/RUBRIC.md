# Eval rubric: does the model refer to the right stones?

Fixed before the first run and committed together with `cases.jsonl`. Changing it afterwards means a new version (v2), reported as such.

## Question

When the user points at stones in a 3D wall and asks about them, how often does the model's answer refer to exactly the right stones, depending on what context it gets?

## Conditions (one vision model, same question and history)

| Condition | The model gets | It names stones by |
|---|---|---|
| `image` | screenshot of the view, selection outlined in yellow | image points (0-1000), mapped to stones through the view's ID buffer |
| `data` | the selected stones' measurements and neighbours, and every visible stone's (table) | ids |
| `both` | screenshot + the same data | ids |
| `som` | screenshot with every visible stone's id printed on it (Set-of-Mark, Yang et al. 2023) + the same data | ids |

Model `qwen3.7-plus-2026-05-26`, thinking off, temperature 0, JSON reply (`src/context.ts` builds every request, the same code the page uses). 3 runs per condition.

## Cases (`cases.jsonl`, written by `tools/make-cases.py`)

20 main cases on 4 fixed views (`views.json`, images in `views/`), 5 per type:

| Type | Example | Expected stones |
|---|---|---|
| direct | "How big is this stone?" | the selection |
| relative | "Which stone is directly to the left of this one?" | the neighbour in that direction (`public/data/highwall/graph.json`); only stones with exactly one neighbour that way are used |
| ranking | "Which are the three largest stones in this view?" | computed over stones fully inside the view; k-th and (k+1)-th value differ by at least 10 % |
| multiturn | turn 1 answered correctly in the history, then "And which stone is directly below that one?" | what turn 2 asks about |

Expected ids are computed by these rules from the data, not typed by hand. Adjacency comes from stone outlines within 0.08 scene units (one mortar joint), and direction from centroid offsets, so it is a rule-based reading of "directly left/above" that a person might sometimes judge differently.

2 vision-only cases (`v1`, `v2`) ask about landmarks that are not in the data (the white sign, the door frame). Their accepted stones were chosen by looking at the view images (one annotator). They stand in for "which stone looks most weathered", which has no ground truth here. They are reported separately and are not part of the main numbers.

## Scoring (`eval/task.ts`)

Let A = valid stone ids the reply refers to, minus `allowed_extra` (stones the question itself mentions: the selection, or the stone named in the earlier turn; an answer may repeat them). E = expected ids.

- **exact** = 1 if A = E, else 0. Also split by type (`exact_direct`, ...).
- **jaccard** = |A ∩ E| / |A ∪ E|.
- **halluc** = 1 if the reply names an id that does not exist in the scene (all 22 cases).
- **clarify** = 1 if the model asked for clarification instead of answering (counts as a miss for exact).
- **vision_hit** (vision-only cases) = 1 if A is non-empty and every stone in A is accepted.

Means are over cases per run; the report gives the mean and min–max over 3 runs.

## Expected direction (not a pass/fail threshold)

Screenshot-only should struggle with ranking (no measurements) and data-only with nothing visual. Set-of-Mark is the strongest known baseline for visual referring. The result to report is where each condition lands, by question type.

## Known limits (reported in the README)

- One wall, one model, 20 + 2 questions written by the author; no user study.
- Directions and adjacency are rule-based (see above).
- The point-to-stone mapping in `image` lets a point that lands on a mortar joint count as the nearest stone within 6 px.
