import { Inject, Injectable, Logger } from '@nestjs/common';
import type { SignalDirection } from '@artemis/shared';
import { AiConfigProvider } from '@/config/ai.config';
import { MarketStateService } from '@/state/market-state.service';
import { AiBudgetService } from './ai-budget.service';
import { estimateTokens } from './article-intel.filter';
import { judgeTicker, renderVerdictContext } from './chains/verdict.chain';
import { computeConviction, type ConvictionResult } from './conviction';
import { CorroborationService } from './corroboration.service';
import type { Corroboration } from './corroboration';
import { describePrice } from './event-text';
import { EventService } from './event.service';
import { ForecastService, type Calibration } from './forecast.service';
import { CHAT_MODEL_TOKEN, type ChatModel } from './llm.provider';
import { validateVerdict, type ValidatedVerdict } from './verdict.validator';

export interface VerdictRequest {
  symbol: string;
  name: string | null;
  sectorSlug: string | null;
  /** Why the call is being made, in words the model is shown. */
  reason: string;
  /** The hypothesis corroboration is measured against. */
  stance: SignalDirection;
  deterministicScore: number | null;
  previousAiScore: number | null;
  previousAiRating: string | null;
  source: 'admission' | 'rerate';
}

export interface VerdictOutcome {
  verdict: ValidatedVerdict;
  corroboration: Corroboration;
  conviction: ConvictionResult;
  calibration: Calibration;
  /** True when conviction cleared the configured threshold. */
  accepted: boolean;
  basePrice: number | null;
  tokens: number;
}

/** Bars read for the price description and the forecast's base price. */
const BAR_LOOKBACK = 240;

/** Instructions plus schema, in tokens. Reserved before the call. */
const PROMPT_OVERHEAD = 900;

/**
 * One place where the AI is allowed to make a call, and everything that has to
 * be true before it counts.
 *
 * Shared by admission and re-rating because the bar must be identical for
 * both: it would make no sense to demand three independent sources before
 * starting to track a symbol and then accept a single article when revising
 * that same symbol's rating.
 *
 * The order matters and is a cost decision as much as a correctness one.
 * Corroboration is SQL and free, so it runs first and can refuse before a
 * token is spent — a symbol with one story behind it never reaches the model
 * at all.
 */
@Injectable()
export class VerdictService {
  private readonly logger = new Logger(VerdictService.name);

  constructor(
    @Inject(CHAT_MODEL_TOKEN) private readonly model: ChatModel,
    private readonly corroboration: CorroborationService,
    private readonly events: EventService,
    private readonly forecasts: ForecastService,
    private readonly budget: AiBudgetService,
    private readonly state: MarketStateService,
    private readonly config: AiConfigProvider,
  ) {}

  /**
   * @returns null when the evidence was too thin to be worth a model call.
   * @throws AiBudgetExhaustedError, which callers treat as "stop this pass",
   * not as a failure of this symbol.
   */
  async judge(request: VerdictRequest): Promise<VerdictOutcome | null> {
    const now = Date.now();
    const evidence = await this.corroboration.forSymbol(
      request.symbol,
      request.stance,
      now,
    );

    // The free refusal. Everything below this line costs money, and no amount
    // of model confidence can rescue a case with one source behind it.
    if (evidence.independentSources < this.config.minIndependentSources) {
      this.logger.debug(
        `${request.symbol}: ${evidence.independentSources} independent source(s), need ${this.config.minIndependentSources} — not calling the model`,
      );
      return null;
    }

    const articles = evidence.articles.slice(0, this.config.verdictMaxArticles);
    const bars = await this.state.getBars(request.symbol, '1m', BAR_LOOKBACK);
    const basePrice = bars.at(-1)?.close ?? null;

    const [precedents, calibration] = await Promise.all([
      this.retrieve(request.symbol, articles),
      this.forecasts.calibration(),
    ]);

    const context = {
      symbol: request.symbol,
      name: request.name,
      sectorSlug: request.sectorSlug,
      reason: request.reason,
      deterministicScore: request.deterministicScore,
      previousAiScore: request.previousAiScore,
      previousAiRating: request.previousAiRating,
      price: describePrice(bars),
      articles,
      precedents,
    };

    const estimate =
      estimateTokens(renderVerdictContext(context)) + PROMPT_OVERHEAD;

    const judged = await this.budget.spend(
      `verdict ${request.symbol}`,
      estimate,
      async () => {
        const result = await judgeTicker(this.model, context);
        return { result, tokens: result.tokens };
      },
    );

    const validated = validateVerdict(judged.verdict, articles);
    if (validated.droppedCitations.length > 0) {
      this.logger.warn(
        `${request.symbol}: dropped ${validated.droppedCitations.length} citation(s) pointing outside the evidence block`,
      );
    }

    // Agreement was measured against the requested stance; if the model came
    // back the other way, that measurement no longer describes its case.
    const settled =
      validated.stance === request.stance
        ? evidence
        : await this.corroboration.forSymbol(
            request.symbol,
            validated.stance,
            now,
          );

    const conviction = computeConviction(
      {
        modelConfidence: validated.confidence,
        corroboration: settled,
        resolvedCitations: validated.supporting.length,
        calibrationFactor: calibration.factor,
      },
      {
        minimumIndependentSources: this.config.minIndependentSources,
        minimumCitations: this.config.minCitations,
        halfLifeHours: this.config.corroborationHalfLifeHours,
      },
    );

    const accepted = conviction.conviction >= this.config.convictionThreshold;
    if (!accepted) {
      this.logger.log(
        `${request.symbol}: refused at conviction ${conviction.conviction.toFixed(2)}` +
          (conviction.blockers.length > 0
            ? ` (${conviction.blockers.join(', ')})`
            : ''),
      );
    }

    return {
      verdict: validated,
      corroboration: settled,
      conviction,
      calibration,
      accepted,
      basePrice,
      tokens: judged.tokens,
    };
  }

  /**
   * Records an accepted verdict as a graded claim.
   *
   * @returns the forecast row id, or null when nothing was recorded — a
   * neutral stance has no direction to score, and a symbol with no price has
   * no denominator.
   */
  async recordForecast(
    request: VerdictRequest,
    outcome: VerdictOutcome,
    eventId: string | null,
  ): Promise<string | null> {
    if (outcome.verdict.stance === 'neutral') return null;
    if (outcome.basePrice === null || outcome.basePrice <= 0) {
      this.logger.debug(
        `${request.symbol}: no base price, forecast not recorded`,
      );
      return null;
    }

    return this.forecasts.record({
      symbol: request.symbol,
      source: request.source,
      eventId,
      stance: outcome.verdict.stance,
      aiScore: outcome.verdict.aiScore,
      conviction: outcome.conviction.conviction,
      factors: outcome.conviction.factors,
      expectedMovePercent: outcome.verdict.expectedMovePercent,
      horizonDays: outcome.verdict.horizonDays,
      basePrice: outcome.basePrice,
      citations: [
        ...outcome.verdict.supporting,
        ...outcome.verdict.contradicting,
      ].map((citation) => ({
        newsId: citation.newsId,
        stance: citation.stance,
        claim: citation.claim,
      })),
    });
  }

  /**
   * Past events resembling the current one.
   *
   * The query text is the freshest headlines rather than a synthetic sentence,
   * because those are what the stored digests were written about — matching
   * like against like is what keeps retrieval from returning the least
   * unrelated row in the table.
   */
  private async retrieve(
    symbol: string,
    articles: readonly { headline: string }[],
  ) {
    if (articles.length === 0) return [];

    try {
      const query = `${symbol}. ${articles
        .slice(0, 3)
        .map((article) => article.headline)
        .join(' ')}`;
      return await this.events.similar(symbol, await this.events.embed(query));
    } catch (error) {
      this.logger.warn(
        `Precedent retrieval failed for ${symbol}: ${(error as Error).message}`,
      );
      return [];
    }
  }
}
