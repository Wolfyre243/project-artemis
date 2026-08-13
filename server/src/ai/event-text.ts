import type { Bar, SignalDirection, SignalMetrics } from '@artemis/shared';

/** Everything the event description is built from. */
export interface EventTextInput {
  symbol: string;
  ruleName: string;
  ruleType: string;
  direction: SignalDirection;
  sourcePath: string;
  triggeredAt: Date;
  metrics: SignalMetrics;
  /** 1-minute bars, oldest first. Empty is normal for a fresh symbol. */
  bars: readonly Bar[];
  /** Recent headlines for the symbol, newest first. */
  headlines: readonly { headline: string; publishedAt: Date }[];
  sectorSlug: string | null;
}

/** Headlines beyond this add tokens without adding context. */
const MAX_HEADLINES = 3;

/**
 * A plain-text description of what happened, per `docs/PLAN.md` §3.
 *
 * Serves two purposes at once, which is why it is one function: it is the text
 * that gets embedded for retrieval, and it is the text the digest prompt is built
 * from. If those diverged, the events retrieved as "similar" would be similar to
 * something other than what the model is being asked about.
 *
 * Pure and deterministic — the same signal always produces the same string, so
 * the same event embeds to the same vector and retrieval stays stable.
 */
export function buildEventText(input: EventTextInput): string {
  const lines = [
    `${input.symbol}${input.sectorSlug ? ` (${input.sectorSlug})` : ''}: ` +
      `${input.direction} signal from rule "${input.ruleName}" (${input.ruleType}), ` +
      `via the ${input.sourcePath} path at ${input.triggeredAt.toISOString()}.`,
    `metrics: ${formatMetrics(input.metrics)}`,
  ];

  const price = describePrice(input.bars);
  lines.push(price ? `price: ${price}` : 'price: no bar history available');

  if (input.headlines.length > 0) {
    lines.push('recent headlines:');
    for (const entry of input.headlines.slice(0, MAX_HEADLINES)) {
      lines.push(`- ${entry.publishedAt.toISOString()} ${entry.headline}`);
    }
  } else {
    lines.push('recent headlines: none');
  }

  return lines.join('\n');
}

/**
 * The symbol's own move across the bars on hand.
 *
 * Returns null rather than a zero or a guess when the window cannot support the
 * arithmetic, following the indicators' null contract: a confident number
 * computed from nothing is the expensive failure here too, and the caller says
 * "no bar history" instead of implying the price was flat.
 */
export function describePrice(bars: readonly Bar[]): string | null {
  const first = bars[0];
  const last = bars[bars.length - 1];
  if (!first || !last || first.open <= 0) return null;

  const change = ((last.close - first.open) / first.open) * 100;
  const high = Math.max(...bars.map((bar) => bar.high));
  const low = Math.min(...bars.map((bar) => bar.low));
  const volume = bars.reduce((total, bar) => total + bar.volume, 0);

  return (
    `${first.open.toFixed(2)} → ${last.close.toFixed(2)} ` +
    `(${change >= 0 ? '+' : ''}${change.toFixed(2)}%) over ${bars.length} 1m bars, ` +
    `range ${low.toFixed(2)}-${high.toFixed(2)}, volume ${volume}`
  );
}

function formatMetrics(metrics: SignalMetrics): string {
  const entries = Object.entries(metrics);
  if (entries.length === 0) return 'none recorded';

  return entries
    .map(([name, value]) => `${name}=${formatValue(value)}`)
    .join(', ');
}

function formatValue(value: number | string | boolean | null): string {
  if (value === null) return 'n/a';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : value.toFixed(3);
  }
  return String(value);
}
