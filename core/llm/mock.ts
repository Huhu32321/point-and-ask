/**
 * Offline, deterministic fake provider. Lets the whole pipeline (proxy, recording, replay,
 * eval, plots) be tested without a key. Never report mock numbers as results.
 *
 * Rules, in order:
 *  1. Any user message containing `MOCK_REPLY:` -> everything after it is returned verbatim
 *     (every attempt, so the schema-retry failure path can be tested).
 *  2. model "mock-dumb" -> always answers "unknown".
 *  3. A few hard-coded facts (so the fake eval has right and wrong answers).
 *  4. With a jsonSchema -> a minimal object that satisfies the schema.
 */
import type { ProviderResult } from "./providers.ts";
import type { WireRequest } from "./types.ts";

const FACTS: Array<[RegExp, string]> = [
  [/capital of france/i, "Paris"],
  [/2\s*\+\s*3/, "5"],
];

export async function mockCall(req: WireRequest & { model: string }): Promise<ProviderResult> {
  await new Promise((r) => setTimeout(r, 40));
  const last = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const nImages = req.images?.length ?? 0;
  let text: string;

  const forcedMsg = req.messages.find((m) => m.role === "user" && m.content.includes("MOCK_REPLY:"))?.content;
  if (forcedMsg) text = forcedMsg.slice(forcedMsg.indexOf("MOCK_REPLY:") + "MOCK_REPLY:".length).trim();
  else {
    const answer = req.model === "mock-dumb" ? "unknown" : (FACTS.find(([re]) => re.test(last))?.[1] ?? "unknown");
    const summary = `mock reply; saw ${nImages} image(s); answer=${answer}`;
    text = req.jsonSchema ? JSON.stringify(fill(req.jsonSchema, { answer, summary, nImages })) : summary;
  }
  const words = (s: string) => Math.ceil(s.length / 4);
  return {
    text,
    usage: { inputTokens: words((req.system ?? "") + req.messages.map((m) => m.content).join(" ")) + nImages * 85, outputTokens: words(text) },
    modelVersion: req.model,
    temperatureApplied: req.temperature ?? 0,
  };
}

type Hints = { answer: string; summary: string; nImages: number };

function fill(schema: any, h: Hints, key = ""): unknown {
  if (schema.enum) return schema.enum[0];
  if (schema.const !== undefined) return schema.const;
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  switch (type) {
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(schema.properties ?? {})) out[k] = fill(v, h, k);
      return out;
    }
    case "array":
      return schema.items && h.nImages > 0 ? [fill(schema.items, h, key)] : [];
    case "number":
    case "integer":
      return /count|num/i.test(key) ? h.nImages : 0;
    case "boolean":
      return false;
    case "string":
      return /answer/i.test(key) ? h.answer : /summary|desc|reason/i.test(key) ? h.summary : "mock";
    default:
      return null;
  }
}
