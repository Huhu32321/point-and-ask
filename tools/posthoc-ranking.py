"""POST-HOC (not preregistered): re-score the ranking cases with "in this view" = every visible
stone (as listed in the data table the model receives), instead of only stones fully inside the
frame. Uses the recorded replies; no new model calls.

    python tools/posthoc-ranking.py eval/out/<run>
"""
import csv
import json
import statistics
import sys

run = sys.argv[1]
st = {s["id"]: s for s in json.load(open("public/data/highwall/stones.json", encoding="utf-8"))["stones"]}
cases = {c["id"]: c for c in map(json.loads, open("eval/cases.jsonl", encoding="utf-8"))}
SPEC = {"k1": ("face_area", 3, True), "k2": ("lightness", 1, False), "k3": ("height", 1, True), "k4": ("width", 1, True), "k5": ("colour_delta_e", 2, True)}


def val(i, key):
    return st[i]["colour_lab"][0] if key == "lightness" else st[i][key]


new_exp = {}
for cid, (key, k, largest) in SPEC.items():
    vis = json.load(open(f"eval/images/{cid}/meta.json"))["visible"]
    new_exp[cid] = sorted(sorted(vis, key=lambda i: val(i, key), reverse=largest)[:k])
    print(cid, "preregistered", cases[cid]["expected"], "-> all visible", new_exp[cid])

rows = [r for r in csv.DictReader(open(f"{run}/results.csv", encoding="utf-8")) if r["case"] in SPEC]
out = {}
for cond in ["image", "data", "both", "som"]:
    per_run = []
    for run_i in ["1", "2", "3"]:
        xs = []
        for r in rows:
            if r["condition"] != cond or r["run"] != run_i:
                continue
            refs = set(json.loads(r["extra"])["refs"]) - set(cases[r["case"]]["allowed_extra"])
            xs.append(1 if refs == set(new_exp[r["case"]]) else 0)
        per_run.append(sum(xs) / len(xs))
    out[cond] = (statistics.mean(per_run), min(per_run), max(per_run))
    print(f"{cond:6} ranking exact (post-hoc): {out[cond][0]:.2f} ({out[cond][1]:.2f}-{out[cond][2]:.2f})")
json.dump(out, open(f"{run}/posthoc_ranking.json", "w"), indent=1)
