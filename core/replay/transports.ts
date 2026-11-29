/**
 * Browser-safe transports. (Node-only direct transport + recorder live in ./node.ts.)
 *   live   -> local proxy (it holds the keys and records every call)
 *   byok   -> straight from the tab to the provider with a key the visitor typed in
 *   replay -> recorded responses, no network to any LLM
 */
import { estimateCostUsd } from "../llm/pricing.ts";
import { callProvider, DEFAULT_MODELS } from "../llm/providers.ts";
import { LLMError, type ProviderId, type Transport, type WireRequest, type WireResponse } from "../llm/types.ts";
import { hashRequest } from "./hash.ts";

export interface Recording {
  requestHash: string;
  request: Record<string, unknown>;
  response: WireResponse;
  timestamp: string;
}

export function proxyTransport(baseUrl = "http://localhost:8787"): Transport {
  return {
    mode: "live",
    async send(req) {
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/llm`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req) });
      } catch {
        throw new LLMError("network", `local proxy not reachable at ${baseUrl} — run "npm run proxy"`);
      }
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.error) {
        const e = body?.error ?? { code: "http", message: `proxy HTTP ${res.status}` };
        throw new LLMError(e.code, e.message, e.status ?? res.status);
      }
      return body as WireResponse;
    },
  };
}

export const BYOK_STORAGE_KEY = "llm-byok";

export interface ByokSettings {
  provider: ProviderId;
  model?: string;
  apiKey: string;
}

/** Key lives only in this tab's sessionStorage; requests go directly to the provider. */
export function readByok(): ByokSettings | null {
  try {
    const raw = sessionStorage.getItem(BYOK_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as ByokSettings) : null;
  } catch {
    return null;
  }
}

export function writeByok(s: ByokSettings | null) {
  try {
    if (s) sessionStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(s));
    else sessionStorage.removeItem(BYOK_STORAGE_KEY);
  } catch {
    /* storage blocked: key only lives until reload */
  }
}

export function byokTransport(getSettings: () => ByokSettings | null = readByok): Transport {
  return {
    mode: "byok",
    async send(req) {
      const s = getSettings();
      if (!s?.apiKey) throw new LLMError("config", "enter an API key in the BYOK panel first");
      const full = { ...req, provider: req.provider ?? s.provider, model: req.model ?? s.model ?? DEFAULT_MODELS[req.provider ?? s.provider] };
      const requestHash = await hashRequest(req);
      const t0 = performance.now();
      const r = await callProvider(full, { apiKey: s.apiKey, browser: true });
      return {
        ...r,
        provider: full.provider,
        latencyMs: Math.round(performance.now() - t0),
        costUsd: estimateCostUsd(r.modelVersion, r.usage.inputTokens, r.usage.outputTokens),
        requestHash,
      };
    },
  };
}

/** Parse JSONL text into hash -> latest recording. */
export function indexRecordings(jsonl: string, into = new Map<string, Recording>()): Map<string, Recording> {
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as Recording;
      into.set(rec.requestHash, rec);
    } catch {
      /* skip broken line */
    }
  }
  return into;
}

/**
 * Reads `<base>/index.json` (a list of .jsonl filenames, written by the proxy) and the files it names.
 * Pass `files` to skip the index.
 */
export function replayTransport(base = "recordings", files?: string[]): Transport {
  let loaded: Promise<Map<string, Recording>> | null = null;
  const load = async () => {
    const names: string[] = files ?? (await fetch(`${base}/index.json`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
    const map = new Map<string, Recording>();
    for (const n of names) {
      const text = await fetch(`${base}/${n}`).then((r) => (r.ok ? r.text() : "")).catch(() => "");
      indexRecordings(text, map);
    }
    return map;
  };
  return {
    mode: "replay",
    async send(req) {
      loaded ??= load();
      const map = await loaded;
      const hash = await hashRequest(req);
      const rec = map.get(hash);
      if (!rec) throw new LLMError("replay_miss", "no recorded response for this exact input (replay mode only has what was recorded)");
      return { ...rec.response, requestHash: hash, replayed: true };
    },
  };
}
