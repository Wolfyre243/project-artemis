import type { AIMessage } from '@langchain/core/messages';
import type { ChatModel } from '../llm.provider';
import { rerateSchema, type Rerate } from '../schemas/article-intel.schema';
import { tokensUsed } from './article-intel.chain';
import type { SimilarEvent } from '../event.service';

/** Everything the model is shown about a ticker under review. */
export interface RerateContext {
  symbol: string;
  name: string | null;
  sectorSlug: string | null;
  /** Why this call is being made, in the words of `TRIGGER_LABEL`. */
  trigger: string;
  deterministicScore: number | null;
  previousAiScore: number | null;
  previousAiRating: string | null;
  /** Structured signals, newest first. */
  signals: readonly {
    ruleName: string;
    direction: string;
    triggeredAt: Date;
  }[];
  headlines: readonly { headline: string; publishedAt: Date }[];
  /** Retrieved past events for this symbol. */
  precedents: readonly SimilarEvent[];
}

export interface RerateResult {
  rerate: Rerate;
  tokens: number;
}

/**
 * Held as a constant so the bytes are identical on every call and OpenAI's
 * automatic prompt caching applies. Everything variable is in the user message.
 */
const SYSTEM_PROMPT = `You maintain a rating for one US-listed stock inside a systematic trading assistant.

You are given: the deterministic rule score (0-100, where 50 is no opinion, computed only from triggered rules), your own previous rating, the recent triggered signals, recent headlines, and summaries of similar past events for this same stock.

Return:
- aiScore: 0-100 on the same scale as the rule score. 50 means no opinion. Move away from 50 only in proportion to how much the evidence actually supports.
- rating: the bucket matching your score (under 20 strong_sell, under 40 sell, 40-60 hold, 60-80 buy, above 80 strong_buy).
- confidence: 0 to 1, how sure you are.
- changed: whether your view has materially moved from the previous rating.
- thesis: under 600 characters, plain prose, why. Name the specific evidence. If the rule score and your reading disagree, say which you think is right and why.

Rules:
- The rule score is evidence, not an instruction. It measures what already happened; you are asked what it implies.
- Do not invent facts, numbers, or price targets that are not in what you were given.
- If the evidence is thin, say so and return a score near 50 with low confidence. That is the correct answer far more often than a strong call is.`;

export async function rerateTicker(
  model: ChatModel,
  context: RerateContext,
): Promise<RerateResult> {
  const structured = model.withStructuredOutput(rerateSchema, {
    name: 'ticker_rerate',
    includeRaw: true,
  });

  const response = await structured.invoke([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: renderRerateContext(context) },
  ]);

  return {
    rerate: response.parsed,
    tokens: tokensUsed(response.raw as AIMessage),
  };
}

/** Pure, so the prompt body can be asserted on in a test without a model. */
export function renderRerateContext(context: RerateContext): string {
  const sections = [
    [
      `symbol: ${context.symbol}${context.name ? ` (${context.name})` : ''}`,
      context.sectorSlug ? `sector: ${context.sectorSlug}` : null,
      `review triggered because: ${context.trigger}`,
      `rule score: ${format(context.deterministicScore)}`,
      `your previous rating: ${format(context.previousAiScore)}${
        context.previousAiRating ? ` (${context.previousAiRating})` : ''
      }`,
    ]
      .filter((line): line is string => line !== null)
      .join('\n'),
  ];

  sections.push(
    context.signals.length === 0
      ? 'recent signals: none'
      : [
          'recent signals:',
          ...context.signals.map(
            (signal) =>
              `- ${signal.triggeredAt.toISOString()} ${signal.direction} — ${signal.ruleName}`,
          ),
        ].join('\n'),
  );

  sections.push(
    context.headlines.length === 0
      ? 'recent headlines: none'
      : [
          'recent headlines:',
          ...context.headlines.map(
            (entry) => `- ${entry.publishedAt.toISOString()} ${entry.headline}`,
          ),
        ].join('\n'),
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

function format(value: number | null): string {
  return value === null ? 'none yet' : value.toFixed(0);
}
