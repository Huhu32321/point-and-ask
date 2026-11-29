// Fix the eval's camera views and render each one (Set-of-Mark image + visible stones) for writing the cases.
//   node tools/render-views.mjs        (dev server on :5175)
// Each view looks straight at the wall, centred on an anchor stone, from DIST scene units.
import { writeFileSync } from "node:fs";
import { openPage } from "./cdp.mjs";

const DIST = 4.2;
const VIEWS = { "upper-left": 327, "left-middle": 163, "right": 238, "lower-left": 100 };
const W = 1024, H = 683;
const b = await openPage("http://localhost:5175/?mode=live", { width: W, height: H });
await b.waitFor("window.__pa?.ready()");
const out = {};
for (const [name, anchor] of Object.entries(VIEWS)) {
  const view = await b.ev(`(()=>{const w=window.__pa.wall; const c=w.stoneWorld(${anchor});
    const v={position:[c.x,c.y,c.z+${DIST}], target:[c.x,c.y,c.z]}; window.__pa.setView(v); return v})()`);
  await b.sleep(300);
  const cap = await b.ev(`window.__pa.capture([], ${W}, ${H})`);
  writeFileSync(`eval/views/${name}.jpg`, Buffer.from(cap.somShot.split(",")[1], "base64"));
  out[name] = { anchor, view, visible: cap.visible.map((v) => v.id) };
  console.log(name, cap.visible.length, "stones visible");
}
writeFileSync("eval/views.json", JSON.stringify(out, null, 1) + "\n");
await b.close();
process.exit(0);
