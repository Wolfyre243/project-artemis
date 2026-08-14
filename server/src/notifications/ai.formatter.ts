import { escapeMarkdownV2, markdownV2Link, truncate } from './alert.formatter';

/** One article a verdict leaned on, already resolved to a real row. */
export interface VerdictCitationView {
  headline: string;
  publisher: string | null;
  url: string | null;
  claim: string;
}

/** The track record, as `ForecastService.calibration` reports it. */
export interface CalibrationView {
  samples: number;
  directionalHitRate: number | null;
}

/**
 * A corroborated call on a symbol — an admission or a revised rating.
 *
 * One shape for both because the reader is being told the same thing either
 * way: what the system now thinks, how sure it is, what it is reading, and
 * what would make it wrong. Which door the call came through is a detail.
 */
export interface AiVerdictInput {
  kind: 'admission' | 'rerate';
  symbol: string;
  name: string | null;
  sectorSlug: string | null;
  stance: string;
  aiScore: number;
  rating: string;
  /** The composite gate value, 0-1. Not the model's self-report. */
  conviction: number;
  expectedMovePercent: number | null;
  horizonDays: number;
  thesis: string;
  keyRisk: string;
  independentSources: number;
  publishers: readonly string[];
  citations: readonly VerdictCitationView[];
  calibration: CalibrationView;
  /** Below this many graded forecasts, no track record is printed at all. */
  minimumSamples: number;
  /** Re-rates only: what the rating was before. */
  previousScore?: number | null;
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

const STANCE_MARK: Record<string, string> = {
  bullish: '🟢',
  bearish: '🔴',
  neutral: '⚪',
};

/**
 * A corroborated call, in six lines.
 *
 * Short on purpose. The old admission message spelled out catalyst, sector,
 * themes and confidence as separate labelled fields, which read as a form
 * rather than as a claim. What a reader actually needs to disagree is the
 * call, its size, the reasoning, what would break it, and what it is built on
 * — and the evidence line is worth more than all the dropped fields together,
 * because it is the part the model does not control.
 *
 * The track record line is omitted entirely below `minimumSamples`. A hit rate
 * over four forecasts is noise, and printing it would be claiming an accuracy
 * the system has not measured.
 */
export function formatAiVerdict(input: AiVerdictInput): string {
  const mark = STANCE_MARK[input.stance] ?? '⚪';
  const rating = RATING_LABEL[input.rating] ?? input.rating;
  const previous =
    input.kind === 'rerate' && typeof input.previousScore === 'number'
      ? `${input.previousScore.toFixed(0)} → `
      : '';

  const lines = [
    `${mark} *${escapeMarkdownV2(input.symbol)}* — ${escapeMarkdownV2(
      rating,
    )} ${escapeMarkdownV2(`${previous}${input.aiScore.toFixed(0)}/100`)} · ${escapeMarkdownV2(
      `conviction ${(input.conviction * 100).toFixed(0)}%`,
    )}`,
  ];

  if (input.name && input.kind === 'admission') {
    lines.push(`_${escapeMarkdownV2(truncate(input.name, 48))}_`);
  }

  if (input.expectedMovePercent !== null) {
    lines.push(
      escapeMarkdownV2(
        `Expected ${signedPercent(input.expectedMovePercent)} over ${input.horizonDays}d.`,
      ),
    );
  }

  lines.push('', escapeMarkdownV2(truncate(input.thesis, 400)));
  lines.push(`*Risk:* ${escapeMarkdownV2(truncate(input.keyRisk, 140))}`);
  lines.push('', evidenceLine(input));

  const sources = citationLinks(input.citations);
  if (sources) lines.push(sources);

  const record = trackRecord(input.calibration, input.minimumSamples);
  if (record) lines.push(record);

  return lines.join('\n');
}

function evidenceLine(input: AiVerdictInput): string {
  const publishers =
    input.publishers.length > 0
      ? ` \\(${escapeMarkdownV2(input.publishers.slice(0, 4).join(', '))}\\)`
      : '';
  return (
    `*Evidence:* ${escapeMarkdownV2(
      `${input.independentSources} independent source${input.independentSources === 1 ? '' : 's'}`,
    )}` + publishers
  );
}

/** One link per cited article, publisher-labelled, so a claim can be checked. */
function citationLinks(
  citations: readonly VerdictCitationView[],
): string | null {
  const linked = citations
    .slice(0, 3)
    .map((citation) => {
      const label = citation.publisher ?? truncate(citation.headline, 40);
      return citation.url
        ? markdownV2Link(label, citation.url)
        : escapeMarkdownV2(label);
    })
    .filter((entry) => entry.length > 0);

  return linked.length === 0 ? null : `_Cited:_ ${linked.join(' · ')}`;
}

function trackRecord(
  calibration: CalibrationView,
  minimumSamples: number,
): string | null {
  if (
    calibration.directionalHitRate === null ||
    calibration.samples < minimumSamples
  ) {
    return null;
  }

  return escapeMarkdownV2(
    `Track record: ${(calibration.directionalHitRate * 100).toFixed(0)}% directional (n=${calibration.samples})`,
  );
}

function signedPercent(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(1)}%`;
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

/** One article the model ranked, resolved back to a real row. */
export interface RankedArticleView {
  headline: string;
  publisher: string | null;
  url: string | null;
  why: string;
  symbols: readonly string[];
}

/** One call made inside a digest, already past the conviction gate. */
export interface DigestPredictionView {
  symbol: string;
  stance: string;
  expectedMovePercent: number | null;
  horizonDays: number;
  conviction: number;
  reasoning: string;
}

export interface WindowDigestInput {
  kind: 'interval' | 'hourly';
  since: Date;
  until: Date;
  summary: string;
  ranked: readonly RankedArticleView[];
  predictions: readonly DigestPredictionView[];
  signalCount: number;
  articleCount: number;
  recommendationCount: number;
}

const ET_TIME = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/**
 * An AI-written digest of one window.
 *
 * What separates it from the template digest it replaces: the template listed
 * everything that happened and left the reader to work out which parts
 * mattered. This states what happened in prose, then names the handful of
 * articles that mattered and why. The link on each is read from our own `news`
 * row by index — the model chooses what to rank, never what to link to.
 */
export function formatWindowDigest(input: WindowDigestInput): string {
  const heading = input.kind === 'hourly' ? 'Artemis hourly' : 'Artemis digest';
  const lines = [
    `*${escapeMarkdownV2(heading)}* ${escapeMarkdownV2(
      `${ET_TIME.format(input.since)}–${ET_TIME.format(input.until)} ET`,
    )}`,
    '',
    escapeMarkdownV2(truncate(input.summary, 700)),
  ];

  if (input.ranked.length > 0) {
    lines.push('', '*What mattered*');
    input.ranked.forEach((article, index) => {
      const label = article.publisher ?? truncate(article.headline, 40);
      const link = article.url
        ? markdownV2Link(label, article.url)
        : escapeMarkdownV2(label);
      const symbols =
        article.symbols.length > 0
          ? `*${escapeMarkdownV2(article.symbols.join(', '))}* — `
          : '';
      lines.push(
        `${index + 1}\\. ${symbols}${escapeMarkdownV2(
          truncate(article.why, 120),
        )} · ${link}`,
      );
    });
  }

  if (input.predictions.length > 0) {
    lines.push('', '*Where this is headed*');
    for (const prediction of input.predictions) {
      const mark = STANCE_MARK[prediction.stance] ?? '⚪';
      const move =
        prediction.expectedMovePercent === null
          ? `${prediction.horizonDays}d`
          : `${signedPercent(prediction.expectedMovePercent)} over ${prediction.horizonDays}d`;
      lines.push(
        `${mark} *${escapeMarkdownV2(prediction.symbol)}* ${escapeMarkdownV2(
          move,
        )} · ${escapeMarkdownV2(
          `conviction ${(prediction.conviction * 100).toFixed(0)}%`,
        )}`,
      );
      lines.push(`   ${escapeMarkdownV2(truncate(prediction.reasoning, 140))}`);
    }
  }

  const tally = [
    `${input.signalCount} signal(s)`,
    `${input.articleCount} article(s)`,
    `${input.recommendationCount} buy candidate(s)`,
  ].join(' • ');
  lines.push('', `_${escapeMarkdownV2(tally)}_`);

  return lines.join('\n');
}

function field(label: string, value: string): string {
  return `*${escapeMarkdownV2(label)}:* ${escapeMarkdownV2(value)}`;
}
