import type { SignalDirection } from '@artemis/shared';
import { escapeMarkdownV2, markdownV2Link, truncate } from './alert.formatter';

/** Longest headline rendered before it is cut at a word boundary. */
const HEADLINE_MAX_LENGTH = 110;

export interface DigestSignal {
  symbol: string;
  ruleName: string;
  direction: SignalDirection;
}

export interface DigestHeadline {
  headline: string;
  url: string | null;
  publisher: string | null;
  publishedAt: Date;
  /** Tickers the article was linked to; empty for unresolved market news. */
  symbols: string[];
}

export interface DigestRecommendation {
  symbol: string;
  /**
   * Null for screener-sourced candidates, which have no mention history —
   * their justification is the move and the volume instead.
   */
  mentionCount: number | null;
  kind: RecommendationKind;
  /** Same-day percent change at admission, when the scan recorded one. */
  percentChange: number | null;
}

/** Mirrors the `recommendation_kind` pgEnum. */
export type RecommendationKind =
  'news_mention' | 'mover' | 'most_active' | 'sector_screen' | 'ai_news';

/** How each discovery door reads in a digest line. */
const KIND_LABEL: Record<RecommendationKind, string> = {
  news_mention: 'news',
  mover: 'mover',
  most_active: 'volume',
  sector_screen: 'sector screen',
  ai_news: 'AI read',
};

export interface PriceMove {
  symbol: string;
  open: number;
  close: number;
  high: number;
  low: number;
  percentChange: number | null;
  volume: number;
}

export interface FiveMinuteDigestData {
  signals: DigestSignal[];
  recommendations: DigestRecommendation[];
  headlines: DigestHeadline[];
  /** Total articles ingested in the window, of which `headlines` is a sample. */
  articleCount: number;
}

export interface HourlyDigestData {
  moves: PriceMove[];
  headlines: DigestHeadline[];
  signalCount: number;
  recommendations: DigestRecommendation[];
  articleCount: number;
  /** Movers listed before the block truncates. */
  maxMoves: number;
}

const DIRECTION_MARK: Record<SignalDirection, string> = {
  bullish: '🟢',
  bearish: '🔴',
  neutral: '⚪',
};

/**
 * The short interval digest, in its deterministic form.
 *
 * This is the fallback the AI digest degrades to; the AI layer renders the
 * same window when it is available. Kept because a digest that only arrives
 * when the LLM is healthy is not a digest.
 *
 * @returns null when nothing happened. Article count alone no longer counts as
 * something happening: the feed always has articles in it, so gating on that
 * meant the digest fired every interval regardless, which is exactly what
 * trains readers to ignore a channel.
 */
export function formatFiveMinuteDigest(
  data: FiveMinuteDigestData,
): string | null {
  const { signals, recommendations, headlines, articleCount } = data;

  if (signals.length === 0 && recommendations.length === 0) return null;

  const lines = ['*Artemis digest*', ''];

  if (signals.length > 0) {
    lines.push(`*Signals \\(${signals.length}\\)*`);
    for (const signal of signals.slice(0, 10)) {
      lines.push(
        `${DIRECTION_MARK[signal.direction]} *${escapeMarkdownV2(signal.symbol)}* — ${escapeMarkdownV2(signal.ruleName)}`,
      );
    }
    lines.push('');
  }

  if (recommendations.length > 0) {
    lines.push(`*Buy candidates \\(${recommendations.length}\\)*`);
    for (const candidate of recommendations) {
      lines.push(
        `• *${escapeMarkdownV2(candidate.symbol)}* — ${describeCandidate(candidate)}`,
      );
    }
    lines.push('');
  }

  if (headlines.length > 0) {
    lines.push(`*Top headlines \\(${articleCount} article\\(s\\) ingested\\)*`);
    lines.push(...headlines.map(formatHeadline));
  } else if (articleCount > 0) {
    lines.push(`*Articles ingested:* ${articleCount}`);
  }

  return lines.join('\n').trimEnd();
}

/**
 * The hourly digest: what price actually did over the hour, plus the headlines
 * behind it. Sent even when no rule fired, because "nothing tripped a threshold"
 * is itself worth knowing once an hour.
 */
export function formatHourlyDigest(data: HourlyDigestData): string | null {
  const { moves, headlines, signalCount, recommendations, articleCount } = data;

  if (moves.length === 0 && headlines.length === 0 && signalCount === 0) {
    return null;
  }

  const lines = ['*Artemis hourly digest*', ''];

  if (moves.length > 0) {
    lines.push('*Price movement — last hour*');
    // `moves` arrives sorted by absolute change, so truncating keeps the ones
    // worth reading. Printing one line per symbol that happened to have a bar
    // made this the longest message the system sent, most of it noise.
    for (const move of moves.slice(0, data.maxMoves)) {
      lines.push(formatMove(move));
    }
    if (moves.length > data.maxMoves) {
      lines.push(`_\\+${moves.length - data.maxMoves} more_`);
    }
    lines.push('');
  }

  if (headlines.length > 0) {
    lines.push('*Notable headlines*');
    lines.push(...headlines.map(formatHeadline));
    lines.push('');
  }

  const summary = [
    `${signalCount} signal\\(s\\)`,
    `${articleCount} article\\(s\\)`,
  ];
  if (recommendations.length > 0) {
    summary.push(
      `${recommendations.length} buy candidate\\(s\\): ${recommendations
        .map((candidate) => escapeMarkdownV2(candidate.symbol))
        .join(', ')}`,
    );
  }
  lines.push(`_${summary.join(' • ')}_`);

  return lines.join('\n').trimEnd();
}

/**
 * Says why a candidate is in the list. Screener candidates carry no mention
 * count, so the line leads with the move that surfaced them instead of
 * printing "null mentions".
 */
function describeCandidate(candidate: DigestRecommendation): string {
  const parts: string[] = [];

  if (candidate.mentionCount !== null) {
    parts.push(`${candidate.mentionCount} mentions`);
  }
  if (candidate.percentChange !== null) {
    const sign = candidate.percentChange >= 0 ? '+' : '';
    parts.push(
      escapeMarkdownV2(`${sign}${candidate.percentChange.toFixed(2)}%`),
    );
  }
  parts.push(escapeMarkdownV2(`via ${KIND_LABEL[candidate.kind]}`));

  return parts.join(', ');
}

function formatMove(move: PriceMove): string {
  const mark =
    move.percentChange === null || Math.abs(move.percentChange) < 0.05
      ? '⚪'
      : move.percentChange > 0
        ? '🟢'
        : '🔴';

  const change =
    move.percentChange === null
      ? 'n/a'
      : `${move.percentChange > 0 ? '+' : ''}${move.percentChange.toFixed(2)}%`;

  const detail = `${money(move.open)} → ${money(move.close)} \\(H ${money(move.high)} / L ${money(move.low)}\\), vol ${compactNumber(move.volume)}`;

  return `${mark} *${escapeMarkdownV2(move.symbol)}* ${escapeMarkdownV2(change)} — ${detail}`;
}

function formatHeadline(item: DigestHeadline): string {
  const tags =
    item.symbols.length > 0
      ? `*${escapeMarkdownV2(item.symbols.slice(0, 3).join(', '))}* — `
      : '';

  const headline = escapeMarkdownV2(
    truncate(item.headline, HEADLINE_MAX_LENGTH),
  );

  // The publisher name carries the link, so the message stays readable; a bare
  // URL in a digest of eight headlines is unusable on a phone.
  const attribution = item.url
    ? ` ${markdownV2Link(item.publisher ?? 'source', item.url)}`
    : item.publisher
      ? ` _${escapeMarkdownV2(item.publisher)}_`
      : '';

  return `• ${tags}${headline}${attribution}`;
}

function money(value: number): string {
  return escapeMarkdownV2(value.toFixed(2));
}

/** 1_234_567 -> "1.2M", so volume does not dominate the line. */
function compactNumber(value: number): string {
  const units: [number, string][] = [
    [1_000_000_000, 'B'],
    [1_000_000, 'M'],
    [1_000, 'K'],
  ];

  for (const [size, suffix] of units) {
    if (value >= size) {
      return escapeMarkdownV2(`${(value / size).toFixed(1)}${suffix}`);
    }
  }
  return String(Math.round(value));
}
