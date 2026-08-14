import type { AIMessage } from '@langchain/core/messages';
import type { ChatModel } from '../llm.provider';
import {
  windowDigestSchema,
  type WindowDigest,
} from '../schemas/verdict.schema';
import { tokensUsed } from './article-intel.chain';

export type WindowKind = 'interval' | 'hourly';

/** One symbol's price action over the window. */
export interface WindowMove {
  symbol: string;
  open: number;
  close: number;
  percentChange: number;
  volume: number;
}

/** One deduplicated article from the window. Indices refer to this list. */
export interface WindowArticle {
  headline: string;
  summary: string | null;
  publisher: string | null;
  publishedAt: number;
}

export interface WindowDigestContext {
  kind: WindowKind;
  since: Date;
  until: Date;
  moves: readonly WindowMove[];
  articles: readonly WindowArticle[];
  signals: readonly { symbol: string; ruleName: string; direction: string }[];
  recommendations: readonly { symbol: string; kind: string }[];
  /** Every article ingested in the window, before deduplication. */
  articleCount: number;
}

export interface WindowDigestResult {
  digest: WindowDigest;
  tokens: number;
}

/**
 * Two constants rather than one with a conditional clause, so each is
 * byte-stable across every call of its kind and prompt caching applies to both.
 */
const SHARED_PROMPT = `You write the periodic market digest for a systematic trading assistant. The reader follows a small number of US equities and wants to know what actually happened in this window and what mattered.

You are given: price moves for the window, a numbered list of the window's news articles (already deduplicated, so syndicated copies of one story appear once), the deterministic rules that triggered, and any new buy candidates.

Return:
- summary: what happened in this window, in plain prose. Tie moves to the news that explains them, and say plainly when a move has no news behind it — that is useful information, not a gap to paper over. Refer to articles as [n] using their index. Under 700 characters.
- ranked: the articles that mattered most, each with its articleIndex, an importance from 0 to 1, one clause on why it matters, and the symbols it concerns. Rank on consequence for the reader's positions, not on how dramatic the headline is. Include only articles that genuinely mattered; an empty list is a valid answer for a quiet window.

Rules:
- Cite only articleIndex values from the list you were given.
- Do not introduce facts, numbers, or price targets that are not in what you were shown.
- Do not pad. A quiet window deserves two sentences, not seven.`;

const INTERVAL_PROMPT = `${SHARED_PROMPT}
- predictions: return an empty array. This digest does not make calls.`;

const HOURLY_PROMPT = `${SHARED_PROMPT}
- predictions: up to three symbols you expect to move, each with a stance, an expectedMovePercent (signed, or null if you would be guessing), a horizonDays of 1, 5 or 20, your confidence from 0 to 1, the articleIndexes supporting it, and reasoning under 200 characters.

Predictions are recorded and later scored against what the price actually did. A prediction resting on one article, or on no article, will be discarded before it reaches the reader — so only make a call you can point at two independent articles for. Returning an empty array is the right answer most hours.`;

export async function writeWindowDigest(
  model: ChatModel,
  context: WindowDigestContext,
): Promise<WindowDigestResult> {
  const structured = model.withStructuredOutput(windowDigestSchema, {
    name: 'window_digest',
    includeRaw: true,
  });

  const response = await structured.invoke([
    {
      role: 'system',
      content: context.kind === 'hourly' ? HOURLY_PROMPT : INTERVAL_PROMPT,
    },
    { role: 'user', content: renderWindowContext(context) },
  ]);

  return {
    digest: response.parsed,
    tokens: tokensUsed(response.raw as AIMessage),
  };
}

const MAX_SUMMARY_LENGTH = 240;

/** Pure, so the prompt body can be asserted on in a test without a model. */
export function renderWindowContext(context: WindowDigestContext): string {
  const sections = [
    `window: ${context.since.toISOString()} to ${context.until.toISOString()}`,
  ];

  sections.push(
    context.moves.length === 0
      ? 'price moves: none recorded'
      : [
          'price moves:',
          ...context.moves.map(
            (move) =>
              `- ${move.symbol} ${move.open.toFixed(2)} → ${move.close.toFixed(2)} (${signed(move.percentChange)}%), volume ${Math.round(move.volume)}`,
          ),
        ].join('\n'),
  );

  sections.push(
    context.articles.length === 0
      ? 'articles: none'
      : [
          `articles (${context.articleCount} ingested, ${context.articles.length} distinct stories):`,
          ...context.articles.map(renderArticle),
        ].join('\n'),
  );

  sections.push(
    context.signals.length === 0
      ? 'triggered rules: none'
      : [
          'triggered rules:',
          ...context.signals.map(
            (signal) =>
              `- ${signal.symbol} ${signal.direction} — ${signal.ruleName}`,
          ),
        ].join('\n'),
  );

  sections.push(
    context.recommendations.length === 0
      ? 'new buy candidates: none'
      : [
          'new buy candidates:',
          ...context.recommendations.map(
            (entry) => `- ${entry.symbol} (${entry.kind})`,
          ),
        ].join('\n'),
  );

  return sections.join('\n\n');
}

function renderArticle(article: WindowArticle, index: number): string {
  const publisher = article.publisher ?? 'unknown';
  const published = new Date(article.publishedAt).toISOString();
  const summary = article.summary?.trim().slice(0, MAX_SUMMARY_LENGTH) ?? '';

  return `[${index}] ${publisher} · ${published} · ${article.headline}${
    summary ? ` — ${summary}` : ''
  }`;
}

function signed(value: number): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;
}
