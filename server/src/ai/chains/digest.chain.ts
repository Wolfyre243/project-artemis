import type { SimilarEvent } from '../event.service';
import type { ChatModel } from '../llm.provider';
import { tokensUsed } from './article-intel.chain';

export interface DigestResult {
  digest: string;
  tokens: number;
}

/**
 * Byte-stable instructions, so OpenAI's automatic prompt caching applies. The
 * event text and the retrieved precedents go in the user message.
 */
const SYSTEM_PROMPT = `You write one short paragraph explaining a trading signal to the person who owns the system that produced it.

You are given a factual description of the signal and, when they exist, summaries of similar past events for the same stock.

Write under 600 characters of plain prose. Say what happened, what the precedents suggest about what usually follows, and end with an explicit confidence percentage in the form "Confidence: NN%".

Rules:
- Explain and contextualise. Never instruct — no "buy", "sell", "consider a position".
- Use only the facts you were given. Do not add prices, dates, or events that are not there.
- When there are no precedents, say the situation has no recorded precedent and give a low confidence. Do not fill the gap with generic market commentary.
- No preamble, no headings, no bullet points. One paragraph.`;

/**
 * Turns an event description plus its retrieved precedents into digest prose.
 *
 * Structurally the same shape as the extraction chain — one call, usage
 * reported back — because the budget has to see every call the same way.
 */
export async function writeDigest(
  model: ChatModel,
  eventText: string,
  precedents: readonly SimilarEvent[],
): Promise<DigestResult> {
  const response = await model.invoke([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: renderDigestPrompt(eventText, precedents) },
  ]);

  return {
    digest: normalizeDigest(response.text),
    tokens: tokensUsed(response),
  };
}

/** Pure, so the prompt body is assertable without a model. */
export function renderDigestPrompt(
  eventText: string,
  precedents: readonly SimilarEvent[],
): string {
  const sections = [`current event:\n${eventText}`];

  sections.push(
    precedents.length === 0
      ? 'similar past events: none on record'
      : [
          'similar past events:',
          ...precedents.map(
            (event) =>
              `- ${event.occurredAt.toISOString()} (similarity ${event.similarity.toFixed(2)}) ${event.summary}`,
          ),
        ].join('\n'),
  );

  return sections.join('\n\n');
}

/** Collapses the paragraph, since Telegram renders the whitespace literally. */
export function normalizeDigest(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
