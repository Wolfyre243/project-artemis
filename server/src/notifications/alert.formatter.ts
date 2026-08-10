import type { SignalDirection, SignalMetrics } from '@artemis/shared';

/** The subset of a signal an alert message needs. */
export interface AlertInput {
  symbol: string;
  ruleName: string;
  ruleType: string;
  direction: SignalDirection;
  sourcePath: string;
  triggeredAt: Date;
  metrics: SignalMetrics;
}

/**
 * Every character Telegram treats as markup in MarkdownV2. Missing even one
 * makes the API reject the whole message with a 400 — which is why formatting
 * lives in a pure, tested function rather than inline in the worker.
 */
const MARKDOWN_V2_SPECIALS = /[_*[\]()~`>#+\-=|{}.!\\]/g;

export function escapeMarkdownV2(text: string): string {
  return text.replace(MARKDOWN_V2_SPECIALS, (character) => `\\${character}`);
}

/**
 * An inline link. Telegram escapes link targets differently from body text:
 * inside the parentheses only `)` and `\` may be escaped, and escaping anything
 * else there corrupts the URL.
 */
export function markdownV2Link(label: string, url: string): string {
  const target = url.replace(/[)\\]/g, (character) => `\\${character}`);
  return `[${escapeMarkdownV2(label)}](${target})`;
}

/** Shortens at a word boundary, so a truncated headline still reads as one. */
export function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  const cut = text.slice(0, maxLength);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

const DIRECTION_LABEL: Record<SignalDirection, string> = {
  bullish: '🟢 BULLISH',
  bearish: '🔴 BEARISH',
  neutral: '⚪ NEUTRAL',
};

/** Renders a signal as a Telegram MarkdownV2 message. */
export function formatAlert(signal: AlertInput): string {
  const lines = [
    `${DIRECTION_LABEL[signal.direction]} *${escapeMarkdownV2(signal.symbol)}*`,
    escapeMarkdownV2(signal.ruleName),
    '',
    ...formatMetrics(signal.ruleType, signal.metrics),
    '',
    `_${escapeMarkdownV2(signal.sourcePath)} path • ${escapeMarkdownV2(
      signal.triggeredAt.toISOString(),
    )}_`,
  ];

  return lines.join('\n');
}

/**
 * One branch per rule type, so an alert reads like the rule that produced it
 * rather than as a generic dump of the metrics blob.
 */
function formatMetrics(ruleType: string, metrics: SignalMetrics): string[] {
  switch (ruleType) {
    case 'pct_move':
      return [
        field('Move', percent(metrics.percentMove)),
        field('Window', `${numeric(metrics.windowMinutes)}m`),
        field(
          'Price',
          `${numeric(metrics.firstPrice)} → ${numeric(metrics.lastPrice)}`,
        ),
      ];

    case 'volume_ratio':
      return [
        field('Volume', `${numeric(metrics.volumeRatio, 2)}× average`),
        field('This bucket', numeric(metrics.currentVolume)),
        field('Baseline', numeric(metrics.baselineVolume, 1)),
      ];

    case 'rsi':
      return [
        field('RSI', numeric(metrics.rsi, 1)),
        field('Period', numeric(metrics.period)),
      ];

    case 'sma_cross':
      return [
        field('Fast', numeric(metrics.fast, 3)),
        field('Slow', numeric(metrics.slow, 3)),
        field(
          'Periods',
          `${numeric(metrics.fastPeriod)}/${numeric(metrics.slowPeriod)}`,
        ),
      ];

    case 'headline_spike':
      return [
        field('Headlines', numeric(metrics.headlineCount)),
        field('Window', `${numeric(metrics.windowMinutes)}m`),
        field('Sentiment', numeric(metrics.averageSentiment, 2)),
      ];

    case 'news_sentiment':
      return [
        field('Sentiment', numeric(metrics.averageSentiment, 2)),
        field('Articles', numeric(metrics.articleCount)),
      ];

    case 'mention_spike':
      return [
        field('Mentions', numeric(metrics.mentionCount)),
        field('Window', `${numeric(metrics.windowMinutes)}m`),
      ];

    default:
      // An unknown rule type still produces a readable alert rather than
      // nothing — better a generic message than a silently dropped signal.
      return Object.entries(metrics).map(([name, value]) =>
        field(name, numeric(value)),
      );
  }
}

function field(label: string, value: string): string {
  return `*${escapeMarkdownV2(label)}:* ${escapeMarkdownV2(value)}`;
}

function numeric(
  value: number | string | boolean | null | undefined,
  decimals = 2,
): string {
  if (value === null || value === undefined) return 'n/a';
  if (typeof value === 'number') {
    return Number.isInteger(value) ? String(value) : value.toFixed(decimals);
  }
  return String(value);
}

function percent(value: number | string | boolean | null | undefined): string {
  if (typeof value !== 'number') return 'n/a';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}
