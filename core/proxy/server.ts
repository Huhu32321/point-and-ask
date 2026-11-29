/**
 * Local key proxy. The only process that reads .env.
 *   POST /llm     body: WireRequest  -> WireResponse | { error }
 *   GET  /health  -> provider/model in use + which keys are present (never the keys)
 * Binds to 127.0.0.1 and only answers browser requests from localhost origins.
 */
import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import { resolve } from "node:path";
import { LLMError, type WireRequest } from "../llm/types.ts";
import { directTransport, Recorder, resolveTarget } from "../replay/node.ts";

const PORT = Number(process.env.PROXY_PORT ?? 8787);
const RECORDINGS_DIR = resolve(process.env.RECORDINGS_DIR ?? "recordings");
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

const transport = directTransport({ recorder: new Recorder(RECORDINGS_DIR), log: (l) => console.log(l) });
const app = express();

app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && !LOCAL_ORIGIN.test(origin)) {
    res.status(403).json({ error: { code: "config", message: `origin ${origin} not allowed` } });
    return;
  }
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type");
  }
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
});
app.use(express.json({ limit: "30mb" }));

app.get("/health", (_req, res) => {
  const t = resolveTarget({ messages: [] });
  const keys = Object.fromEntries(
    ["OPENAI_API_KEY", "GEMINI_API_KEY", "ANTHROPIC_API_KEY", "DEEPSEEK_API_KEY", "DASHSCOPE_API_KEY"].map((k) => [k, !!process.env[k]]),
  );
  res.json({ ok: true, ...t, recordingsDir: RECORDINGS_DIR, keys });
});

app.post("/llm", async (req, res) => {
  const body = req.body as WireRequest;
  if (!body || !Array.isArray(body.messages)) {
    res.status(400).json({ error: { code: "config", message: "body must be a WireRequest with messages[]" } });
    return;
  }
  try {
    res.json(await transport.send(body));
  } catch (e) {
    const err = e instanceof LLMError ? e : new LLMError("network", (e as Error).message);
    console.error(`error ${err.code}: ${err.message}`);
    res.status(err.code === "config" || err.code === "unsupported" ? 400 : 502).json({ error: { code: err.code, message: err.message, status: err.status } });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  const t = resolveTarget({ messages: [] });
  console.log(`LLM proxy on http://localhost:${PORT}  default=${t.provider}/${t.model}  recordings -> ${RECORDINGS_DIR}`);
});
