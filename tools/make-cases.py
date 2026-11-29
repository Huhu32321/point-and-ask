"""Write eval/cases.jsonl. Expected stone ids are computed here from the data by the stated rule,
not typed by hand (except the two vision-only cases, which have no data to compute from).

    python tools/make-cases.py

Rules
- direct:    expected = the selection.
- relative:  expected = the neighbour in that direction (graph.json). Only stones with exactly one
             neighbour in that direction are used, so the question has one answer.
- ranking:   over stones fully inside the view; the k-th and (k+1)-th value differ by >= 10 %.
- multiturn: turn 1 is answered correctly in the history; expected = what turn 2 asks about.
- vision:    relation to a non-stone landmark visible only in the image; `accept` lists the
             stones that count (set by looking at the view image), scored as a hit/miss.

`allowed_extra`: stones the question itself mentions (the selection, the earlier referent).
The answer may also list them without penalty; see eval/RUBRIC.md.
"""
import json

st = {s["id"]: s for s in json.load(open("public/data/highwall/stones.json", encoding="utf-8"))["stones"]}
graph = {int(k): v for k, v in json.load(open("public/data/highwall/graph.json", encoding="utf-8"))["neighbours"].items()}
views = json.load(open("eval/views.json", encoding="utf-8"))
CENTRE = (-0.7077243204587145, 0.42108203035064706)  # wall frame minus render frame (meta bbox centre)
DIST, ASPECT = 4.2, 1024 / 683
HALF_H = DIST * 0.41421356  # tan(22.5 deg), vertical fov 45
HALF_W = HALF_H * ASPECT


def full_in_view(view):
    v = views[view]
    tx, ty = v["view"]["target"][0] + CENTRE[0], v["view"]["target"][1] + CENTRE[1]
    out = []
    for i in v["visible"]:
        xs = [p[0] for p in st[i]["outline_wall"]]
        ys = [p[1] for p in st[i]["outline_wall"]]
        if min(xs) >= tx - HALF_W and max(xs) <= tx + HALF_W and min(ys) >= ty - HALF_H and max(ys) <= ty + HALF_H:
            out.append(i)
    return out


def neighbour(i, d):
    ids = [n["id"] for n in graph[i] if n["dir"] == d]
    assert len(ids) == 1, f"stone {i} has {len(ids)} neighbours {d}: not a single answer"
    return ids[0]


def top(view, key, k, largest=True):
    f = (lambda s: s["colour_lab"][0]) if key == "lightness" else (lambda s: s[key])
    ids = sorted(full_in_view(view), key=lambda i: f(st[i]), reverse=largest)
    a, b = f(st[ids[k - 1]]), f(st[ids[k]])
    assert abs(a - b) >= 0.1 * abs(a), f"{view} {key}: rank {k} and {k + 1} too close ({a:.3f} vs {b:.3f})"
    return ids[:k]


def in_view(view, ids):
    for i in ids:
        assert i in views[view]["visible"], f"stone {i} not visible in {view}"
    return ids


cases = []


def add(cid, typ, view, selected, question, expected, allowed_extra=(), history=(), rule="", accept=None):
    in_view(view, list(selected) + list(expected or []) + list(accept or []))
    c = {"id": cid, "type": typ, "view": view, "selected": list(selected), "history": list(history),
         "question": question, "expected": sorted(expected or []), "allowed_extra": sorted(set(allowed_extra) - set(expected or [])), "rule": rule}
    if accept is not None:
        c["accept"] = sorted(accept)
    cases.append(c)


def turn(question, selected, refs, answer):
    return {"question": question, "selected": selected, "reply": {"answer": answer, "references": refs}}


# ---------- direct: "this" = what I point at ----------
add("d1", "direct", "upper-left", [327], "How big is this stone?", [327], rule="selection")
add("d2", "direct", "right", [238], "What can you tell me about this one?", [238], rule="selection")
add("d3", "direct", "left-middle", [151, 186], "Compare these two stones.", [151, 186], rule="selection")
add("d4", "direct", "lower-left", [95], "Is this stone darker or lighter than the wall around it?", [95], rule="selection")
add("d5", "direct", "right", [228, 232, 256], "Which stones am I pointing at?", [228, 232, 256], rule="selection")

# ---------- relative position ----------
add("r1", "relative", "upper-left", [321], "Which stone is directly above this one?", [neighbour(321, "above")], [321], rule="neighbour above")
add("r2", "relative", "left-middle", [151], "Which stone is directly to the right of this one?", [neighbour(151, "right")], [151], rule="neighbour right")
add("r3", "relative", "right", [232], "Which stone is directly to the left of this one?", [neighbour(232, "left")], [232], rule="neighbour left")
add("r4", "relative", "lower-left", [66], "Which stone is directly below this one?", [neighbour(66, "below")], [66], rule="neighbour below")
add("r5", "relative", "upper-left", [305], "Which stones touch this one?", [n["id"] for n in graph[305]], [305], rule="all neighbours")

# ---------- attribute ranking (no selection) ----------
add("k1", "ranking", "upper-left", [], "Which are the three largest stones in this view?", top("upper-left", "face_area", 3), rule="top 3 face_area, fully in view")
add("k2", "ranking", "left-middle", [], "Which stone in this view is the darkest?", top("left-middle", "lightness", 1, largest=False), rule="min L*, fully in view")
add("k3", "ranking", "right", [], "Which stone in this view is the tallest?", top("right", "height", 1), rule="max height, fully in view")
add("k4", "ranking", "lower-left", [], "Which stone in this view is the widest?", top("lower-left", "width", 1), rule="max width, fully in view")
add("k5", "ranking", "right", [], "Which two stones in this view differ most in colour from the rest of the wall?", top("right", "colour_delta_e", 2), rule="top 2 colour_delta_e, fully in view")

# ---------- multi-turn: resolve "that one" / "it" through the history ----------
x = neighbour(327, "below")
add("m1", "multiturn", "upper-left", [327], "And which stone is directly below that one?", [neighbour(x, "below")], [327, x],
    [turn("Which stone is directly below this one?", [327], [x], f"Stone {x} is directly below stone 327.")], rule="below(below(327))")
x = neighbour(151, "right")
add("m2", "multiturn", "left-middle", [151], "What about the stone above that one?", [neighbour(x, "above")], [151, x],
    [turn("Which stone is directly to the right of this one?", [151], [x], f"Stone {x} is directly to the right of stone 151.")], rule="above(right(151))")
x = neighbour(230, "below")
add("m3", "multiturn", "right", [230], "How wide is it?", [x], [230],
    [turn("Which stone is directly below this one?", [230], [x], f"Stone {x} is directly below stone 230.")], rule="'it' = the stone just named")
x = neighbour(41, "below")
add("m4", "multiturn", "lower-left", [41], "And the stone to the left of that one?", [neighbour(x, "left")], [41, x],
    [turn("Which stone is directly below this one?", [41], [x], f"Stone {x} is directly below stone 41.")], rule="left(below(41))")
x = top("right", "height", 1)[0]
add("m5", "multiturn", "right", [], "Which stone is directly below it?", [neighbour(x, "below")], [x],
    [turn("Which stone in this view is the tallest?", [], [x], f"Stone {x} is the tallest stone in this view.")], rule="below(tallest)")

# ---------- vision-only (reported separately): landmarks that are not in the data ----------
add("v1", "vision", "upper-left", [], "Which stones border the white sign on its left side?", None,
    rule="stones touching the sign's left edge, by inspection of eval/views/upper-left.jpg", accept=[282, 285, 290, 356, 373])
add("v2", "vision", "right", [], "Which stones form the left side of the door frame?", None,
    rule="dressed stones of the door jamb at the left of the view, by inspection of eval/views/right.jpg", accept=[210, 213, 222, 225])

with open("eval/cases.jsonl", "w", encoding="utf-8") as f:
    for c in cases:
        f.write(json.dumps(c, ensure_ascii=False) + "\n")
for c in cases:
    print(c["id"], c["type"], c["selected"], "->", c.get("expected") or c.get("accept"), "| allowed", c["allowed_extra"])
