import type { AIMessage } from '@langchain/core/messages';
import type { ChatModel } from '../llm.provider';
import {
  articleIntelBatchSchema,
  type ArticleIntel,
} from '../schemas/article-intel.schema';

/** One article as the model sees it. */
export interface PromptArticle {
  headline: string;
  summary: string | null;
  publisher: string;
  publishedAt: Date;
}

export interface ExtractionResult {
  readings: ArticleIntel[];
  tokens: number;
}

/**
 * Headline and summary are truncated to this before being sent.
 *
 * A news summary is usually the first paragraph restating the headline, and the
 * information density collapses after a couple of sentences. Paying for 2,000
 * characters of boilerplate per article, twelve articles per call, every five
 * minutes, is most of what an unbounded version of this would cost.
 */
const MAX_FIELD_LENGTH = 400;

/**
 * The instructions, held in a module constant so the exact same bytes are sent
 * on every call.
 *
 * That matters for money, not just tidiness: OpenAI caches identical prompt
 * prefixes automatically, and a system message that varies — by timestamp, by
 * symbol list, by anything — never hits that cache. Everything variable goes in
 * the user message instead.
 */
const SYSTEM_PROMPT = `You read financial news for a systematic trading assistant and return structured data only.

For each numbered article, decide:

- catalyst: what kind of event it describes. Use "macro" for market-wide or policy news with no single company, and "other" only when nothing else fits.
- primarySymbols: US-listed tickers the article is *about*. At most four. Leave empty if the article names no company you are confident about — an empty list is a correct answer and is far better than a guess.
- peerSymbols: US-listed tickers affected only by read-through (a supplier, a customer, a direct competitor). At most six.
- themes: the narrative the article belongs to, as a short lowercase noun phrase a human would recognise ("data centre buildout", "glp-1 supply", "tariff escalation"). At most three. Prefer reusing an obvious existing phrasing over inventing a new one.
- sector: the GICS sector the article mostly concerns, or null when it spans several.
- sentiment: -1 (clearly bad for the named companies) to 1 (clearly good). Judge the effect on the company, not the tone of the writing.
- forwardLooking: true only when the article implies something about the future, rather than reporting a price move that already happened.
- horizonDays: roughly how far out that implication runs, or null rather than a guess.
- novelty: 0 when this is a rewrite of news the market has already absorbed, 1 when it is genuinely new information.
- confidence: how sure you are of this whole reading, 0 to 1. Be strict. A reading above 0.6 may cause the system to start tracking a stock automatically, so use high values only when the article states something concrete about a clearly identified company.
- rationale: one sentence, under 280 characters, on why this matters.

Rules:
- Only use ticker symbols you actually recognise as US-listed equities. Never construct one from a company name you are unsure about. Invented tickers are the single worst failure mode here.
- Report what the article says. Do not add analysis, price targets, or recommendations.
- Return exactly one reading per article, with articleIndex matching the number given.`;

/**
 * Reads a batch of articles in one call.
 *
 * @returns the parsed readings and the real token usage, which the budget uses
 * to reconcile its reservation.
 */
export async function extractArticleIntel(
  model: ChatModel,
  articles: readonly PromptArticle[],
): Promise<ExtractionResult> {
  const structured = model.withStructuredOutput(articleIntelBatchSchema, {
    name: 'article_intel_batch',
    includeRaw: true,
  });

  const response = await structured.invoke([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: renderArticles(articles) },
  ]);

  return {
    readings: response.parsed.readings.filter(
      (reading) => reading.articleIndex < articles.length,
    ),
    tokens: tokensUsed(response.raw as AIMessage),
  };
}

/** Numbered so `articleIndex` maps back to the caller's array. */
export function renderArticles(articles: readonly PromptArticle[]): string {
  return articles
    .map((article, index) => {
      const lines = [
        `[${index}] ${clip(article.headline)}`,
        `source: ${clip(article.publisher, 60)} • ${article.publishedAt.toISOString()}`,
      ];
      if (article.summary) lines.push(clip(article.summary));
      return lines.join('\n');
    })
    .join('\n\n');
}

function clip(text: string, maxLength = MAX_FIELD_LENGTH): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  return collapsed.length <= maxLength
    ? collapsed
    : `${collapsed.slice(0, maxLength)}…`;
}

/** Zero when the provider reported nothing, which the budget treats as free. */
export function tokensUsed(message: AIMessage | undefined): number {
  return message?.usage_metadata?.total_tokens ?? 0;
}
