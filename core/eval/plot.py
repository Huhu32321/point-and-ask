"""matplotlib version of the eval charts: one bar chart per metric.
Called by run.ts when python + matplotlib exist.
Usage: python plot.py summary.csv OUT_DIR
"""
import csv
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import PercentFormatter  # noqa: E402

src, out_dir = sys.argv[1], sys.argv[2]
with open(src, newline="", encoding="utf8") as f:
    rows = [r for r in csv.DictReader(f) if r["mean"]]

for metric in dict.fromkeys(r["metric"] for r in rows):
    rs = [r for r in rows if r["metric"] == metric]
    names = [r["condition"] for r in rs]
    mean = [float(r["mean"]) for r in rs]
    lo = [m - float(r["min"]) for m, r in zip(mean, rs)]
    hi = [float(r["max"]) - m for m, r in zip(mean, rs)]

    fig, ax = plt.subplots(figsize=(6.4, 3.8), dpi=150)
    ax.bar(names, mean, color="#3b6fd8", width=0.55, yerr=[lo, hi], capsize=6, ecolor="#1c1f24")
    for i, m in enumerate(mean):
        ax.text(i, min(m + hi[i] + 0.03, 1.02), f"{m * 100:.0f}%", ha="center", fontsize=9)
    ax.set_ylim(0, 1.08)
    ax.yaxis.set_major_formatter(PercentFormatter(1.0))
    ax.set_title(f"{metric} by condition (n={rs[0]['runs']} runs × {rs[0]['cases']} cases)", loc="left", fontsize=11)
    ax.spines[["top", "right"]].set_visible(False)
    ax.grid(axis="y", color="#e6e8eb")
    ax.set_axisbelow(True)
    fig.text(0.01, 0.01, "Bar = mean across runs; whisker = min–max run.", fontsize=7, color="#6b7280")
    fig.tight_layout()
    path = os.path.join(out_dir, f"chart-{metric}.png")
    fig.savefig(path)
    plt.close(fig)
    print(f"wrote {path}")
