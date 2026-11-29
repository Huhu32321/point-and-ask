import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/** For task modules: image file path -> data: URL. */
export async function imageDataUrl(path: string): Promise<string> {
  const mime = MIME[extname(path).toLowerCase()];
  if (!mime) throw new Error(`unsupported image type: ${path}`);
  return `data:${mime};base64,${(await readFile(path)).toString("base64")}`;
}

/** Lowercase, trim, strip punctuation: for lenient exact-match scoring. */
export const norm = (s: unknown) => String(s ?? "").toLowerCase().trim().replace(/[.,!?;:'"]/g, "");
