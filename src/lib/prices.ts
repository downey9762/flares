// Claude API list prices in USD per million tokens, for the flares's cost
// estimates. Source: https://platform.claude.com/docs/en/about-claude/pricing
// (model pricing table, read 2026-11-01). Standard global pricing: no batch
// discount, fast mode, data-residency or cloud-platform premiums. A plan
// subscription is not billed per token, so on one these figures say what the
// same usage would cost on the API.
//
// Models not listed here have no estimate (the flares shows "-"): a wrong
// guess would read like a fact.

export interface Price {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

const p = (input: number, cacheWrite5m: number, cacheWrite1h: number, cacheRead: number, output: number): Price => ({
  input, output, cacheWrite5m, cacheWrite1h, cacheRead,
});

// Keyed by model id without the "claude-" prefix and date suffix
// (claude-opus-4-5-20251101 -> opus-4-5). Columns as on the page:
// input, 5m cache writes, 1h cache writes, cache hits, output.
const PRICES: Record<string, Price> = {
  "fable-5-1": p(10, 12.5, 20, 0.25, 50),
  "mythos-5-1": p(10, 12.5, 20, 0.25, 50),
  "fable-5": p(10, 12.5, 20, 1, 50),
  "mythos-5": p(10, 12.5, 20, 1, 50),
  "opus-5-5": p(4, 5, 8, 0.2, 20),
  "opus-5": p(5, 6.25, 10, 0.5, 25),
  "opus-4-8": p(5, 6.25, 10, 0.5, 25),
  "opus-4-7": p(5, 6.25, 10, 0.5, 25),
  "opus-4-6": p(5, 6.25, 10, 0.5, 25),
  "opus-4-5": p(5, 6.25, 10, 0.5, 25),
  "opus-4-1": p(15, 18.75, 30, 1.5, 75),
  "opus-4": p(15, 18.75, 30, 1.5, 75),
  "sonnet-5-5": p(2, 2.5, 4, 0.1, 10),
  "sonnet-5": p(2, 2.5, 4, 0.2, 10),
  "sonnet-4-6": p(3, 3.75, 6, 0.3, 15),
  "sonnet-4-5": p(3, 3.75, 6, 0.3, 15),
  "sonnet-4": p(3, 3.75, 6, 0.3, 15),
  "haiku-5-5": p(0.1, 0.125, 0.2, 0.01, 0.5),
  "haiku-4-5": p(1, 1.25, 2, 0.1, 5),
  "haiku-3-5": p(0.8, 1, 1.6, 0.08, 4),
};

// Haiku 5.5 is priced higher for prompts over 100,000 tokens.
const LONG_PROMPT = 100_000;
const LONG: Record<string, Price> = {
  "haiku-5-5": p(0.5, 0.625, 1, 0.05, 2.5),
};

const key = (model: string) => model.replace(/^claude-/, "").replace(/-\d{8}$/, "");

export const hasPrice = (model: string) => key(model) in PRICES;

// One message's token counts, cache writes split by cache lifetime.
export interface MessageTokens {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

// The message's cost in USD, or undefined for a model without a price.
export function messageCost(model: string, t: MessageTokens): number | undefined {
  const k = key(model);
  const prompt = t.input + t.cacheWrite5m + t.cacheWrite1h + t.cacheRead;
  const price = (prompt > LONG_PROMPT ? LONG[k] : undefined) ?? PRICES[k];
  if (!price) return undefined;
  return (
    t.input * price.input +
    t.output * price.output +
    t.cacheWrite5m * price.cacheWrite5m +
    t.cacheWrite1h * price.cacheWrite1h +
    t.cacheRead * price.cacheRead
  ) / 1e6;
}

export function fmtCost(usd: number): string {
  if (usd >= 1000) return `$${(usd / 1000).toFixed(1)}K`;
  if (usd >= 100) return `$${usd.toFixed(0)}`;
  if (usd >= 10) return `$${usd.toFixed(1)}`;
  return `$${usd.toFixed(2)}`;
}
