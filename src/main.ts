import "../core/ui-kit/theme.css";
import "./app.css";
import * as THREE from "three";
import { chat, type ChatResult } from "../core/llm/chat.ts";
import { getMode, transportFor } from "../core/replay/mode.ts";
import { createThread, mountModeBar } from "../core/ui-kit/components.ts";
import { initDemoMode } from "../core/record/demo-mode.ts";
import { Mark, WallScene, drawMarks, outlineStones, visibleStones, type View, type Visible } from "./scene.ts";
import {
  CONDITIONS, CONDITION_LABEL, Reply, buildMessages, pointsToIds, stoneFacts,
  type Condition, type Pack, type Turn,
} from "./context.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const mode = getMode();
const transport = transportFor(mode);
const demo = initDemoMode();
mountModeBar(mode);

const wall = new WallScene($("view"));
const thread = createThread();
$("thread").append(thread.el);

// ---------- state ----------
let selection: number[] = [];
let referenced: number[] = [];
let candidates: number[] = [];
let history: Turn[] = [];
let busy = false;
let condition: Condition = (params.get("cond") as Condition) ?? "som";
const recorded: Record<string, Reply> = {}; // live replies, keyed for replay (exported via window.__pa)
let replayAnswers: Record<string, Reply> = {};

const dark = matchMedia("(prefers-color-scheme: dark)");
const syncBg = () => wall.setBackground(dark.matches ? 0x161615 : 0xf4f3ef);
dark.addEventListener("change", syncBg);
syncBg();

for (const c of CONDITIONS) $<HTMLSelectElement>("cond").add(new Option(CONDITION_LABEL[c], c, false, c === condition));
$<HTMLSelectElement>("cond").onchange = (e) => (condition = (e.target as HTMLSelectElement).value as Condition);

// ---------- marks, chips, labels ----------
function refreshMarks() {
  const m = new Map<number, Mark>();
  for (const id of candidates) m.set(id, Mark.Candidate);
  for (const id of referenced) m.set(id, Mark.Referenced);
  for (const id of selection) m.set(id, Mark.Selected);
  wall.setMarks(m, referenced.length > 0 || candidates.length > 0);
  const chips = $("selChips");
  chips.replaceChildren(
    ...(selection.length
      ? selection.map((id) => Object.assign(document.createElement("span"), { className: "chip", textContent: `#${id}` }))
      : [Object.assign(document.createElement("span"), { className: "uk-muted small", textContent: "nothing (click a stone)" })]),
  );
}
function setSelection(ids: number[]) {
  selection = [...new Set(ids)].filter((id) => wall.data.byId.has(id));
  refreshMarks();
}
$("clearSel").onclick = () => setSelection([]);

const labels = $("labels");
const v3 = new THREE.Vector3();
function updateLabels() {
  const want: [number, string][] = [
    ...referenced.map((id) => [id, "ref"] as [number, string]),
    ...candidates.filter((id) => !referenced.includes(id)).map((id) => [id, "cand"] as [number, string]),
    ...selection.filter((id) => !referenced.includes(id) && !candidates.includes(id)).map((id) => [id, "sel"] as [number, string]),
  ];
  const w = labels.clientWidth, h = labels.clientHeight;
  while (labels.children.length < want.length) {
    const t = document.createElement("div");
    t.onclick = () => {
      const id = Number(t.dataset.id);
      if (t.classList.contains("cand")) pickCandidate(id);
    };
    labels.append(t);
  }
  [...labels.children].forEach((el, i) => {
    const t = el as HTMLElement;
    if (i >= want.length) return void (t.hidden = true);
    const [id, kind] = want[i];
    v3.copy(wall.stoneWorld(id)).project(wall.camera);
    const off = v3.z > 1 || Math.abs(v3.x) > 1.05 || Math.abs(v3.y) > 1.05;
    t.hidden = off;
    t.className = `tag ${kind}`;
    t.dataset.id = String(id);
    t.textContent = `#${id}`;
    t.style.left = `${((v3.x + 1) / 2) * w}px`;
    t.style.top = `${((1 - v3.y) / 2) * h}px`;
  });
}
wall.onFrame = updateLabels;

// ---------- pointing: click, shift-click, shift-drag box ----------
const canvas = wall.renderer.domElement;
let down: { x: number; y: number; shift: boolean } | null = null;
const local = (e: PointerEvent) => {
  const r = canvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
};
addEventListener("keydown", (e) => e.key === "Shift" && (wall.controls.enabled = false));
addEventListener("keyup", (e) => e.key === "Shift" && (wall.controls.enabled = true));
canvas.addEventListener("pointerdown", (e) => (down = { ...local(e), shift: e.shiftKey }));
canvas.addEventListener("pointermove", (e) => {
  if (!down?.shift) return;
  const p = local(e), b = $("box");
  b.hidden = false;
  Object.assign(b.style, { left: `${Math.min(p.x, down.x)}px`, top: `${Math.min(p.y, down.y)}px`, width: `${Math.abs(p.x - down.x)}px`, height: `${Math.abs(p.y - down.y)}px` });
});
canvas.addEventListener("pointerup", (e) => {
  if (!down || !wall.data) return;
  const p = local(e);
  const moved = Math.hypot(p.x - down.x, p.y - down.y);
  $("box").hidden = true;
  if (down.shift && moved > 6) {
    // box select: stones with at least a third of their visible pixels inside the box
    const W = canvas.clientWidth, H = canvas.clientHeight, s = 0.5;
    const w = Math.round(W * s), h = Math.round(H * s);
    const ids = wall.idBuffer(w, h);
    const x0 = Math.min(p.x, down.x) * s, x1 = Math.max(p.x, down.x) * s, y0 = Math.min(p.y, down.y) * s, y1 = Math.max(p.y, down.y) * s;
    const inside = new Map<number, number>(), total = new Map<number, number>();
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const id = ids[y * w + x];
        if (!id) continue;
        total.set(id, (total.get(id) ?? 0) + 1);
        if (x >= x0 && x <= x1 && y >= y0 && y <= y1) inside.set(id, (inside.get(id) ?? 0) + 1);
      }
    const got = [...inside].filter(([id, n]) => n / total.get(id)! >= 0.33).map(([id]) => id);
    setSelection([...selection, ...got]);
  } else if (moved <= 4) {
    const id = wall.pick(p.x, p.y);
    if (e.shiftKey || e.ctrlKey || e.metaKey) setSelection(selection.includes(id) ? selection.filter((s) => s !== id) : [...selection, id]);
    else setSelection(id ? [id] : []);
  }
  down = null;
});

// ---------- capture what the model would see ----------
export interface Capture { shot: string; somShot: string; ids: Uint16Array; w: number; h: number; visible: Visible[] }
function capture(sel: number[], w = 1024, h = Math.round(1024 / wall.camera.aspect)): Capture {
  if (h > 768) [w, h] = [Math.round((w * 768) / h), 768]; // keep the aspect ratio of the view
  const marksBefore = new Map<number, Mark>();
  wall.setMarks(marksBefore); // clean render: no AI highlights, no dimming
  const colour = wall.renderColour(w, h);
  const ids = wall.idBuffer(w, h);
  refreshMarks();
  const visible = visibleStones(ids, w, h);
  outlineStones(colour, ids, new Set(sel), [255, 210, 20], Math.max(2, Math.round(w / 400)));
  const som = document.createElement("canvas");
  som.width = w;
  som.height = h;
  som.getContext("2d")!.drawImage(colour, 0, 0);
  drawMarks(som, visible);
  return { shot: colour.toDataURL("image/jpeg", 0.85), somShot: som.toDataURL("image/jpeg", 0.85), ids, w, h, visible };
}
function factsFor(ids: number[]) {
  return ids.map((id) => stoneFacts(wall.data.byId.get(id)!, wall.data.neighbours.get(id) ?? []));
}

// ---------- asking ----------
const replayKey = (c: Condition, q: string, sel: number[], hist: Turn[]) =>
  JSON.stringify({ c, q: q.trim().toLowerCase(), sel: [...sel].sort((a, b) => a - b), h: hist.map((t) => [t.question.trim().toLowerCase(), [...t.selected].sort((a, b) => a - b), t.reply?.references ?? []]) });

function showSent(images: string[], system: string, text: string) {
  const box = $("sent");
  box.replaceChildren();
  for (const src of images) box.append(Object.assign(document.createElement("img"), { src, alt: "image sent to the model" }));
  const pre = document.createElement("pre");
  pre.textContent = `SYSTEM\n${system}\n\nLAST MESSAGE\n${text}`;
  box.append(pre);
}

async function ask(question: string) {
  if (busy || !wall.data) return;
  busy = true;
  $<HTMLButtonElement>("send").disabled = true;
  const sel = [...selection];
  thread.user(sel.length ? `${question}\n↳ pointing at ${sel.map((i) => `#${i}`).join(", ")}` : question);
  const pending = thread.pending();
  const cap = capture(sel);
  const pack: Pack = {
    condition, question, selected: sel, history,
    selectedFacts: factsFor(sel),
    visibleFacts: factsFor(cap.visible.map((v) => v.id)),
    shot: cap.shot, somShot: cap.somShot,
  };
  const req = buildMessages(pack);
  showSent(req.images, req.system, req.messages[req.messages.length - 1].content);

  let reply: Reply | null = null;
  let r: ChatResult<Reply> | null = null;
  const key = replayKey(condition, question, sel, history);
  if (mode === "replay") {
    await new Promise((ok) => setTimeout(ok, 500));
    reply = replayAnswers[key] ?? null;
  } else {
    r = await chat(transport, { ...req, jsonSchema: Reply });
    if (!r.error && r.json) reply = r.json;
  }

  if (!reply) {
    const msg = mode === "replay"
      ? "This online copy only has recorded answers for the guided steps below. Run it locally to ask anything (see README)."
      : r?.error?.message ?? "No reply.";
    const b = document.createElement("div");
    b.className = "uk-bubble ai error";
    b.textContent = `⚠ ${msg}`;
    pending.replaceWith(b);
  } else {
    if (mode !== "replay") recorded[key] = reply;
    let refs = reply.references ?? [];
    if (condition === "image" && reply.points?.length) refs = pointsToIds(reply.points, cap.ids, cap.w, cap.h);
    const unknown = refs.filter((id) => !wall.data.byId.has(id));
    refs = refs.filter((id) => wall.data.byId.has(id));
    const cands = (reply.clarify?.candidates ?? []).filter((id) => wall.data.byId.has(id));
    history = [...history, { question, selected: sel, reply: { ...reply, references: refs } }];
    referenced = refs;
    candidates = cands;
    refreshMarks();
    if (refs.length || cands.length) wall.flyTo([...refs, ...cands, ...sel]);

    const b = document.createElement("div");
    b.className = "uk-bubble ai";
    b.textContent = reply.clarify ? `${reply.answer ? reply.answer + "\n" : ""}${reply.clarify.question}` : reply.answer;
    const chipRow = (ids: number[], cls: string, onClick: (id: number) => void) => {
      const row = document.createElement("div");
      row.className = cls === "cand" ? "cands" : "refs";
      for (const id of ids) {
        const c = document.createElement("button");
        c.type = "button";
        c.className = `chip ${cls}`;
        c.textContent = `#${id}`;
        c.onclick = () => onClick(id);
        row.append(c);
      }
      return row;
    };
    if (refs.length) b.append(chipRow(refs, "ref", (id) => wall.flyTo([id])));
    if (cands.length) b.append(chipRow(cands, "cand", pickCandidate));
    const foot = document.createElement("div");
    foot.className = "note";
    foot.textContent = [
      unknown.length ? `ignored ids not in the scene: ${unknown.join(", ")}` : "",
      r ? `${r.model} · ${r.latencyMs} ms` : "recorded answer",
    ].filter(Boolean).join(" · ");
    b.append(foot);
    pending.replaceWith(b);
    const tw = $("thread");
    tw.scrollTo({ top: tw.scrollHeight, behavior: "smooth" }); // scroll the thread only, never the page
  }
  busy = false;
  $<HTMLButtonElement>("send").disabled = false;
  updateTour();
}

/** The user picks one of the candidates the model offered: point at it and ask the same question again. */
function pickCandidate(id: number) {
  const last = history[history.length - 1];
  if (!last?.reply?.clarify) return;
  candidates = [];
  setSelection([id]);
  ask(last.question);
}

function resetConversation() {
  history = [];
  referenced = [];
  candidates = [];
  thread.clear();
  refreshMarks();
  tourStep = 0;
  updateTour();
}
$("reset").onclick = resetConversation;

$<HTMLFormElement>("ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>("q").value.trim();
  if (q) {
    ask(q);
    $<HTMLInputElement>("q").value = "";
  }
};
const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
if (SR) {
  const mic = $<HTMLButtonElement>("mic");
  mic.hidden = false;
  mic.onclick = () => {
    const rec = new SR();
    rec.lang = "en-US";
    rec.onresult = (ev: any) => ask(ev.results[0][0].transcript);
    rec.start();
  };
}

// ---------- guided tour (replay mode, and handy for recording the video) ----------
interface Step { label: string; view: View; selected: number[]; question: string; caption?: string }
let tour: Step[] = [];
let tourStep = 0;
function updateTour() {
  const box = $("tour");
  box.hidden = !tour.length;
  box.replaceChildren(Object.assign(document.createElement("div"), { className: "lbl", textContent: mode === "replay" ? "Guided steps (recorded answers)" : "Guided steps" }));
  tour.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = `${i + 1}. ${s.label}`;
    b.className = i < tourStep ? "done" : "";
    b.disabled = busy || i !== tourStep;
    b.onclick = () => runStep(i);
    box.append(b);
  });
}
async function runStep(i: number) {
  const s = tour[i];
  if (!s) return;
  if (i === 0) resetConversation();
  wall.setView(s.view);
  setSelection(s.selected);
  if (s.caption) demo.caption(s.caption, 3500);
  tourStep = i + 1;
  await ask(s.question);
}

// ---------- start ----------
(async () => {
  try {
    await wall.load("data/highwall/");
  } catch (e) {
    $("status").textContent = `Could not load the wall: ${(e as Error).message}`;
    return;
  }
  $("status").textContent = "";
  refreshMarks();
  wall.start();
  try {
    tour = await fetch("replay/tour.json").then((r) => (r.ok ? r.json() : []));
    if (mode === "replay") replayAnswers = await fetch("replay/answers.json").then((r) => (r.ok ? r.json() : {}));
  } catch {
    /* no tour */
  }
  if (tour.length) {
    wall.setView(tour[0].view);
    updateTour();
  }
})();

// ---------- hooks for the eval renderer and automated checks ----------
(window as any).__pa = {
  wall,
  ready: () => !!wall.data,
  setView: (v: View) => wall.setView(v),
  getView: () => wall.getView(),
  setSelection,
  ask,
  get history() { return history; },
  get referenced() { return referenced; },
  get candidates() { return candidates; },
  recorded,
  setCondition: (c: Condition) => (condition = c),
  /** For the eval: images, ID buffer (base64 of Uint16 LE) and visible stones of the current view. */
  capture(sel: number[], w: number, h: number) {
    const c = capture(sel, w, h);
    const bytes = new Uint8Array(c.ids.buffer);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { shot: c.shot, somShot: c.somShot, ids: btoa(bin), w: c.w, h: c.h, visible: c.visible };
  },
};
