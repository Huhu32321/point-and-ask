import { z } from "zod";

type JSONObj = Record<string, unknown>;

/** zod -> plain JSON Schema that every provider accepts (no $schema key). */
export function zodToJsonSchema(schema: z.ZodType): JSONObj {
  const js = z.toJSONSchema(schema) as JSONObj;
  delete js.$schema;
  return js;
}

/** Deep copy with additionalProperties:false on every object (Anthropic / OpenAI strict mode want it). */
export function closeObjects(schema: JSONObj): JSONObj {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out: JSONObj = {};
    for (const [k, v] of Object.entries(node as JSONObj)) out[k] = walk(v);
    if (out.type === "object" && out.additionalProperties === undefined) out.additionalProperties = false;
    return out;
  };
  return walk(schema) as JSONObj;
}

/** OpenAI strict mode needs every property listed in `required`. */
export function isStrictCompatible(schema: JSONObj): boolean {
  let ok = true;
  const walk = (node: unknown) => {
    if (!ok || !node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const n = node as JSONObj;
    if (n.type === "object" && n.properties) {
      const props = Object.keys(n.properties as JSONObj);
      const req = new Set((n.required as string[] | undefined) ?? []);
      if (props.some((p) => !req.has(p))) ok = false;
    }
    Object.values(n).forEach(walk);
  };
  walk(schema);
  return ok;
}

export function schemaInstruction(schema: JSONObj): string {
  return (
    "Reply with only a JSON object (no prose, no code fences) that matches this JSON Schema:\n" +
    JSON.stringify(schema)
  );
}

/** Pull a JSON value out of model text: tolerates ```json fences and leading/trailing prose. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [trimmed, fence?.[1]?.trim()];
  const first = trimmed.search(/[[{]/);
  if (first >= 0) {
    const open = trimmed[first];
    const last = trimmed.lastIndexOf(open === "{" ? "}" : "]");
    if (last > first) candidates.push(trimmed.slice(first, last + 1));
  }
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      /* try next */
    }
  }
  throw new SyntaxError("no JSON found in model reply");
}
