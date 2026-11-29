/**
 * Batch eval.  npm run eval -- [--n 3] [--task eval/task.ts] [--cases eval/cases.jsonl]
 *                             [--conditions eval/conditions.json] [--out eval/out]
 *                             [--record eval/recordings] [--replay eval/recordings]
 *
 * Every case x condition is run N times (temperature 0). Writes to eval/out/<timestamp>/:
 *   results.csv   one row per case x condition x run
 *   summary.csv   per condition x metric: mean over runs (each run = mean over cases), min/max run, valid count
 *   meta.json     date, model versions seen, cost estimate, cases file hash + git commit (= preregistration)
 *   chart-<metric>.svg  always (pure Node); chart-<metric>.png too if python + matplotlib are found
 *   If the task folder has plot.py, it is run as: python plot.py <outDir>
 *
 * A task module (eval/task.ts) has one of two shapes:
 *
 *   Simple (one request, one score per case):
 *     export const schema?: zod schema
 *     export function buildRequest(c, cond): ChatOptions
 *     export function score(c, r: ChatResult): number            // 0..1
 *
 *   Full (any number of calls, several metrics):
 *     export async function evaluate(c, cond, ask): Promise<EvalOutcome>
 *       ask(opts) = chat() through the eval transport (recorded, replayable)
 *       return { scores: { utility: 1, leakage: 0 }, answer, extra }
 *       A metric set to null (e.g. the call failed) is left out of the means and counted as invalid.
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chat, type ChatOptions, type ChatResult } from "../llm/chat.ts";
import { directTransport, loadRecordings, Recorder } from "../replay/node.ts";
import { renderBarChartSvg } from "./plot-svg.ts";

export type Case = { id: string; [k: string]: unknown };
export type Condition = { name: string; provider?: string; model?: string; [k: string]: unknown };
export type Ask = <S extends import("zod").ZodType | undefined = undefined>(opts: ChatOptions<S>) => Promise<ChatResult<S extends import("zod").ZodType ? import("zod").infer<S> : unknown>>;
export interface EvalOutcome {
  scores: Record<string, number | null>;
  answer?: string;
  error?: string;
  extra?: Record<string, unknown>;
}
export interface Task {
  schema?: import("zod").ZodType;
  buildRequest?(c: Case, cond: Condition): ChatOptions<any> | Promise<ChatOptions<any>>;
  score?(c: Case, r: ChatResult<any>): number;
  evaluate?(c: Case, cond: Condition, ask: Ask): Promise<EvalOutcome>;
}

const { values: a } = parseArgs({
  options: {
    n: { type: "string", default: "3" },
    task: { type: "string", default: "eval/task.ts" },
    cases: { type: "string", default: "eval/cases.jsonl" },
    conditions: { type: "string", default: "eval/conditions.json" },
    out: { type: "string", default: "eval/out" },
    record: { type: "string", default: "eval/recordings" },
    replay: { type: "string" },
  },
});

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);

function git(args: string[], cwd: string): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function main() {
  const N = Number(a.n);
  const casesPath = resolve(a.cases!);
  const casesText = await readFile(casesPath, "utf8");
  const cases: Case[] = casesText.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const conditions: Condition[] = JSON.parse(await readFile(resolve(a.conditions!), "utf8"));
  const taskPath = resolve(a.task!);
  const task: Task = await import(pathToFileURL(taskPath).href);
  if (!task.evaluate && !(task.buildRequest && task.score)) throw new Error("task must export evaluate() or buildRequest()+score()");

  // Preregistration check: cases file must be committed and unchanged.
  const casesDir = dirname(casesPath);
  const commit = git(["log", "-1", "--format=%H %cI", "--", casesPath], casesDir);
  const dirty = git(["status", "--porcelain", "--", casesPath], casesDir);
  const prereg = commit && !dirty ? { commit: commit.split(" ")[0], committedAt: commit.split(" ")[1] } : null;
  if (!prereg) console.warn("WARNING: cases file is not committed (or has local edits) — this run is NOT preregistered.");

  const replayOnly = !!a.replay;
  const transport = directTransport({
    recorder: replayOnly ? null : new Recorder(resolve(a.record!)),
    recordings: replayOnly ? await loadRecordings(resolve(a.replay!)) : undefined,
    replayOnly,
  });

  // Every chat() during a case is tracked so cost / models / latency cover judge calls too.
  const models = new Set<string>();
  let totalCost = 0;
  let costUnknown = false;
  let calls: ChatResult<any>[] = [];
  const ask: Ask = async (opts) => {
    const r = await chat(transport, { temperature: 0, ...opts });
    calls.push(r);
    if (r.model) models.add(r.model);
    if (r.costUsd === null) costUnknown = true;
    else totalCost += r.costUsd;
    return r as any;
  };

  const runOne = async (c: Case, cond: Condition): Promise<EvalOutcome> => {
    if (task.evaluate) return task.evaluate(c, cond, ask);
    const r = await ask({ jsonSchema: task.schema, ...(await task.buildRequest!(c, cond)) });
    return { scores: { score: r.error ? 0 : task.score!(c, r) }, answer: r.json !== undefined ? JSON.stringify(r.json) : r.text, error: r.error ? `${r.error.code}: ${r.error.message}` : undefined };
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(a.out!, stamp);
  await mkdir(outDir, { recursive: true });

  const metrics = new Set<string>();
  type Row = { cond: string; caseId: string; run: number; o: EvalOutcome; c: ChatResult<any>[] };
  const rows: Row[] = [];
  const total = conditions.length * N * cases.length;

  for (const cond of conditions) {
    for (let run = 0; run < N; run++) {
      for (const c of cases) {
        calls = [];
        let o: EvalOutcome;
        try {
          o = await runOne(c, cond);
        } catch (e) {
          o = { scores: {}, error: `task error: ${(e as Error).message}` };
        }
        Object.keys(o.scores).forEach((m) => metrics.add(m));
        rows.push({ cond: cond.name, caseId: c.id, run: run + 1, o, c: calls });
        process.stdout.write(`\r${rows.length}/${total}  ${cond.name}  run ${run + 1}  ${c.id}`.padEnd(70));
      }
    }
  }
  process.stdout.write("\n");
  const M = [...metrics];

  // results.csv
  const head = ["condition", "case", "run", ...M, "error", "calls", "model_versions", "latency_ms", "input_tokens", "output_tokens", "cost_usd", "replayed", "answer", "extra"];
  const body = rows.map(({ cond, caseId, run, o, c }) => [
    cond, caseId, run, ...M.map((m) => o.scores[m] ?? ""), o.error ?? c.find((x) => x.error)?.error?.code ?? "",
    c.length, [...new Set(c.map((x) => x.model).filter(Boolean))].join(" "),
    c.reduce((s, x) => s + x.latencyMs, 0), c.reduce((s, x) => s + x.usage.inputTokens, 0), c.reduce((s, x) => s + x.usage.outputTokens, 0),
    c.some((x) => x.costUsd === null) ? "" : c.reduce((s, x) => s + (x.costUsd ?? 0), 0).toFixed(6),
    c.length > 0 && c.every((x) => x.replayed), o.answer ?? "", o.extra ?? "",
  ]);
  await writeFile(join(outDir, "results.csv"), csv([head, ...body]));

  // summary: per condition x metric, mean over runs of the per-run mean over valid cases
  const summary = conditions.flatMap((cond) =>
    M.map((m) => {
      const perRun: number[] = [];
      let valid = 0, invalid = 0;
      for (let run = 1; run <= N; run++) {
        const vals = rows.filter((r) => r.cond === cond.name && r.run === run).map((r) => r.o.scores[m]);
        const ok = vals.filter((v): v is number => typeof v === "number" && !Number.isNaN(v));
        valid += ok.length;
        invalid += vals.length - ok.length;
        if (ok.length) perRun.push(mean(ok));
      }
      return { condition: cond.name, metric: m, mean: mean(perRun), min: Math.min(...perRun), max: Math.max(...perRun), runs: N, cases: cases.length, valid, invalid };
    }),
  );
  const f = (x: number) => (Number.isFinite(x) ? x.toFixed(4) : "");
  await writeFile(join(outDir, "summary.csv"), csv([["condition", "metric", "mean", "min", "max", "runs", "cases", "valid", "invalid"], ...summary.map((s) => [s.condition, s.metric, f(s.mean), f(s.min), f(s.max), s.runs, s.cases, s.valid, s.invalid])]));

  const meta = {
    date: new Date().toISOString(),
    runsPerCondition: N,
    temperature: 0,
    modelVersions: [...models],
    conditions,
    metrics: M,
    estimatedCostUsd: costUnknown ? `${totalCost.toFixed(4)} + unknown (model missing from core/llm/pricing.ts)` : Number(totalCost.toFixed(4)),
    cases: { file: a.cases, sha256: createHash("sha256").update(casesText).digest("hex"), count: cases.length, preregistered: prereg },
    mode: replayOnly ? `replay from ${a.replay}` : "live",
  };
  await writeFile(join(outDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");

  for (const m of M) {
    const bars = summary.filter((s) => s.metric === m && Number.isFinite(s.mean)).map((s) => ({ condition: s.condition, mean: s.mean, min: s.min, max: s.max }));
    await writeFile(join(outDir, `chart-${m}.svg`), renderBarChartSvg(bars, `${m} by condition (n=${N} runs × ${cases.length} cases)`));
  }

  const py = [process.env.PYTHON, "python", "python3"].filter((p): p is string => !!p).find((p) => spawnSync(p, ["-c", "import matplotlib"], { stdio: "ignore" }).status === 0);
  if (py) {
    const generic = join(dirname(fileURLToPath(import.meta.url)), "plot.py");
    spawnSync(py, [generic, join(outDir, "summary.csv"), outDir], { stdio: "inherit" });
    const custom = join(dirname(taskPath), "plot.py");
    if (existsSync(custom)) spawnSync(py, [custom, outDir], { stdio: "inherit" });
  }

  console.table(summary.map((s) => ({ ...s, mean: f(s.mean), min: f(s.min), max: f(s.max) })));
  console.log(`models: ${[...models].join(", ")}   est. cost: $${meta.estimatedCostUsd}`);
  console.log(`-> ${outDir}${py ? "" : "  (SVG charts only: python+matplotlib not found)"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
