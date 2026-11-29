/**
 * Node-only: the transport the proxy and the eval runner use. Reads keys from process.env,
 * calls the provider, appends a recording line, and can serve from recordings instead.
 */
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { estimateCostUsd } from "../llm/pricing.ts";
import { callProvider, DEFAULT_MODELS } from "../llm/providers.ts";
import { LLMError, PROVIDERS, type ProviderId, type Transport, type WireRequest, type WireResponse } from "../llm/types.ts";
import { hashRequest, redactRequest } from "./hash.ts";
import { indexRecordings, type Recording } from "./transports.ts";

const KEY_ENV: Record<ProviderId, string> = {
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  qwen: "DASHSCOPE_API_KEY",
  mock: "",
};
const BASE_ENV: Partial<Record<ProviderId, string>> = { qwen: "QWEN_BASE_URL", openai: "OPENAI_BASE_URL" };

export function resolveTarget(req: WireRequest, env = process.env): { provider: ProviderId; model: string } {
  const provider = (req.provider ?? env.LLM_PROVIDER ?? "mock") as ProviderId;
  if (!PROVIDERS.includes(provider)) throw new LLMError("config", `unknown provider "${provider}"`);
  const envModel = !req.provider || req.provider === env.LLM_PROVIDER ? env.LLM_MODEL : undefined;
  return { provider, model: req.model ?? (envModel || DEFAULT_MODELS[provider]) };
}

export class Recorder {
  constructor(public dir: string) {}

  async append(rec: Recording) {
    await mkdir(this.dir, { recursive: true });
    const file = `${rec.timestamp.slice(0, 10)}.jsonl`;
    await appendFile(join(this.dir, file), JSON.stringify(rec) + "\n", "utf8");
    const names = (await readdir(this.dir)).filter((n) => n.endsWith(".jsonl")).sort();
    await writeFile(join(this.dir, "index.json"), JSON.stringify(names, null, 2) + "\n", "utf8");
  }
}

export async function loadRecordings(dir: string): Promise<Map<string, Recording>> {
  const map = new Map<string, Recording>();
  let names: string[] = [];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    return map;
  }
  for (const n of names) indexRecordings(await readFile(join(dir, n), "utf8"), map);
  return map;
}

export interface DirectOptions {
  env?: NodeJS.ProcessEnv;
  recorder?: Recorder | null;
  /** Serve from these recordings; with `replayOnly`, a miss is an error instead of a live call. */
  recordings?: Map<string, Recording>;
  replayOnly?: boolean;
  log?: (line: string) => void;
}

export function directTransport(opts: DirectOptions = {}): Transport {
  const env = opts.env ?? process.env;
  return {
    mode: "direct",
    async send(req: WireRequest): Promise<WireResponse> {
      const requestHash = await hashRequest(req);
      const hit = opts.recordings?.get(requestHash);
      if (hit) return { ...hit.response, requestHash, replayed: true };
      if (opts.replayOnly) throw new LLMError("replay_miss", `no recording for ${requestHash.slice(0, 12)}`);

      const { provider, model } = resolveTarget(req, env);
      const apiKey = KEY_ENV[provider] ? (env[KEY_ENV[provider]] ?? "") : "";
      const baseUrl = BASE_ENV[provider] ? env[BASE_ENV[provider]!] || undefined : undefined;
      const t0 = performance.now();
      const r = await callProvider({ ...req, provider, model }, { apiKey, baseUrl });
      const response: WireResponse = {
        ...r,
        provider,
        latencyMs: Math.round(performance.now() - t0),
        costUsd: estimateCostUsd(r.modelVersion, r.usage.inputTokens, r.usage.outputTokens),
        requestHash,
      };
      const timestamp = new Date().toISOString();
      await opts.recorder?.append({ requestHash, request: await redactRequest(req), response, timestamp });
      opts.log?.(
        `${timestamp} ${provider}/${response.modelVersion} temp=${response.temperatureApplied ?? "n/a"} ` +
          `in=${r.usage.inputTokens} out=${r.usage.outputTokens} ${response.latencyMs}ms ${requestHash.slice(0, 12)}`,
      );
      return response;
    },
  };
}
