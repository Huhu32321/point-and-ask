/**
 * Picks the transport from the URL:  ?mode=live | byok | replay
 * Default: live on localhost, replay everywhere else (GitHub Pages).
 */
import type { Transport } from "../llm/types.ts";
import { byokTransport, proxyTransport, replayTransport } from "./transports.ts";

export type Mode = "live" | "byok" | "replay";

export function getMode(loc: Location = window.location): Mode {
  const m = new URLSearchParams(loc.search).get("mode");
  if (m === "live" || m === "byok" || m === "replay") return m;
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(loc.hostname) ? "live" : "replay";
}

export interface TransportOptions {
  proxyUrl?: string;
  recordingsBase?: string;
}

export function transportFor(mode: Mode, o: TransportOptions = {}): Transport {
  if (mode === "live") return proxyTransport(o.proxyUrl);
  if (mode === "byok") return byokTransport();
  return replayTransport(o.recordingsBase ?? "recordings");
}

/** Same page, other mode (keeps the other query params, e.g. demo=1). */
export function urlForMode(mode: Mode, loc: Location = window.location): string {
  const p = new URLSearchParams(loc.search);
  p.set("mode", mode);
  return `${loc.pathname}?${p}${loc.hash}`;
}
