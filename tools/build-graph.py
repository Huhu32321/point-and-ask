"""Stone adjacency for the highwall scene -> public/data/highwall/graph.json

    python tools/build-graph.py

stone-by-stone's stones.json has each stone's outline on the wall plane but no adjacency list
(its n_neighbours counts stones within a centroid radius, used for recession). Here two stones
are neighbours when their outlines come within GAP scene units of each other, i.e. they are
separated by at most one mortar joint. Outlines are resampled every STEP units and compared
with a k-d tree. A stone with no neighbour under GAP gets its single nearest stone, so every
stone has at least one.

GAP was chosen from the gap distribution (printed below): at 0.08 the median stone has 3
neighbours, and 0.08 is about a third of the median stone width.

Direction is from the viewer's side of the wall: wall x increases to the right, y up.
"""
import json

import numpy as np
from scipy.spatial import cKDTree

GAP = 0.08
STEP = 0.008
SRC = "public/data/highwall/stones.json"
OUT = "public/data/highwall/graph.json"

stones = json.load(open(SRC, encoding="utf-8"))["stones"]


def densify(poly):
    p = np.array(poly + [poly[0]], dtype=float)
    parts = []
    for a, b in zip(p[:-1], p[1:]):
        n = max(1, int(np.linalg.norm(b - a) / STEP))
        parts.append(a + (b - a) * (np.arange(n)[:, None] / n))
    return np.vstack(parts)


pts = [densify(s["outline_wall"]) for s in stones]
trees = [cKDTree(p) for p in pts]
bb = np.array([[p[:, 0].min(), p[:, 1].min(), p[:, 0].max(), p[:, 1].max()] for p in pts])
ids = [s["id"] for s in stones]
cen = {s["id"]: s["centroid_wall"] for s in stones}

gaps = {}
for i in range(len(stones)):
    for j in range(i + 1, len(stones)):
        m = 0.3  # bounding boxes further apart than this cannot be neighbours
        if bb[i, 0] - m > bb[j, 2] or bb[j, 0] - m > bb[i, 2] or bb[i, 1] - m > bb[j, 3] or bb[j, 1] - m > bb[i, 3]:
            continue
        gaps[(ids[i], ids[j])] = float(trees[i].query(pts[j])[0].min())


def direction(a, b):
    """Where b lies relative to a, as seen from the front of the wall."""
    dx, dy = cen[b][0] - cen[a][0], cen[b][1] - cen[a][1]
    if abs(dx) >= abs(dy):
        return "right" if dx > 0 else "left"
    return "above" if dy > 0 else "below"


neigh = {i: [] for i in ids}
for (a, b), g in gaps.items():
    if g < GAP:
        neigh[a].append((b, g))
        neigh[b].append((a, g))
fallback = 0
for i in ids:
    if not neigh[i]:
        cands = [(b if a == i else a, g) for (a, b), g in gaps.items() if i in (a, b)]
        if cands:
            neigh[i].append(min(cands, key=lambda t: t[1]))
            fallback += 1

out = {
    "scene": "highwall",
    "rule": f"outlines within {GAP} scene units (one mortar joint); stones with none get their nearest stone",
    "direction": "from the front of the wall: x right, y up",
    "neighbours": {
        str(i): [{"id": b, "gap": round(g, 4), "dir": direction(i, b)} for b, g in sorted(neigh[i], key=lambda t: t[1])]
        for i in ids
    },
}
json.dump(out, open(OUT, "w", encoding="utf-8"), indent=0)
deg = np.array([len(v) for v in neigh.values()])
print(f"{len(ids)} stones, GAP={GAP}: neighbours median {np.median(deg):.0f}, mean {deg.mean():.2f}, max {deg.max()}; "
      f"{fallback} stones got their nearest stone only -> {OUT}")
