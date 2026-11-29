export type ProviderId = "openai" | "gemini" | "anthropic" | "deepseek" | "qwen" | "mock";

export const PROVIDERS: ProviderId[] = ["openai", "gemini", "anthropic", "deepseek", "qwen", "mock"];

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * What travels between the page, the proxy and the providers.
 * Everything here is plain JSON so it can be hashed, sent over HTTP and recorded.
 */
export interface WireRequest {
  /** Leave undefined to let the proxy pick from .env. Explicit values become part of the replay hash. */
  provider?: ProviderId;
  model?: string;
  system?: string;
  messages: ChatMessage[];
  /** data: URLs (image/png, image/jpeg, image/webp). Attached to the last user message. */
  images?: string[];
  /** Plain JSON Schema (already converted from zod). */
  jsonSchema?: Record<string, unknown>;
  /** Defaults to 0. Some providers/models reject sampling params; see WireResponse.temperatureApplied. */
  temperature?: number;
  maxTokens?: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface WireResponse {
  text: string;
  usage: Usage;
  provider: ProviderId;
  /** The exact model string the provider reported back (falls back to the requested one). */
  modelVersion: string;
  /** null when the provider/model does not accept temperature and it was dropped. */
  temperatureApplied: number | null;
  latencyMs: number;
  costUsd: number | null;
  requestHash: string;
  /** true when served from a recording. */
  replayed?: boolean;
}

export type LLMErrorCode =
  | "network"
  | "http"
  | "auth"
  | "unsupported"
  | "refusal"
  | "truncated"
  | "invalid_json"
  | "schema_mismatch"
  | "replay_miss"
  | "config";

export class LLMError extends Error {
  constructor(
    public code: LLMErrorCode,
    message: string,
    public status?: number,
    public detail?: unknown,
  ) {
    super(message);
    this.name = "LLMError";
  }
}

export interface Transport {
  readonly mode: "live" | "byok" | "replay" | "direct";
  send(req: WireRequest): Promise<WireResponse>;
}
