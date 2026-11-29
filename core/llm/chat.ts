/**
 * The one function every demo calls.
 *
 *   const r = await chat(transport, { system, messages, images, jsonSchema: MyZodSchema });
 *   if (r.error) showError(r.error.message); else use(r.json);
 *
 * Never throws: provider/network/validation failures come back as `error`.
 * With `jsonSchema`, a reply that fails zod validation is retried once with the validation
 * errors fed back; a second failure returns error.code = "schema_mismatch".
 */
import type { z } from "zod";
import { extractJson, zodToJsonSchema } from "./schema.ts";
import { LLMError, type ChatMessage, type LLMErrorCode, type ProviderId, type Transport, type Usage, type WireRequest, type WireResponse } from "./types.ts";

export interface ChatOptions<S extends z.ZodType | undefined = undefined> {
  system?: string;
  messages: ChatMessage[];
  images?: string[];
  jsonSchema?: S;
  provider?: ProviderId;
  model?: string;
  /** Default 0. */
  temperature?: number;
  maxTokens?: number;
}

export interface ChatResult<T = unknown> {
  text: string;
  json?: T;
  usage: Usage;
  latencyMs: number;
  /** Exact model string reported by the provider ("" if the call never succeeded). */
  model: string;
  provider?: ProviderId;
  temperatureApplied?: number | null;
  costUsd: number | null;
  replayed: boolean;
  attempts: number;
  requestHashes: string[];
  error?: { code: LLMErrorCode; message: string; detail?: unknown };
}

export async function chat<S extends z.ZodType | undefined = undefined>(
  transport: Transport,
  opts: ChatOptions<S>,
): Promise<ChatResult<S extends z.ZodType ? z.infer<S> : unknown>> {
  type T = S extends z.ZodType ? z.infer<S> : unknown;
  const base: WireRequest = {
    provider: opts.provider,
    model: opts.model,
    system: opts.system,
    messages: opts.messages,
    images: opts.images?.length ? opts.images : undefined,
    jsonSchema: opts.jsonSchema ? zodToJsonSchema(opts.jsonSchema) : undefined,
    temperature: opts.temperature ?? 0,
    maxTokens: opts.maxTokens,
  };

  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const hashes: string[] = [];
  let latencyMs = 0;
  let cost: number | null = 0;
  let last: WireResponse | undefined;
  let allReplayed = true;

  const result = (extra: Partial<ChatResult<T>>): ChatResult<T> => ({
    text: last?.text ?? "",
    usage,
    latencyMs,
    model: last?.modelVersion ?? "",
    provider: last?.provider,
    temperatureApplied: last?.temperatureApplied,
    costUsd: cost,
    replayed: hashes.length > 0 && allReplayed,
    attempts: hashes.length,
    requestHashes: hashes,
    ...extra,
  });

  let req = base;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      last = await transport.send(req);
    } catch (e) {
      const err = e instanceof LLMError ? e : new LLMError("network", (e as Error).message);
      return result({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    hashes.push(last.requestHash);
    usage.inputTokens += last.usage.inputTokens;
    usage.outputTokens += last.usage.outputTokens;
    latencyMs += last.latencyMs;
    cost = cost === null || last.costUsd === null ? null : cost + last.costUsd;
    allReplayed &&= !!last.replayed;

    if (!opts.jsonSchema) return result({});

    let problem: string;
    let code: LLMErrorCode;
    try {
      const parsed = (opts.jsonSchema as z.ZodType).safeParse(extractJson(last.text));
      if (parsed.success) return result({ json: parsed.data as T });
      code = "schema_mismatch";
      problem = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    } catch {
      code = "invalid_json";
      problem = "reply was not valid JSON";
    }
    if (attempt === 2) return result({ error: { code, message: `structured output failed twice: ${problem}`, detail: last.text } });
    req = {
      ...base,
      messages: [
        ...base.messages,
        { role: "assistant", content: last.text },
        { role: "user", content: `Your reply did not match the required JSON schema (${problem}). Reply again with only the corrected JSON.` },
      ],
    };
  }
  throw new Error("unreachable");
}
