// Render what each eval case shows the model: the case's view with its selection outlined.
//   node tools/render-cases.mjs        (dev server on :5175)
// Writes eval/images/<case>/{plain.jpg, som.jpg, ids.bin.gz (gzip of Uint16 LE stone id per pixel), meta.json}
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { openPage } from "./cdp.mjs";

const W = 1024, H = 683;
const views = JSON.parse(readFileSync("eval/views.json", "utf8"));
const cases = readFileSync("eval/cases.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const b = await openPage("http://localhost:5175/?mode=live", { width: W, height: H });
await b.waitFor("window.__pa?.ready()");
for (const c of cases) {
  await b.ev(`window.__pa.setView(${JSON.stringify(views[c.view].view)})`);
  await b.sleep(200);
  const cap = await b.ev(`window.__pa.capture(${JSON.stringify(c.selected)}, ${W}, ${H})`);
  const dir = `eval/images/${c.id}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/plain.jpg`, Buffer.from(cap.shot.split(",")[1], "base64"));
  writeFileSync(`${dir}/som.jpg`, Buffer.from(cap.somShot.split(",")[1], "base64"));
  writeFileSync(`${dir}/ids.bin.gz`, gzipSync(Buffer.from(cap.ids, "base64")));
  writeFileSync(`${dir}/meta.json`, JSON.stringify({ w: cap.w, h: cap.h, view: c.view, visible: cap.visible.map((v) => v.id) }) + "\n");
  const missing = [...(c.expected ?? []), ...(c.accept ?? []), ...c.selected].filter((id) => !cap.visible.some((v) => v.id === id));
  console.log(c.id, cap.visible.length, "visible", missing.length ? `MISSING ${missing}` : "");
}
await b.close();
process.exit(0);
