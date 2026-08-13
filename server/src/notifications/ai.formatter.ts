import { escapeMarkdownV2, markdownV2Link, truncate } from './alert.formatter';

/** A ticker the AI layer has just admitted to the universe. */
export interface AiAdmissionInput {
  symbol: string;
  name: string | null;
  sectorSlug: string | null;
  catalyst: string;
  /** 0-1, as the model reported it. */
  confidence: number;
  aiScore: number;
  aiRating: string;
  rationale: string;
  themes: readonly string[];
  headline: string;
  url: string | null;
  publisher: string;
}

/** A revised rating for a ticker already in the universe. */
export interface AiRerateInput {
  symbol: string;
  previousScore: number | null;
  previousRating: string | null;
  aiScore: number;
  aiRating: string;
  confidence: number;
  /** The deterministic score, for comparison. */
  deterministicScore: number | null;
  thesis: string;
  trigger: string;
}

/** An emerging theme, and the symbols carrying it. */
export interface AiThemeInput {
  label: string;
  sectorSlug: string | null;
  momentumZScore: number | null;
  articleCount: number;
  meanSentiment: number | null;
  symbols: readonly string[];
  summary: string;
}

/** A retrieval-augmented digest for one signal. */
export interface AiDigestInput {
  symbol: string;
  ruleName: string;
  direction: string;
  score: number | null;
  buyRating: string | null;
  digest: string;
  /** How many past events informed it; 0 means the model had no precedent. */
  precedentCount: number;
}

const RATING_LABEL: Record<string, string> = {
  strong_sell: '🔴 STRONG SELL',
  sell: '🟠 SELL',
  hold: '⚪ HOLD',
  buy: '🟢 BUY',
  strong_buy: '🟢 STRONG BUY',
};

/**
 * The message announcing that the AI has started tracking a symbol.
 *
 * Deliberately verbose about *why*. This is the one place the system acts on a
 * model's judgement rather than a threshold, so the message has to carry enough
 * for a reader to disagree with it: the catalyst, the confidence, the model's own
 * sentence, and a link to the article it read.
 */
export function formatAiAdmission(input: AiAdmissionInput): string {
  const lines = [
    `🤖 *AI TRACKING* ${escapeMarkdownV2(input.symbol)}` +
      (input.name ? ` — ${escapeMarkdownV2(truncate(input.name, 48))}` : ''),
    '',
    field('Catalyst', input.catalyst.replace(/_/g, ' ')),
    field('Confidence', `${(input.confidence * 100).toFixed(0)}%`),
    field(
      'AI rating',
      `${input.aiScore.toFixed(0)}/100 (${RATING_LABEL[input.aiRating] ?? input.aiRating})`,
    ),
  ];

  if (input.sectorSlug) {
    lines.push(field('Sector', input.sectorSlug.replace(/-/g, ' ')));
  }
  if (input.themes.length > 0) {
    lines.push(field('Theme', input.themes.join(', ')));
  }

  lines.push('', `_${escapeMarkdownV2(truncate(input.rationale, 280))}_`, '');
  lines.push(
    input.url
      ? markdownV2Link(truncate(input.headline, 90), input.url)
      : escapeMarkdownV2(truncate(input.headline, 90)),
  );
  lines.push(`_${escapeMarkdownV2(input.publisher)}_`);

  return lines.join('\n');
}

/** The message for a rating the AI has revised. */
export function formatAiRerate(input: AiRerateInput): string {
  const from =
    input.previousScore === null
      ? 'n/a'
      : `${input.previousScore.toFixed(0)}/100`;
  const previous = input.previousRating
    ? ` (${input.previousRating.replace(/_/g, ' ')})`
    : '';

  return [
    // No hyphen in the literal: `-` is reserved in MarkdownV2, and an unescaped
    // one makes Telegram reject the entire message with a 400.
    `🤖 *AI RATING UPDATE* ${escapeMarkdownV2(input.symbol)}`,
    '',
    field(
      'AI rating',
      `${from}${previous} → ${input.aiScore.toFixed(0)}/100 (${
        RATING_LABEL[input.aiRating] ?? input.aiRating
      })`,
    ),
    field('Confidence', `${(input.confidence * 100).toFixed(0)}%`),
    field(
      'Rule score',
      input.deterministicScore === null
        ? 'n/a'
        : `${input.deterministicScore.toFixed(0)}/100`,
    ),
    field('Triggered by', input.trigger),
    '',
    `_${escapeMarkdownV2(truncate(input.thesis, 500))}_`,
  ].join('\n');
}

/** The message for a theme whose coverage rate has broken out. */
export function formatAiTheme(input: AiThemeInput): string {
  const lines = [
    `📈 *EMERGING THEME* ${escapeMarkdownV2(input.label)}`,
    '',
    field('Articles', `${input.articleCount} in 24h`),
  ];

  if (input.momentumZScore !== null) {
    lines.push(
      field('Momentum', `${input.momentumZScore.toFixed(1)}σ above normal`),
    );
  }
  if (input.meanSentiment !== null) {
    lines.push(field('Sentiment', input.meanSentiment.toFixed(2)));
  }
  if (input.sectorSlug) {
    lines.push(field('Sector', input.sectorSlug.replace(/-/g, ' ')));
  }
  if (input.symbols.length > 0) {
    lines.push(field('Symbols', input.symbols.join(', ')));
  }

  lines.push('', `_${escapeMarkdownV2(truncate(input.summary, 500))}_`);

  return lines.join('\n');
}

/**
 * The RAG digest for a signal.
 *
 * The precedent count is shown rather than hidden: a digest written with no
 * similar past event to draw on is a weaker claim than one with four, and a
 * reader should be able to see which they are looking at.
 */
export function formatAiDigest(input: AiDigestInput): string {
  const lines = [
    `🤖 *AI DIGEST* ${escapeMarkdownV2(input.symbol)} — ${escapeMarkdownV2(
      input.ruleName,
    )}`,
    '',
    `_${escapeMarkdownV2(truncate(input.digest, 900))}_`,
    '',
  ];

  if (typeof input.score === 'number') {
    const rating = input.buyRating
      ? ` (${input.buyRating.replace(/_/g, ' ')})`
      : '';
    lines.push(field('Score', `${input.score.toFixed(0)}/100${rating}`));
  }

  lines.push(
    field(
      'Precedent',
      input.precedentCount === 0
        ? 'none on record'
        : `${input.precedentCount} similar past event(s)`,
    ),
  );

  return lines.join('\n');
}

function field(label: string, value: string): string {
  return `*${escapeMarkdownV2(label)}:* ${escapeMarkdownV2(value)}`;
}
