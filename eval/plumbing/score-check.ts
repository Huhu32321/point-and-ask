// Scoring check without a model: feed evaluate() canned replies and compare the scores.
//   npx tsx eval/plumbing/score-check.ts
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { evaluate } from "../task.ts";

const cases = readFileSync("eval/cases.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
const fake = (json: unknown) => (async () => ({ json, text: JSON.stringify(json) })) as any;
function pointOf(caseId: string, stone: number): number[] {
  const m = JSON.parse(readFileSync(`eval/images/${caseId}/meta.json`, "utf8"));
  const b = gunzipSync(readFileSync(`eval/images/${caseId}/ids.bin.gz`));
  const ids = new Uint16Array(b.buffer, b.byteOffset, b.byteLength / 2);
  let sx = 0, sy = 0, n = 0;
  for (let i = 0; i < ids.length; i++) if (ids[i] === stone) { sx += i % m.w; sy += Math.floor(i / m.w); n++; }
  // a pixel of the stone near its mean position
  let best = 0, bd = Infinity;
  for (let i = 0; i < ids.length; i++) if (ids[i] === stone) { const d = (i % m.w - sx / n) ** 2 + (Math.floor(i / m.w) - sy / n) ** 2; if (d < bd) { bd = d; best = i; } }
  return [((best % m.w) / (m.w - 1)) * 1000, (Math.floor(best / m.w) / (m.h - 1)) * 1000];
}
const checks: [string, string, unknown, Record<string, number | null>][] = [
  ["r1 right answer + selection (allowed)", "som", { answer: "x", references: [324, 321] }, { exact: 1, jaccard: 1, halluc: 0 }],
  ["r1 wrong stone", "som", { answer: "x", references: [339] }, { exact: 0, jaccard: 0 }],
  ["k1 two of three", "data", { answer: "x", references: [305, 331] }, { exact: 0, jaccard: 2 / 3 }],
  ["d1 hallucinated id", "both", { answer: "x", references: [327, 9999] }, { exact: 1, halluc: 1 }],
  ["r1 image points -> ids", "image", { answer: "x", references: [], points: [pointOf("r1", 324)] }, { exact: 1 }],
  ["v1 accepted stone", "som", { answer: "x", references: [356] }, { vision_hit: 1, exact: null }],
  ["v1 outside accept", "som", { answer: "x", references: [356, 327] }, { vision_hit: 0 }],
];
let bad = 0;
for (const [name, ctx, reply, want] of checks) {
  const id = name.split(" ")[0];
  const o = await evaluate(byId[id], { name: ctx, context: ctx, provider: "mock" }, fake(reply));
  const ok = Object.entries(want).every(([k, v]) => (v === null ? o.scores[k] == null : Math.abs((o.scores[k] ?? -9) - v) < 1e-9));
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", name, JSON.stringify(o.scores));
}
process.exit(bad ? 1 : 0);
