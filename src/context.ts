/**
 * Context packing: what the model gets for one question. Shared by the page and the eval, so the
 * conditions compared in the eval are exactly what the page can send.
 *
 *   image : screenshot only (selection outlined). The model cannot see ids, so it answers with
 *           image points, which the caller maps back to stones through the ID buffer.
 *   data  : structured data only (selected stones, their neighbours, every visible stone).
 *   both  : screenshot + structured data.
 *   som   : screenshot with every visible stone's id drawn on it (Set-of-Mark) + structured data.
 */
import { z } from "zod";
import type { ChatMessage } from "../core/llm/types.ts";

export type Condition = "image" | "data" | "both" | "som";
export const CONDITIONS: Condition[] = ["image", "data", "both", "som"];
export const CONDITION_LABEL: Record<Condition, string> = {
  image: "Screenshot only",
  data: "Structured data only",
  both: "Screenshot + data",
  som: "Numbered screenshot + data (Set-of-Mark)",
};

export const Reply = z.object({
  answer: z.string().describe("Short answer for the user, at most three sentences."),
  references: z.array(z.number().int()).describe("Ids of every stone the answer refers to. Empty if none."),
  points: z
    .array(z.array(z.number()).length(2))
    .optional()
    .describe("Screenshot-only mode: one [x, y] point inside each referenced stone, both 0-1000 (0,0 = top-left)."),
  clarify: z
    .object({ question: z.string(), candidates: z.array(z.number().int()) })
    .optional()
    .describe("Only when it is genuinely unclear which stone the user means: a question and the candidate stone ids."),
});
export type Reply = z.infer<typeof Reply>;

/** One stone as the model sees it. Lengths in scene units; x grows to the viewer's right, y up. */
export interface StoneFacts {
  id: number;
  x: number;
  y: number;
  width: number;
  height: number;
  area: number;
  lightness: number; // CIELAB L*
  colour_diff: number; // CIEDE2000 to the wall's median colour
  roughness: number;
  recession: number; // negative = set back from its neighbours
  neighbours: { id: number; dir: string }[];
}

export interface Turn {
  question: string;
  selected: number[];
  reply?: Reply; // the assistant's earlier structured reply
}

export interface Pack {
  condition: Condition;
  question: string;
  selected: number[];
  history: Turn[];
  selectedFacts: StoneFacts[];
  visibleFacts: StoneFacts[];
  shot?: string; // data URL: plain screenshot with the selection outlined
  somShot?: string; // data URL: same view with ids drawn on every visible stone
}

const usesImage = (c: Condition) => c !== "data";
const usesData = (c: Condition) => c !== "image";

export function systemPrompt(c: Condition): string {
  const lines = [
    "You help a user explore a 3D model of a rubble masonry wall that has been split into individual stones, each with a numeric id.",
    "The user points at stones (their selection) and asks about them. Resolve words like 'this', 'that one', 'the one to its left' or 'it' using the selection and the conversation so far.",
    "Directions are as the user sees the wall from the front: left/right along the wall, above/below.",
    "Lengths are relative scene units (no real-world scale). 'Larger' means larger face area unless the user says otherwise.",
  ];
  if (usesImage(c)) lines.push("You get the user's current view of the wall. Stones the user selected are outlined in yellow.");
  if (c === "som") lines.push("Each visible stone has its id printed on it in a small white-on-black label.");
  if (usesData(c))
    lines.push(
      "You also get measurements: x, y = stone centre (x grows to the right, y grows upward), width, height, area, lightness (CIELAB L*), " +
        "colour_diff (colour difference to the wall's median), roughness, recession (negative = set back), and each stone's neighbours with their direction.",
    );
  if (c === "image")
    lines.push(
      "You cannot see stone ids. Refer to stones by location: put one [x, y] point inside each stone you mean in `points` " +
        "(0-1000 scale, 0,0 = top-left of the image) and leave `references` empty.",
    );
  else lines.push("Put the id of every stone your answer refers to in `references`; use only ids that appear in the data or labels.");
  lines.push(
    "If it is genuinely unclear which stone the user means, ask in `clarify` and list the candidate stones. Otherwise leave `clarify` out.",
    "Reply with JSON only.",
  );
  return lines.join("\n");
}

function factsTable(rows: StoneFacts[]): string {
  const r = (v: number, d = 3) => Number(v.toFixed(d));
  const head = "id,x,y,width,height,area,lightness,colour_diff,roughness,recession,neighbours";
  return [
    head,
    ...rows.map((s) =>
      [
        s.id, r(s.x), r(s.y), r(s.width), r(s.height), r(s.area, 4), r(s.lightness, 1), r(s.colour_diff, 1), r(s.roughness, 4), r(s.recession, 4),
        s.neighbours.map((n) => `${n.id}${n.dir[0].toUpperCase()}`).join(" "),
      ].join(","),
    ),
  ].join("\n");
}

function userText(p: Pick<Pack, "condition" | "question" | "selected" | "selectedFacts" | "visibleFacts">, withData: boolean): string {
  const parts: string[] = [];
  if (p.condition === "image") parts.push(p.selected.length ? "Selection: outlined in yellow in the image." : "Selection: none.");
  else parts.push(p.selected.length ? `Selection: stone ${p.selected.join(", ")}.` : "Selection: none.");
  if (withData) {
    if (p.selectedFacts.length) parts.push("Selected stones:\n" + factsTable(p.selectedFacts));
    parts.push(`Stones visible in the current view (${p.visibleFacts.length}). Neighbours: id + L/R/A/B = left/right/above/below.\n` + factsTable(p.visibleFacts));
  }
  parts.push(`Question: ${p.question}`);
  return parts.join("\n\n");
}

/** The chat messages and images for one pack. */
export function buildMessages(p: Pack): { system: string; messages: ChatMessage[]; images: string[] } {
  const messages: ChatMessage[] = [];
  for (const t of p.history) {
    const sel = p.condition === "image" ? (t.selected.length ? "Selection: (outlined at the time)." : "Selection: none.") : t.selected.length ? `Selection: stone ${t.selected.join(", ")}.` : "Selection: none.";
    messages.push({ role: "user", content: `${sel}\n\nQuestion: ${t.question}` });
    if (t.reply) {
      // In screenshot-only mode the earlier reply's ids are not visible to the model: keep its words only.
      const r = p.condition === "image" ? { answer: t.reply.answer, references: [] } : { answer: t.reply.answer, references: t.reply.references };
      messages.push({ role: "assistant", content: JSON.stringify(r) });
    }
  }
  messages.push({ role: "user", content: userText(p, usesData(p.condition)) });
  const images = p.condition === "som" ? [p.somShot!] : usesImage(p.condition) ? [p.shot!] : [];
  return { system: systemPrompt(p.condition), messages, images };
}

/** Map screenshot-only points (0-1000) to stone ids through the ID buffer of the same view. */
export function pointsToIds(points: number[][], ids: ArrayLike<number>, w: number, h: number): number[] {
  const out: number[] = [];
  for (const [px, py] of points) {
    const x = Math.round((px / 1000) * (w - 1)), y = Math.round((py / 1000) * (h - 1));
    let id = 0;
    // nearest stone pixel within a small radius (a point on a mortar joint still means the stone next to it)
    for (let r = 0; r <= 6 && !id; r++)
      for (let dy = -r; dy <= r && !id; dy++)
        for (let dx = -r; dx <= r && !id; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h) id = ids[yy * w + xx];
        }
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** Facts for one stone (DOM-free, so the Node eval uses the same function). */
export function stoneFacts(
  s: { id: number; centroid_wall: number[]; width: number; height: number; face_area: number; colour_lab: number[]; colour_delta_e: number; roughness_rms: number; recession: number },
  neighbours: { id: number; dir: string }[] = [],
): StoneFacts {
  return {
    id: s.id,
    x: s.centroid_wall[0],
    y: s.centroid_wall[1],
    width: s.width,
    height: s.height,
    area: s.face_area,
    lightness: s.colour_lab[0],
    colour_diff: s.colour_delta_e,
    roughness: s.roughness_rms,
    recession: s.recession,
    neighbours: neighbours.map((n) => ({ id: n.id, dir: n.dir })),
  };
}
