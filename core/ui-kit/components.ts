/** Tiny DOM components shared by all demos. No framework; works next to Three.js. */
import type { ChatResult } from "../llm/chat.ts";
import { PROVIDERS, type ProviderId } from "../llm/types.ts";
import { DEFAULT_MODELS } from "../llm/providers.ts";
import { getMode, urlForMode, type Mode } from "../replay/mode.ts";
import { readByok, writeByok } from "../replay/transports.ts";

function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...kids: (Node | string)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k === "class" ? (el.className = v) : el.setAttribute(k, v);
  el.append(...kids);
  return el;
}

// ---------- "What the AI saw" sidebar ----------

export interface SeeState {
  system?: string;
  prompt?: string;
  images?: string[];
  result?: ChatResult<unknown>;
}

export function createSeePanel(title = "What the AI saw") {
  const root = h("aside", { class: "uk-see uk-card" });
  const render = (s: SeeState) => {
    root.replaceChildren(h("h3", {}, title));
    if (s.images?.length) {
      const imgs = h("div", { class: "imgs" });
      for (const src of s.images) imgs.append(h("img", { src, alt: "input image" }));
      root.append(h("div", {}, h("div", { class: "uk-muted" }, `Images (${s.images.length})`), imgs));
    }
    if (s.system) root.append(h("div", { class: "debug" }, h("div", { class: "uk-muted" }, "System prompt"), h("pre", {}, s.system)));
    if (s.prompt) root.append(h("div", {}, h("div", { class: "uk-muted" }, "Prompt"), h("pre", {}, s.prompt)));
    const r = s.result;
    if (r) {
      root.append(h("div", {}, h("div", { class: "uk-muted" }, r.json !== undefined ? "Structured reply" : "Reply"), h("pre", {}, r.json !== undefined ? JSON.stringify(r.json, null, 2) : r.text || "—")));
      const meta = h("dl", { class: "meta debug" });
      const row = (k: string, v: string) => meta.append(h("dt", {}, k), h("dd", {}, v));
      row("model", r.model || "—");
      row("source", r.replayed ? "recording" : "live call");
      row("latency", `${r.latencyMs} ms`);
      row("tokens", `${r.usage.inputTokens} in / ${r.usage.outputTokens} out`);
      row("temperature", r.temperatureApplied === null ? "not supported" : String(r.temperatureApplied ?? "—"));
      if (r.attempts > 1) row("attempts", String(r.attempts));
      if (r.error) row("error", `${r.error.code}`);
      root.append(meta);
    }
  };
  render({});
  return { el: root, update: render };
}

// ---------- answer bubbles ----------

export function createThread() {
  const el = h("div", { class: "uk-thread" });
  return {
    el,
    user(text: string) {
      const b = h("div", { class: "uk-bubble user" }, text);
      el.append(b);
      return b;
    },
    pending(text = "Thinking…") {
      const b = h("div", { class: "uk-bubble ai pending" }, text);
      el.append(b);
      return b;
    },
    /** Replace a pending bubble (or append) with the result. `format` turns json into display text. */
    ai(r: ChatResult<any>, format?: (json: any) => string, replace?: HTMLElement) {
      const b = h("div", { class: `uk-bubble ai${r.error ? " error" : ""}` });
      b.textContent = r.error ? `⚠ ${r.error.message}` : r.json !== undefined && format ? format(r.json) : r.text;
      if (!r.error) b.append(h("div", { class: "foot debug" }, `${r.model} · ${r.latencyMs} ms${r.replayed ? " · replay" : ""}`));
      replace ? replace.replaceWith(b) : el.append(b);
      el.scrollIntoView({ block: "end", behavior: "smooth" });
      return b;
    },
    clear: () => el.replaceChildren(),
  };
}

// ---------- mode badge (+ BYOK key panel) ----------

const LABEL: Record<Mode, string> = {
  live: "Live — local proxy",
  byok: "Live — your own key",
  replay: "Replay mode — recorded responses",
};

export function mountModeBar(mode: Mode = getMode()) {
  const root = h("div", { class: "uk-mode" });
  if (mode === "byok") root.append(createByokPanel());
  root.append(h("div", { class: `badge ${mode}` }, LABEL[mode]));
  const sw = h("div", { class: "switch" });
  for (const m of ["replay", "byok", "live"] as Mode[]) if (m !== mode) sw.append(h("a", { href: urlForMode(m) }, m));
  root.append(sw);
  document.body.append(root);
  return root;
}

function createByokPanel() {
  const saved = readByok();
  const card = h("div", { class: "uk-card uk-byok" });
  const provider = h("select", { class: "uk-input" }) as HTMLSelectElement;
  for (const p of PROVIDERS.filter((p) => p !== "mock")) provider.append(new Option(p, p, false, saved?.provider === p));
  const model = h("input", { class: "uk-input", placeholder: "model (blank = default)" }) as HTMLInputElement;
  model.value = saved?.model ?? "";
  const key = h("input", { class: "uk-input", type: "password", placeholder: "API key", autocomplete: "off" }) as HTMLInputElement;
  key.value = saved?.apiKey ?? "";
  const hint = () => (model.placeholder = `model (blank = ${DEFAULT_MODELS[provider.value as ProviderId]})`);
  hint();
  const save = () => writeByok(key.value ? { provider: provider.value as ProviderId, model: model.value || undefined, apiKey: key.value } : null);
  provider.onchange = () => (hint(), save());
  model.oninput = save;
  key.oninput = save;
  const forget = h("button", { class: "uk-btn secondary", type: "button" }, "Forget key");
  forget.onclick = () => ((key.value = ""), save());
  card.append(
    h("strong", {}, "Bring your own key"),
    provider,
    model,
    key,
    h("div", { class: "uk-muted" }, "Your key stays in this tab's sessionStorage (cleared when the tab closes) and is sent only to the provider you pick, never to this site."),
    forget,
  );
  return card;
}
