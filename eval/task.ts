/**
 * Eval task: does the model refer to the right stones? (eval/RUBRIC.md)
 *
 * Per case and condition: one call with exactly what the page would send (src/context.ts),
 * using the case's pre-rendered view (eval/images/<case>/). The reply's stone references are
 * compared with the expected set; in screenshot-only mode the reply's image points are mapped to
 * stones through the view's ID buffer first.
 *
 * Metrics (all per case, means over cases per run):
 *   exact        1 if referenced stones (minus allowed_extra) == expected, else 0   [20 main cases]
 *   jaccard      |A ∩ E| / |A ∪ E| on the same sets                                 [20 main cases]
 *   exact_<type> exact, split by question type (direct / relative / ranking / multiturn)
 *   halluc       1 if the reply names a stone id that does not exist in the scene   [all cases]
 *   clarify      1 if the model asked for clarification instead of answering         [all cases]
 *   vision_hit   vision-only cases: 1 if every referenced stone is in `accept` and at least one is
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { ProviderId } from "../core/llm/types.ts";
import type { Ask, Case, Condition as Cond, EvalOutcome } from "../core/eval/run.ts";
import { Reply, buildMessages, pointsToIds, stoneFacts, type Condition, type Pack, type Turn } from "../src/context.ts";

const stones = new Map<number, any>(JSON.parse(readFileSync("public/data/highwall/stones.json", "utf8")).stones.map((s: any) => [s.id, s]));
const graph: Record<string, { id: number; dir: string }[]> = JSON.parse(readFileSync("public/data/highwall/graph.json", "utf8")).neighbours;
const facts = (ids: number[]) => ids.map((id) => stoneFacts(stones.get(id), graph[String(id)] ?? []));
const dataUrl = (p: string) => `data:image/jpeg;base64,${readFileSync(p).toString("base64")}`;

interface EvalCase extends Case {
  type: "direct" | "relative" | "ranking" | "multiturn" | "vision";
  selected: number[];
  history: Turn[];
  question: string;
  expected: number[];
  allowed_extra: number[];
  accept?: number[];
}

export async function evaluate(raw: Case, cond: Cond, ask: Ask): Promise<EvalOutcome> {
  const c = raw as EvalCase;
  const condition = cond.context as Condition;
  const dir = `eval/images/${c.id}`;
  const meta = JSON.parse(readFileSync(`${dir}/meta.json`, "utf8")) as { w: number; h: number; visible: number[] };
  const pack: Pack = {
    condition,
    question: c.question,
    selected: c.selected,
    history: c.history,
    selectedFacts: facts(c.selected),
    visibleFacts: facts(meta.visible),
    shot: dataUrl(`${dir}/plain.jpg`),
    somShot: dataUrl(`${dir}/som.jpg`),
  };
  const req = buildMessages(pack);
  const r = await ask({ ...req, jsonSchema: Reply, provider: cond.provider as ProviderId, model: cond.model });
  const nul = { exact: null, jaccard: null, halluc: null, clarify: null, vision_hit: null };
  if (r.error || !r.json) return { scores: nul, error: r.error?.code ?? "no reply", answer: r.text };
  const reply = r.json as Reply;

  let refs = reply.references ?? [];
  if (condition === "image") {
    const buf = gunzipSync(readFileSync(`${dir}/ids.bin.gz`));
    const ids = new Uint16Array(buf.buffer, buf.byteOffset, buf.byteLength / 2);
    refs = pointsToIds(reply.points ?? [], ids, meta.w, meta.h);
  }
  const unknown = refs.filter((id) => !stones.has(id));
  const got = new Set(refs.filter((id) => stones.has(id) && !c.allowed_extra.includes(id)));
  const clarify = reply.clarify ? 1 : 0;

  const scores: Record<string, number | null> = { ...nul, halluc: unknown.length ? 1 : 0, clarify };
  if (c.type === "vision") {
    const acc = new Set(c.accept);
    scores.vision_hit = got.size > 0 && [...got].every((id) => acc.has(id)) ? 1 : 0;
  } else {
    const exp = new Set(c.expected);
    const inter = [...got].filter((id) => exp.has(id)).length;
    const union = new Set([...got, ...exp]).size;
    const exact = inter === exp.size && got.size === exp.size ? 1 : 0;
    scores.exact = exact;
    scores.jaccard = union ? inter / union : 1;
    scores[`exact_${c.type}`] = exact;
  }
  return {
    scores,
    answer: reply.answer,
    extra: { refs, unknown, expected: c.expected ?? c.accept, points: reply.points, clarify: reply.clarify },
  };
}
