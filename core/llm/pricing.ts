/**
 * USD per 1M tokens [input, output]. Used only for the "estimated cost" line in eval reports.
 * Prices change; check the provider's pricing page before quoting a number anywhere public.
 * Anthropic rows from the Anthropic model table (2026-11); the others are rough and may be stale.
 */
const PRICES: Array<[RegExp, number, number]> = [
  [/^claude-opus-5-5/, 4, 20],
  [/^claude-sonnet-5-5/, 2, 10],
  [/^claude-haiku-5-5/, 0.1, 0.5],
  [/^claude-fable-5-2/, 8, 40],
  [/^gpt-4\.1-mini/, 0.4, 1.6],
  [/^gpt-4\.1/, 2, 8],
  [/^gpt-4o-mini/, 0.15, 0.6],
  [/^gpt-4o/, 2.5, 10],
  [/^gemini-2\.5-flash/, 0.3, 2.5],
  [/^gemini-2\.5-pro/, 1.25, 10],
  [/^deepseek-chat/, 0.28, 0.42],
  [/^mock/, 0, 0],
];

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const row = PRICES.find(([re]) => re.test(model));
  if (!row) return null;
  return (inputTokens * row[1] + outputTokens * row[2]) / 1e6;
}
