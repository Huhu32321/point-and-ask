/** Dependency-free bar chart (mean with min–max range whiskers). Matches the ui-kit palette. */
export interface Bar {
  condition: string;
  mean: number;
  min: number;
  max: number;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function renderBarChartSvg(bars: Bar[], title: string): string {
  const W = 640, H = 380, L = 56, R = 24, T = 48, B = 64;
  const plotW = W - L - R, plotH = H - T - B;
  const slot = plotW / Math.max(bars.length, 1);
  const bw = Math.min(72, slot * 0.55);
  const y = (v: number) => T + plotH * (1 - v);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Inter, system-ui, sans-serif">`);
  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  out.push(`<text x="${L}" y="28" font-size="15" font-weight="600" fill="#1c1f24">${esc(title)}</text>`);
  for (let i = 0; i <= 4; i++) {
    const v = i / 4, yy = y(v);
    out.push(`<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="#e6e8eb" stroke-width="1"/>`);
    out.push(`<text x="${L - 8}" y="${yy + 4}" font-size="11" fill="#6b7280" text-anchor="end">${Math.round(v * 100)}%</text>`);
  }
  bars.forEach((b, i) => {
    const cx = L + slot * (i + 0.5);
    out.push(`<rect x="${cx - bw / 2}" y="${y(b.mean)}" width="${bw}" height="${y(0) - y(b.mean)}" rx="3" fill="#3b6fd8"/>`);
    if (b.max > b.min) {
      out.push(`<line x1="${cx}" x2="${cx}" y1="${y(b.max)}" y2="${y(b.min)}" stroke="#1c1f24" stroke-width="1.5"/>`);
      for (const v of [b.min, b.max]) out.push(`<line x1="${cx - 6}" x2="${cx + 6}" y1="${y(v)}" y2="${y(v)}" stroke="#1c1f24" stroke-width="1.5"/>`);
    }
    out.push(`<text x="${cx}" y="${y(b.max) - 8}" font-size="12" fill="#1c1f24" text-anchor="middle">${(b.mean * 100).toFixed(0)}%</text>`);
    out.push(`<text x="${cx}" y="${H - B + 20}" font-size="12" fill="#374151" text-anchor="middle">${esc(b.condition)}</text>`);
  });
  out.push(`<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" stroke="#9ca3af"/>`);
  out.push(`<text x="${L}" y="${H - 16}" font-size="11" fill="#6b7280">Bar = mean accuracy across runs; whisker = min–max run.</text>`);
  out.push(`</svg>`);
  return out.join("\n");
}
