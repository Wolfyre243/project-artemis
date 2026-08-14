import { isMajorListing } from '@/news/ticker-universe';
import type { SymbolLookup } from './intel.validator';
import type {
  DigestPrediction,
  RankedArticle,
  Verdict,
  VerdictCitation,
  WindowDigest,
} from './schemas/verdict.schema';

/** A citation that has been matched back to a real article in the block. */
export interface ResolvedCitation extends VerdictCitation {
  newsId: string;
  headline: string;
  publisher: string | null;
  url: string | null;
}

export interface ValidatedVerdict {
  stance: Verdict['stance'];
  aiScore: number;
  rating: Verdict['rating'];
  confidence: number;
  expectedMovePercent: number | null;
  horizonDays: Verdict['horizonDays'];
  supporting: ResolvedCitation[];
  contradicting: ResolvedCitation[];
  keyRisk: string;
  thesis: string;
  /** Indices the model cited that were not in the block, kept for logging. */
  droppedCitations: number[];
}

/** The minimum an evidence-block entry must carry to be citable. */
export interface EvidenceArticle {
  newsId: string;
  headline: string;
  publisher: string | null;
  url: string | null;
}

/**
 * Reduces a verdict to the part that can be checked.
 *
 * `intel.validator.ts` stops a hallucinated *ticker* from reaching the
 * universe. This is the same containment applied to a hallucinated *source*: a
 * model that cites article 9 when it was shown six loses that citation, and
 * because the surviving count is what feeds the citation factor and the
 * `too_few_citations` blocker, inventing evidence makes a verdict weaker rather
 * than stronger. The numbers the model reports about its own citations are
 * never read; only the resolved ones are counted.
 *
 * Nothing here throws. A verdict whose every citation was dropped is still
 * returned, so the caller can log precisely what happened before refusing it.
 */
export function validateVerdict(
  verdict: Verdict,
  evidence: readonly EvidenceArticle[],
): ValidatedVerdict {
  const dropped: number[] = [];

  const resolve = (
    citations: readonly VerdictCitation[],
  ): ResolvedCitation[] => {
    const seen = new Set<string>();
    const out: ResolvedCitation[] = [];

    for (const citation of citations) {
      const article = evidence[citation.articleIndex];
      if (!article) {
        dropped.push(citation.articleIndex);
        continue;
      }
      // One vote per article: citing the same story twice is one piece of
      // evidence, exactly as syndicated copies of it are.
      if (seen.has(article.newsId)) continue;
      seen.add(article.newsId);

      out.push({
        ...citation,
        claim: citation.claim.trim(),
        newsId: article.newsId,
        headline: article.headline,
        publisher: article.publisher,
        url: article.url,
      });
    }

    return out;
  };

  const stance = verdict.stance;

  return {
    stance,
    aiScore: clamp(verdict.aiScore, 0, 100),
    rating: verdict.rating,
    confidence: clamp(verdict.confidence, 0, 1),
    // "Neutral, and it will move 4%" is not a coherent claim, and it would be
    // ungradeable — a directional hit needs a direction.
    expectedMovePercent:
      stance === 'neutral' || verdict.expectedMovePercent === null
        ? null
        : clamp(verdict.expectedMovePercent, -100, 100),
    horizonDays: verdict.horizonDays,
    supporting: resolve(verdict.supporting),
    contradicting: resolve(verdict.contradicting),
    keyRisk: verdict.keyRisk.trim(),
    thesis: verdict.thesis.trim(),
    droppedCitations: [...new Set(dropped)],
  };
}

export interface ValidatedRankedArticle extends RankedArticle {
  newsId: string;
  headline: string;
  publisher: string | null;
  url: string | null;
}

export interface ValidatedPrediction extends DigestPrediction {
  /** Citations resolved to real articles; may be shorter than the model's list. */
  articles: EvidenceArticle[];
}

export interface ValidatedWindowDigest {
  summary: string;
  ranked: ValidatedRankedArticle[];
  predictions: ValidatedPrediction[];
  droppedCitations: number[];
  droppedSymbols: string[];
}

/**
 * The same containments, applied to a digest.
 *
 * Ranking is the part worth checking here. The model decides which of the
 * window's articles mattered, but the headline, publisher and link that reach
 * Telegram are read from our own rows by index — so a confidently ranked
 * article that does not exist simply disappears rather than being rendered as
 * a plausible-looking citation with an invented link.
 *
 * @param withPredictions false for the interval digest, which is not asked for
 *   predictions and must not print any if the model volunteers them.
 */
export function validateWindowDigest(
  digest: WindowDigest,
  evidence: readonly EvidenceArticle[],
  lookup: SymbolLookup,
  options: { maxRanked: number; withPredictions: boolean },
): ValidatedWindowDigest {
  const droppedCitations: number[] = [];
  const droppedSymbols: string[] = [];

  const byIndex = new Map<number, ValidatedRankedArticle>();
  for (const entry of digest.ranked) {
    const article = evidence[entry.articleIndex];
    if (!article) {
      droppedCitations.push(entry.articleIndex);
      continue;
    }

    const importance = clamp(entry.importance, 0, 1);
    const existing = byIndex.get(entry.articleIndex);
    if (existing && existing.importance >= importance) continue;

    byIndex.set(entry.articleIndex, {
      ...entry,
      importance,
      why: entry.why.trim(),
      newsId: article.newsId,
      headline: article.headline,
      publisher: article.publisher,
      url: article.url,
    });
  }

  const ranked = [...byIndex.values()]
    .sort((a, b) => b.importance - a.importance)
    .slice(0, Math.max(0, options.maxRanked));

  const predictions: ValidatedPrediction[] = [];
  if (options.withPredictions) {
    for (const prediction of digest.predictions) {
      const symbol = prediction.symbol.trim().toUpperCase();
      const entry = lookup.get(symbol);
      if (!entry || !isMajorListing(entry)) {
        droppedSymbols.push(symbol);
        continue;
      }

      const articles: EvidenceArticle[] = [];
      const seen = new Set<string>();
      for (const index of prediction.articleIndexes) {
        const article = evidence[index];
        if (!article) {
          droppedCitations.push(index);
          continue;
        }
        if (seen.has(article.newsId)) continue;
        seen.add(article.newsId);
        articles.push(article);
      }

      predictions.push({
        ...prediction,
        symbol,
        confidence: clamp(prediction.confidence, 0, 1),
        expectedMovePercent:
          prediction.stance === 'neutral' ||
          prediction.expectedMovePercent === null
            ? null
            : clamp(prediction.expectedMovePercent, -100, 100),
        reasoning: prediction.reasoning.trim(),
        articles,
      });
    }
  }

  return {
    summary: digest.summary.trim(),
    ranked,
    predictions,
    droppedCitations: [...new Set(droppedCitations)],
    droppedSymbols: [...new Set(droppedSymbols)],
  };
}

function clamp(value: number, low: number, high: number): number {
  if (!Number.isFinite(value)) return low;
  return Math.min(high, Math.max(low, value));
}
