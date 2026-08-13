import type { ChatModel } from '../llm.provider';
import { tokensUsed } from './article-intel.chain';

/** A theme the deterministic pass has already flagged as emerging. */
export interface ThemeSummaryContext {
  label: string;
  sectorSlug: string | null;
  articleCount: number;
  momentumZScore: number | null;
  meanSentiment: number | null;
  symbols: readonly string[];
  /** Headlines carrying the theme, newest first. */
  headlines: readonly string[];
}

export interface ThemeSummaryResult {
  summary: string;
  tokens: number;
}

/** Byte-stable, so the prompt prefix caches. */
const SYSTEM_PROMPT = `You explain an emerging market narrative to the owner of a systematic trading assistant.

You are told a theme whose news coverage rate has broken out, the stocks mentioned alongside it, and the headlines behind it. The breakout was detected statistically before you were asked — your job is to say what it is, not whether it is real.

Write under 500 characters of plain prose: what the theme is, what appears to be driving the pickup in coverage, and which of the named stocks is most directly exposed.

Rules:
- Explain and contextualise. Never instruct — no "buy", "sell", "consider".
- Use only the headlines and symbols you were given. Do not add companies, numbers, or events that are not there.
- If the headlines do not actually cohere into one story, say so plainly. A rise in coverage rate can be a coincidence of wording, and saying that is more useful than inventing a narrative to fit it.
- No headings, no bullet points. One paragraph.`;

export async function summarizeTheme(
  model: ChatModel,
  context: ThemeSummaryContext,
): Promise<ThemeSummaryResult> {
  const response = await model.invoke([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: renderThemeContext(context) },
  ]);

  return {
    summary: response.text.replace(/\s+/g, ' ').trim(),
    tokens: tokensUsed(response),
  };
}

/** Pure, so the prompt body is assertable without a model. */
export function renderThemeContext(context: ThemeSummaryContext): string {
  const lines = [
    `theme: ${context.label}`,
    context.sectorSlug ? `sector: ${context.sectorSlug}` : null,
    `articles in the last 24h: ${context.articleCount}`,
    context.momentumZScore === null
      ? null
      : `coverage rate: ${context.momentumZScore.toFixed(1)} standard deviations above its own baseline`,
    context.meanSentiment === null
      ? null
      : `mean sentiment across those articles: ${context.meanSentiment.toFixed(2)}`,
    `symbols mentioned: ${context.symbols.join(', ') || 'none'}`,
  ].filter((line): line is string => line !== null);

  if (context.headlines.length > 0) {
    lines.push('headlines:');
    for (const headline of context.headlines) lines.push(`- ${headline}`);
  }

  return lines.join('\n');
}
