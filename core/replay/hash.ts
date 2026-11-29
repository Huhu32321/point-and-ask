import type { WireRequest } from "../llm/types.ts";

/** JSON.stringify with sorted keys, so equal requests always serialize the same way. */
export function stableStringify(v: unknown): string {
  if (v === undefined) return "null";
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(",")}}`;
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Hash of what the *caller* asked for. Provider/model are included only if the caller set them,
 * so a page that relies on the proxy default replays the same recording whatever .env said.
 */
export async function hashRequest(req: WireRequest): Promise<string> {
  const images = await Promise.all((req.images ?? []).map((u) => sha256Hex(u)));
  return sha256Hex(
    stableStringify({
      provider: req.provider,
      model: req.model,
      system: req.system ?? "",
      messages: req.messages,
      images,
      jsonSchema: req.jsonSchema,
      temperature: req.temperature ?? 0,
      maxTokens: req.maxTokens,
    }),
  );
}

/** Request as stored on disk: image bytes replaced by their hash + size, so recordings never hold pictures. */
export async function redactRequest(req: WireRequest): Promise<Record<string, unknown>> {
  const images = await Promise.all(
    (req.images ?? []).map(async (u) => ({
      sha256: await sha256Hex(u),
      mime: u.slice(5, u.indexOf(";")),
      bytes: Math.floor((u.length - u.indexOf(",") - 1) * 0.75),
    })),
  );
  return { ...req, images: images.length ? images : undefined };
}
