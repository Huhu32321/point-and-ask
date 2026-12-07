# Point and Ask

Point at stones in a 3D model of a masonry wall, ask an AI about "this one" or "the one to its left", and see the stones it means highlighted in 3D.

**[Open the online demo](https://huhu32321.github.io/point-and-ask/)** (replay mode: a five-step guided tour with recorded model answers; pointing, box selection and the 3D view all work, no API key needed).

**[Watch the 1.5-minute video](https://youtu.be/uQk0awrF0Ck)** (narrated walkthrough of the demo and the main result).

![Guided tour: pointing at stones, follow-up references and box selection, with the answers highlighted on the wall](docs/demo.gif)

## Why

Talking to an AI about a 3D scene needs a shared reference: when the user says "this stone", the model has to know which one, and when the model says "the one above it", the user has to see which one. This prototype makes both directions explicit: the user's pointing is sent to the model, and the model must answer with stone ids that the viewer highlights. The question it measures is **which context lets the model refer to the right objects: a screenshot, structured data, or both, with or without ids drawn on the image (Set-of-Mark, Yang et al., 2023)?**

## Result

20 referring questions on 4 fixed views of the wall, 5 per type, 3 runs per condition. Expected stones are computed from the data by fixed rules; questions, rules and scoring were committed before the first run ([`eval/RUBRIC.md`](eval/RUBRIC.md), [`eval/cases.jsonl`](eval/cases.jsonl)).

![Exact-match rate by question type and context](docs/by_type.png)

| Context sent with the question | All 20 | Direct "this one" | Relative "to its left" | Ranking "largest three" | Multi-turn "that one" | Hallucinated ids |
|---|---|---|---|---|---|---|
| Screenshot only | 0.40 | **1.00** | 0.60 | 0.00 | 0.00 | 0 |
| Structured data only | 0.63 (0.60–0.65) | 0.80 | **1.00** | 0.33 (0.20–0.40) | 0.40 | 0 |
| Screenshot + data | 0.65 | 0.80 | **1.00** | 0.20 | **0.60** | 0 |
| Numbered screenshot + data (Set-of-Mark) | **0.70** | 0.80 | **1.00** | **0.40** | **0.60** | 0 |

Exact match of the referenced stone set, mean over 3 runs (range shown where runs differ). Model `qwen3.7-plus-2026-05-26`, thinking off, temperature 0. In screenshot-only mode the model cannot see ids, so it answers with image points that are mapped to stones through the view's ID buffer.

**Reading it.**

- **Structure decides relational questions.** With the adjacency data, "the stone to its left / above / touching it" is right every time; from pixels alone it is right 3 times in 5.
- **Pixels alone cannot carry a conversation.** In screenshot-only mode the earlier answer's stones exist only as words, so every follow-up ("and the one below that?") fails. Ids in the context fix most of it.
- **Set-of-Mark helps most overall** (0.70), mainly on ranking, but no condition is reliable on ranking (see below).
- **No condition invented stone ids** (0 of 264 replies).
- **The model almost never asks back.** It asked for clarification only with data alone (11 % of replies) and never when it had the image. When asked "Is this one a later repair?" with nothing selected, it picked a stone itself rather than asking which one.

**Where the misses come from.**

- *Ranking, partly my case design.* The rule ranks only stones *fully* inside the frame, but the data table lists every visible stone, including ones cut by the frame edge; all conditions picked those (e.g. a tall door-jamb stone half out of view). Re-scored **post hoc** (not preregistered) with "in view" = every visible stone, ranking exact becomes 0.20 / 0.53 / 0.40 / 0.60 for the four conditions ([`tools/posthoc-ranking.py`](tools/posthoc-ranking.py)).
- *"It" goes to the selection.* "How wide is it?", asked after the model named a neighbour, was resolved to the stone still selected in every condition. Both readings are defensible; the current selection outweighs the conversation.
- *Direct, strict scoring.* "What can you tell me about this one?" was answered correctly but also mentioned the neighbouring stones, which exact match counts as wrong.

Two extra vision-only questions (stones next to a sign and the door frame, which are not in the data) were answered best with the screenshot alone (5 of 6) and worst with data alone (0 of 6), as expected; they are not in the table.

Limits: one wall, one model, 20 questions written by the author, rule-based adjacency and directions, no user study.

## Run it

```bash
npm install
cp .env.example .env     # LLM_PROVIDER=qwen + DASHSCOPE_API_KEY (any vision provider in core/llm works)
npm run proxy            # terminal 1: key stays in this local proxy
npm run dev              # terminal 2: http://localhost:5175
```

- Click a stone to point at it, Shift-click to add, Shift-drag to box-select; drag to orbit, scroll to zoom.
- *Context sent* switches between the four conditions; *What the AI got* shows the exact images and text of the last request.
- `?mode=replay` is the online version; `&demo=1` is the screen-recording layout with captions.
- Eval: `npm run eval` (≈ 50 min). Images per case are pre-rendered in `eval/images/` by `tools/render-cases.mjs`; `npx tsx eval/plumbing/score-check.ts` checks the scoring without a model.

## How it works

```
click / box ──► ID-buffer pick (stone id per pixel) ──► selection
question ──► context pack (src/context.ts, shared by page and eval)
              screenshot with selection outlined │ + ids drawn (Set-of-Mark)
              selected stones + visible stones: size, colour, position, neighbours
              conversation so far, with the stones each answer referred to
         ──► local proxy ──► vision model ──► JSON {answer, references[], points?, clarify?}
         ──► highlight + label referenced stones, fly the camera to them; flash clarify candidates
```

![One eval view in the Set-of-Mark condition: every visible stone's id drawn on the screenshot](docs/som-example.jpg)

| Path | What |
|---|---|
| `src/scene.ts` | point-cloud wall, per-stone marks, ID buffer, screenshots, Set-of-Mark labels, fly-to |
| `src/context.ts` | the four context packs, reply schema, point-to-stone mapping |
| `src/main.ts` | the page: pointing, conversation, references in 3D, guided tour / replay |
| `tools/build-graph.py` | stone adjacency from outlines (within 0.08 scene units, one mortar joint) |
| `tools/make-cases.py` | eval questions with rule-computed answers |
| `eval/` | cases, views, rubric, task, plot |

## Limits and next questions

- **When should the assistant ask back?** It almost never asks for clarification, even when "this" has no referent. What signals (selection state, gaze, conversation) should make it ask, and how often is that worth an interruption?
- **Selection versus conversation.** Which should win when they disagree, and can the interface show the user which one the model used before it answers?
- **Beyond segmented objects.** This wall is already split into stones. Many scenes (a Gaussian-splat room, a scan of an artefact) are not. Can region-level pointing and answers work without an object list?
- **Experts in the loop.** A conservator or a mason discussing a real wall would point, sketch and disagree. How should such a shared spatial context be designed for them, and how is it evaluated with real users?

## Credits

- Wall data (point cloud, per-stone segmentation and measurements): [stone-by-stone](https://github.com/Huhu32321/stone-by-stone) (highwall scene).
- Yang, Zhang, Li, Zou, Li, Gao. *Set-of-Mark Prompting Unleashes Extraordinary Visual Grounding in GPT-4V.* arXiv 2310.11441, 2023.
- [three.js](https://threejs.org) (MIT).

## License

MIT, see [LICENSE](LICENSE).
