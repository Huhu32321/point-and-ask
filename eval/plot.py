"""Exact-match rate by question type and condition (grouped bars, min-max whiskers).
Run automatically by core/eval/run.ts as: python eval/plot.py OUT_DIR
"""
import csv
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import PercentFormatter  # noqa: E402

out_dir = sys.argv[1]
rows = list(csv.DictReader(open(os.path.join(out_dir, "summary.csv"), newline="", encoding="utf8")))
by = {(r["condition"], r["metric"]): r for r in rows if r["mean"]}
conds = [c for c in ["image", "data", "both", "som"] if any(k[0] == c for k in by)]
groups = [("exact", "All 20"), ("exact_direct", "Direct\n“this one”"), ("exact_relative", "Relative\n“to its left”"),
          ("exact_ranking", "Ranking\n“largest three”"), ("exact_multiturn", "Multi-turn\n“that one”")]
LABEL = {"image": "Screenshot only", "data": "Data only", "both": "Screenshot + data", "som": "Numbered screenshot + data"}
COLOR = {"image": "#8b95a5", "data": "#d99a3d", "both": "#4f86c6", "som": "#2f9e72"}

fig, ax = plt.subplots(figsize=(7.6, 4.2), dpi=150)
bw = 0.8 / max(1, len(conds))
for j, c in enumerate(conds):
    xs, ys, lo, hi = [], [], [], []
    for i, (m, _) in enumerate(groups):
        r = by.get((c, m))
        if not r:
            continue
        y = float(r["mean"])
        xs.append(i + (j - (len(conds) - 1) / 2) * bw)
        ys.append(y)
        lo.append(y - float(r["min"]))
        hi.append(float(r["max"]) - y)
    ax.bar(xs, ys, bw * 0.92, color=COLOR[c], label=LABEL[c])
    ax.errorbar(xs, ys, yerr=[lo, hi], fmt="none", ecolor="#333", elinewidth=0.8, capsize=2)
    for x, y in zip(xs, ys):
        if y == 0:  # a zero bar is invisible: say so
            ax.text(x, 0.012, "0", ha="center", va="bottom", fontsize=7, color=COLOR[c])
ax.set_xticks(range(len(groups)), [g[1] for g in groups], fontsize=8)
ax.set_ylim(0, 1.05)
ax.yaxis.set_major_formatter(PercentFormatter(1.0))
ax.set_ylabel("Answers that name exactly the right stones")
r0 = next(iter(by.values()))
ax.set_title(f"Referring accuracy by context ({r0['runs']} runs × 20 questions)", loc="left", fontsize=10)
ax.grid(axis="y", color="#e6e8eb")
ax.set_axisbelow(True)
ax.spines[["top", "right"]].set_visible(False)
ax.legend(fontsize=7.5, frameon=False, ncol=2, loc="upper left", bbox_to_anchor=(0, -0.2))
fig.text(0.01, 0.01, "Bar = mean over runs; whiskers = min–max run. 5 questions per type.", fontsize=6.5, color="#6b7280")
fig.tight_layout()
fig.savefig(os.path.join(out_dir, "by_type.png"))
print("wrote", os.path.join(out_dir, "by_type.png"))
