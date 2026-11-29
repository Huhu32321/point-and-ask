// Record the guided tour's answers for replay mode: click through the tour in live mode,
// then save what the page recorded to public/replay/answers.json.
//   node tools/record-tour.mjs        (dev server on :5175, proxy on :8787)
import { writeFileSync } from "node:fs";
import { openPage } from "./cdp.mjs";

const b = await openPage("http://localhost:5175/?mode=live", { width: 1400, height: 900, port: 9341 });
await b.waitFor("window.__pa?.ready() && document.querySelectorAll('#tour button').length > 0");
const n = await b.ev(`document.querySelectorAll('#tour button').length`);
for (let i = 0; i < n; i++) {
  await b.ev(`document.querySelectorAll('#tour button')[${i}].click()`);
  await b.waitFor(`!document.querySelector('.uk-bubble.pending') && document.querySelectorAll('#tour button')[${Math.min(i + 1, n - 1)}] && window.__pa.history.length === ${i + 1}`, 120000);
  const last = await b.ev(`JSON.stringify(window.__pa.history.at(-1))`);
  console.log(i + 1, last);
  await b.sleep(1200);
  await b.shot(`${process.argv[2] ?? "."}/tour-${i + 1}.png`);
}
// if the last answer asked back, pick its first candidate (the page re-asks with that stone selected)
if (await b.ev(`window.__pa.candidates.length > 0`)) {
  const before = await b.ev(`window.__pa.history.length`);
  await b.ev(`document.querySelector('.uk-bubble .cands .chip')?.click()`);
  await b.waitFor(`window.__pa.history.length === ${before + 1} && !document.querySelector('.uk-bubble.pending')`, 120000);
  console.log("candidate", await b.ev(`JSON.stringify(window.__pa.history.at(-1))`));
  await b.sleep(1200);
  await b.shot(`${process.argv[2] ?? "."}/tour-candidate.png`);
}
const rec = await b.ev(`JSON.stringify(window.__pa.recorded)`);
writeFileSync("public/replay/answers.json", JSON.stringify(JSON.parse(rec), null, 1) + "\n");
console.log("saved", Object.keys(JSON.parse(rec)).length, "answers; errors:", b.errors.slice(0, 3));
await b.close();
process.exit(0);
