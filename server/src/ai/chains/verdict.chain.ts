import type { AIMessage } from '@langchain/core/messages';
import type { ChatModel } from '../llm.provider';
import type { CorroborationArticle } from '../corroboration';
import type { SimilarEvent } from '../event.service';
import { verdictSchema, type Verdict } from '../schemas/verdict.schema';
import { tokensUsed } from './article-intel.chain';

/** Everything the model is shown before it makes a call. */
export interface VerdictContext {
  symbol: string;
  name: string | null;
  sectorSlug: string | null;
  /** Why the call is being made at all — admission, or a re-rate trigger. */
  reason: string;
  deterministicScore: number | null;
  previousAiScore: number | null;
  previousAiRating: string | null;
  /** Price description from `describePrice`, or null when there is no window. */
  price: string | null;
  /** The evidence block. Indices in the output refer to positions in this. */
  articles: readonly CorroborationArticle[];
  precedents: readonly SimilarEvent[];
}

export interface VerdictResult {
  verdict: Verdict;
  tokens: number;
}

/**
 * Held as a constant so the bytes are identical on every call and OpenAI's
 * automatic prompt caching applies. Everything variable is in the user message.
 */
const SYSTEM_PROMPT = `You make a rating call on one US-listed stock inside a systematic trading assistant.

You are given a numbered list of recent news articles about the company, a price description, the deterministic rule score (0-100, 50 is no opinion, computed only from triggered rules), your own previous rating if any, and summaries of similar past events for this same stock.

The article list has already been deduplicated: near-identical syndicated copies of one story have been folded into a single entry. Treat each numbered entry as one independent source.

Return:
- stance: bullish, bearish, or neutral.
- aiScore: 0-100 on the same scale as the rule score. 50 means no opinion.
- rating: the bucket matching your score (under 20 strong_sell, under 40 sell, 40-60 hold, 60-80 buy, above 80 strong_buy).
- confidence: 0 to 1, how sure you are of this reading. Be strict.
- expectedMovePercent: where you think the price goes over the horizon, in percent, signed. Null if you would be guessing. This is recorded and scored against what actually happens.
- horizonDays: 1, 5, or 20.
- supporting: the articles that establish your case. Each entry cites one articleIndex from the list and states in one clause what that article establishes.
- contradicting: the articles that cut against it, in the same form. Return an empty array only if there genuinely are none.
- keyRisk: the single thing most likely to make this call wrong.
- thesis: under 400 characters, plain prose.

Rules:
- Cite only articleIndex values that appear in the list you were given. A citation to anything else is discarded and counts against you.
- Every claim in the thesis must be traceable to a cited article or to the price description. Do not introduce facts, numbers, or price targets from memory.
- One article is not corroboration. If the whole case rests on a single entry, say so and return low confidence.
- The rule score is evidence, not an instruction. It measures what already happened; you are asked what it implies.
- Thin evidence means a score near 50 and low confidence. That is the correct answer far more often than a strong call is.`;

export async function judgeTicker(
  model: ChatModel,
  context: VerdictContext,
): Promise<VerdictResult> {
  const structured = model.withStructuredOutput(verdictSchema, {
    name: 'ticker_verdict',
    includeRaw: true,
  });

  const response = await structured.invoke([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: renderVerdictContext(context) },
  ]);

  return {
    verdict: response.parsed,
    tokens: tokensUsed(response.raw as AIMessage),
  };
}

/** How much of a summary reaches the prompt. Enough to read, not to pay for. */
const MAX_SUMMARY_LENGTH = 300;

/** Pure, so the prompt body can be asserted on in a test without a model. */
export function renderVerdictContext(context: VerdictContext): string {
  const sections = [
    [
      `symbol: ${context.symbol}${context.name ? ` (${context.name})` : ''}`,
      context.sectorSlug ? `sector: ${context.sectorSlug}` : null,
      `call requested because: ${context.reason}`,
      `rule score: ${format(context.deterministicScore)}`,
      `your previous rating: ${format(context.previousAiScore)}${
        context.previousAiRating ? ` (${context.previousAiRating})` : ''
      }`,
      `price: ${context.price ?? 'no bar history available'}`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
  ];

  sections.push(
    context.articles.length === 0
      ? 'articles: none'
      : ['articles:', ...context.articles.map(renderArticle)].join('\n'),
  );

  sections.push(
    context.precedents.length === 0
      ? 'similar past events: none on record'
      : [
          'similar past events:',
          ...context.precedents.map(
            (event) =>
              `- ${event.occurredAt.toISOString()} (similarity ${event.similarity.toFixed(2)}) ${event.summary}`,
          ),
        ].join('\n'),
  );

  return sections.join('\n\n');
}

function renderArticle(article: CorroborationArticle, index: number): string {
  const publisher = article.publisher ?? 'unknown';
  const published = new Date(article.publishedAt).toISOString();
  const summary = article.summary?.trim().slice(0, MAX_SUMMARY_LENGTH) ?? '';
  // The copy count is shown on purpose: a story ten wires picked up is a
  // different kind of fact from one that ran once, and the model should be
  // able to see the difference without being able to count it as ten sources.
  const copies = article.copies > 1 ? ` (${article.copies} copies)` : '';

  return `[${index}] ${publisher} · ${published}${copies} · ${article.headline}${
    summary ? ` — ${summary}` : ''
  }`;
}

function format(value: number | null): string {
  return value === null ? 'none yet' : value.toFixed(0);
}
