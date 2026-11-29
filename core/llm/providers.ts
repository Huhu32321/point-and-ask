/**
 * Raw provider calls. fetch only, no SDKs, so the same code runs in Node (proxy, eval)
 * and in the browser (BYOK mode). Each provider gets the same WireRequest and returns
 * text + usage + the model string it reports.
 */
import { closeObjects, isStrictCompatible, schemaInstruction } from "./schema.ts";
import { mockCall } from "./mock.ts";
import { LLMError, type ProviderId, type Usage, type WireRequest } from "./types.ts";

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  openai: "gpt-4.1-mini",
  gemini: "gemini-2.5-flash",
  anthropic: "claude-opus-5-5",
  deepseek: "deepseek-chat",
  qwen: "qwen-vl-max",
  mock: "mock-1",
};

export const VISION: Record<ProviderId, boolean> = {
  openai: true,
  gemini: true,
  anthropic: true,
  deepseek: false,
  qwen: true,
  mock: true,
};

export interface ProviderConfig {
  apiKey: string;
  baseUrl?: string;
  /** Running in a browser tab (BYOK): adds headers some providers require for direct browser access. */
  browser?: boolean;
}

export interface ProviderResult {
  text: string;
  usage: Usage;
  modelVersion: string;
  temperatureApplied: number | null;
}

type Req = WireRequest & { provider: ProviderId; model: string };

export async function callProvider(req: Req, cfg: ProviderConfig): Promise<ProviderResult> {
  if (req.images?.length && !VISION[req.provider]) {
    throw new LLMError("unsupported", `${req.provider} is text-only; remove images or pick a vision provider`);
  }
  if (req.provider !== "mock" && !cfg.apiKey) {
    throw new LLMError("config", `no API key for ${req.provider}`);
  }
  switch (req.provider) {
    case "openai":
      return openaiCompatible(req, cfg, cfg.baseUrl ?? "https://api.openai.com/v1", "native");
    case "deepseek":
      return openaiCompatible(req, cfg, cfg.baseUrl ?? "https://api.deepseek.com", "prompt");
    case "qwen":
      return openaiCompatible(req, cfg, cfg.baseUrl ?? "https://dashscope.aliyuncs.com/compatible-mode/v1", "prompt");
    case "gemini":
      return gemini(req, cfg);
    case "anthropic":
      return anthropic(req, cfg);
    case "mock":
      return mockCall(req);
  }
}

// ---------- helpers ----------

function parseDataUrl(url: string): { mime: string; data: string } {
  const m = url.match(/^data:([^;,]+);base64,(.*)$/s);
  if (!m) throw new LLMError("unsupported", "images must be base64 data: URLs");
  return { mime: m[1], data: m[2] };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<{ status: number; json: any; text: string }> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  } catch (e) {
    throw new LLMError("network", `could not reach ${new URL(url).host}: ${(e as Error).message}`);
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  return { status: res.status, json, text };
}

function raise(provider: string, status: number, text: string): never {
  const code = status === 401 || status === 403 ? "auth" : "http";
  throw new LLMError(code, `${provider} HTTP ${status}: ${text.slice(0, 500)}`, status);
}

/**
 * POST, and on a 400 that names one of `droppable` params, drop it and retry once per param.
 * Keeps the adapter working across models that reject temperature / response_format.
 */
async function postWithFallback(provider: string, url: string, headers: Record<string, string>, body: Record<string, unknown>, droppable: string[]) {
  const dropped: string[] = [];
  for (;;) {
    const r = await postJson(url, headers, body);
    if (r.status < 400) return { json: r.json, dropped };
    const hit = r.status === 400 && droppable.find((k) => k in body && !dropped.includes(k) && r.text.includes(k));
    if (!hit) raise(provider, r.status, r.text);
    delete body[hit];
    dropped.push(hit);
  }
}

// ---------- OpenAI + OpenAI-compatible (DeepSeek, Qwen/DashScope) ----------

async function openaiCompatible(req: Req, cfg: ProviderConfig, baseUrl: string, jsonMode: "native" | "prompt"): Promise<ProviderResult> {
  const temperature = req.temperature ?? 0;
  let system = req.system ?? "";
  const body: Record<string, unknown> = { model: req.model, temperature };
  // Qwen 3.x models think by default: slow, and the reasoning ignores temperature. Off keeps runs fast and repeatable.
  if (req.provider === "qwen") body.enable_thinking = false;

  if (req.jsonSchema) {
    if (jsonMode === "native") {
      const strict = isStrictCompatible(req.jsonSchema);
      body.response_format = {
        type: "json_schema",
        json_schema: { name: "output", strict, schema: strict ? closeObjects(req.jsonSchema) : req.jsonSchema },
      };
    } else {
      // DeepSeek / Qwen: json_object mode + schema in the prompt (json_object requires the word "JSON" in the prompt).
      system = [system, schemaInstruction(req.jsonSchema)].filter(Boolean).join("\n\n");
      body.response_format = { type: "json_object" };
    }
  }

  const messages: unknown[] = [];
  if (system) messages.push({ role: "system", content: system });
  const lastUser = lastUserIndex(req);
  req.messages.forEach((m, i) => {
    if (i === lastUser && req.images?.length) {
      messages.push({
        role: "user",
        content: [...req.images.map((url) => ({ type: "image_url", image_url: { url } })), { type: "text", text: m.content }],
      });
    } else messages.push({ role: m.role, content: m.content });
  });
  body.messages = messages;
  if (req.maxTokens) body[jsonMode === "native" ? "max_completion_tokens" : "max_tokens"] = req.maxTokens;

  const { json, dropped } = await postWithFallback(req.provider, `${baseUrl}/chat/completions`, { authorization: `Bearer ${cfg.apiKey}` }, body, ["temperature", "response_format", "enable_thinking"]);
  const choice = json?.choices?.[0];
  if (choice?.message?.refusal) throw new LLMError("refusal", String(choice.message.refusal));
  if (choice?.finish_reason === "length") throw new LLMError("truncated", `${req.provider} reply hit the token limit; raise maxTokens`);
  return {
    text: choice?.message?.content ?? "",
    usage: { inputTokens: json?.usage?.prompt_tokens ?? 0, outputTokens: json?.usage?.completion_tokens ?? 0 },
    modelVersion: json?.model ?? req.model,
    temperatureApplied: dropped.includes("temperature") ? null : temperature,
  };
}

function lastUserIndex(req: WireRequest): number {
  for (let i = req.messages.length - 1; i >= 0; i--) if (req.messages[i].role === "user") return i;
  return -1;
}

// ---------- Gemini ----------

async function gemini(req: Req, cfg: ProviderConfig): Promise<ProviderResult> {
  const temperature = req.temperature ?? 0;
  const lastUser = lastUserIndex(req);
  const contents = req.messages.map((m, i) => {
    const parts: unknown[] = [];
    if (i === lastUser) for (const url of req.images ?? []) {
      const { mime, data } = parseDataUrl(url);
      parts.push({ inline_data: { mime_type: mime, data } });
    }
    parts.push({ text: m.content });
    return { role: m.role === "assistant" ? "model" : "user", parts };
  });
  const generationConfig: Record<string, unknown> = { temperature };
  if (req.maxTokens) generationConfig.maxOutputTokens = req.maxTokens;
  if (req.jsonSchema) {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseJsonSchema = req.jsonSchema;
  }
  const body: Record<string, unknown> = { contents, generationConfig };
  if (req.system) body.systemInstruction = { parts: [{ text: req.system }] };

  const base = cfg.baseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
  const url = `${base}/models/${encodeURIComponent(req.model)}:generateContent`;
  let r = await postJson(url, { "x-goog-api-key": cfg.apiKey }, body);
  if (r.status === 400 && req.jsonSchema && r.text.includes("responseJsonSchema")) {
    // Older model without JSON-Schema support: keep JSON mime type, move schema into the prompt.
    delete generationConfig.responseJsonSchema;
    body.systemInstruction = { parts: [{ text: [req.system, schemaInstruction(req.jsonSchema)].filter(Boolean).join("\n\n") }] };
    r = await postJson(url, { "x-goog-api-key": cfg.apiKey }, body);
  }
  if (r.status >= 400) raise("gemini", r.status, r.text);
  const cand = r.json?.candidates?.[0];
  if (!cand && r.json?.promptFeedback?.blockReason) throw new LLMError("refusal", `gemini blocked: ${r.json.promptFeedback.blockReason}`);
  if (cand?.finishReason === "MAX_TOKENS") throw new LLMError("truncated", "gemini reply hit maxOutputTokens; raise maxTokens");
  const text = (cand?.content?.parts ?? []).filter((p: any) => typeof p.text === "string" && !p.thought).map((p: any) => p.text).join("");
  return {
    text,
    usage: { inputTokens: r.json?.usageMetadata?.promptTokenCount ?? 0, outputTokens: r.json?.usageMetadata?.candidatesTokenCount ?? 0 },
    modelVersion: r.json?.modelVersion ?? req.model,
    temperatureApplied: temperature,
  };
}

// ---------- Anthropic ----------

/** Models for which Anthropic recommends opting into server-side refusal fallbacks. */
const ANTHROPIC_FALLBACK_MODELS = /^claude-(fable-5-[12]|opus-5(-5)?|sonnet-5-5)$/;

async function anthropic(req: Req, cfg: ProviderConfig): Promise<ProviderResult> {
  const lastUser = lastUserIndex(req);
  const messages = req.messages.map((m, i) => {
    if (i !== lastUser || !req.images?.length) return { role: m.role, content: m.content };
    const content: unknown[] = req.images.map((url) => {
      const { mime, data } = parseDataUrl(url);
      return { type: "image", source: { type: "base64", media_type: mime, data } };
    });
    content.push({ type: "text", text: m.content });
    return { role: m.role, content };
  });
  // Current Claude models reject temperature/top_p, so it is never sent; logged as temperatureApplied=null.
  const body: Record<string, unknown> = { model: req.model, max_tokens: req.maxTokens ?? 16000, messages };
  if (req.system) body.system = req.system;
  if (req.jsonSchema) body.output_config = { format: { type: "json_schema", schema: closeObjects(req.jsonSchema) } };

  const headers: Record<string, string> = { "x-api-key": cfg.apiKey, "anthropic-version": "2026-10-21" };
  if (cfg.browser) headers["anthropic-dangerous-direct-browser-access"] = "true";
  if (ANTHROPIC_FALLBACK_MODELS.test(req.model)) {
    // Server-side refusal fallback: if this model declines, the API reruns the request on a fallback
    // model inside the same call. response.model then names the model that actually answered,
    // and that is what gets logged as modelVersion.
    headers["anthropic-beta"] = "server-side-fallback-2026-07-01";
    body.fallbacks = "default";
  }
  const r = await postJson(`${cfg.baseUrl ?? "https://api.anthropic.com"}/v1/messages`, headers, body);
  if (r.status >= 400) raise("anthropic", r.status, r.text);
  if (r.json?.stop_reason === "refusal") {
    throw new LLMError("refusal", `anthropic refusal${r.json?.stop_details?.category ? ` (${r.json.stop_details.category})` : ""}`);
  }
  if (r.json?.stop_reason === "max_tokens") {
    throw new LLMError("truncated", `anthropic reply hit max_tokens (${body.max_tokens}); raise maxTokens`);
  }
  const text = (r.json?.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return {
    text,
    usage: { inputTokens: r.json?.usage?.input_tokens ?? 0, outputTokens: r.json?.usage?.output_tokens ?? 0 },
    modelVersion: r.json?.model ?? req.model,
    temperatureApplied: null,
  };
}
