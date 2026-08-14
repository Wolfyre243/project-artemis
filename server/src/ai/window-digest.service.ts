import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { AiConfigProvider } from '@/config/ai.config';
import { NotificationConfigProvider } from '@/config/notification.config';
import {
  formatWindowDigest,
  type DigestPredictionView,
} from '@/notifications/ai.formatter';
import { DigestRepository } from '@/notifications/digest.repository';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
  type WindowDigestJob,
} from '@/queue/queue.constants';
import { TickerUniverseService } from '@/news/ticker-universe.service';
import { MarketStateService } from '@/state/market-state.service';
import { AiBudgetService } from './ai-budget.service';
import { estimateTokens } from './article-intel.filter';
import {
  renderWindowContext,
  writeWindowDigest,
  type WindowDigestContext,
} from './chains/window-digest.chain';
import { computeConviction } from './conviction';
import { CorroborationService } from './corroboration.service';
import { dedupeByFingerprint } from './corroboration';
import { EventService } from './event.service';
import { ForecastService, type RecordableForecast } from './forecast.service';
import { DIGEST_MODEL_TOKEN, type ChatModel } from './llm.provider';
import { validateWindowDigest } from './verdict.validator';
import type { EvidenceArticle } from './verdict.validator';

/** Roughly the fixed instructions plus the structured-output schema. */
const PROMPT_OVERHEAD = 700;

/**
 * The AI-written periodic digest.
 *
 * The template digest listed everything in the window and left the reader to
 * work out which parts mattered. This states what happened, names the handful
 * of articles that mattered and why, and — hourly — says where it thinks the
 * top names are headed.
 *
 * Three containments, all reused rather than reinvented:
 *
 * 1. **Ranking is checked.** `validateWindowDigest` drops any article index
 *    outside the block the model was shown, and every headline, publisher and
 *    link printed is read from our own `news` rows by index.
 * 2. **Predictions clear the same bar as any other call.** Each runs through
 *    corroboration and `computeConviction`; below the threshold it is dropped,
 *    not softened into a hedge.
 * 3. **Predictions are recorded.** Every printed call becomes a `forecast` row
 *    graded by the same cron as admissions, so the hourly digest's track record
 *    is measurable rather than asserted.
 */
@Injectable()
export class WindowDigestService {
  private readonly logger = new Logger(WindowDigestService.name);

  constructor(
    @Inject(DIGEST_MODEL_TOKEN) private readonly model: ChatModel,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<AiMessageJob>,
    private readonly repository: DigestRepository,
    private readonly corroboration: CorroborationService,
    private readonly forecasts: ForecastService,
    private readonly events: EventService,
    private readonly budget: AiBudgetService,
    private readonly state: MarketStateService,
    private readonly universe: TickerUniverseService,
    private readonly config: AiConfigProvider,
    private readonly notifications: NotificationConfigProvider,
  ) {}

  /** @throws on any failure, so the caller can fall back to the template. */
  async send(job: WindowDigestJob): Promise<void> {
    const since = new Date(job.since);
    const until = new Date(job.until);
    const hourly = job.kind === 'hourly';

    const [rawArticles, moves, signals, recommendations, articleCount] =
      await Promise.all([
        this.repository.windowArticles(
          since,
          this.config.digestMaxArticles * 3,
          until,
        ),
        this.repository.priceMoves(since),
        this.repository.recentSignals(since),
        this.repository.recentRecommendations(since),
        this.repository.countArticles(since),
      ]);

    // Syndicated copies collapse before the model sees them, for the same
    // reason they do in a verdict: eight wires on one story is one story, and
    // showing it eight times would have it dominate the ranking by repetition.
    const articles = dedupeByFingerprint(rawArticles).slice(
      0,
      this.config.digestMaxArticles,
    );

    if (articles.length === 0 && moves.length === 0 && signals.length === 0) {
      this.logger.debug('Nothing happened this window, no digest');
      return;
    }

    const context: WindowDigestContext = {
      kind: job.kind,
      since,
      until,
      moves: moves.slice(0, this.notifications.digestMaxMoves).map((move) => ({
        symbol: move.symbol,
        open: move.open,
        close: move.close,
        percentChange: move.percentChange ?? 0,
        volume: move.volume,
      })),
      articles: articles.map((article) => ({
        headline: article.headline,
        summary: article.summary,
        publisher: article.publisher,
        publishedAt: article.publishedAt,
      })),
      signals,
      recommendations,
      articleCount,
    };

    const estimate =
      estimateTokens(renderWindowContext(context)) + PROMPT_OVERHEAD;

    const written = await this.budget.spend(
      `window-digest ${job.kind}`,
      estimate,
      async () => {
        const result = await writeWindowDigest(this.model, context);
        return { result, tokens: result.tokens };
      },
    );

    const evidence: EvidenceArticle[] = articles.map((article) => ({
      newsId: article.newsId,
      headline: article.headline,
      publisher: article.publisher,
      url: article.url,
    }));

    const validated = validateWindowDigest(
      written.digest,
      evidence,
      this.universe.current,
      {
        maxRanked: this.config.digestMaxRanked,
        withPredictions: hourly && this.config.digestPredictions,
      },
    );

    if (validated.droppedCitations.length > 0) {
      this.logger.warn(
        `Digest cited ${validated.droppedCitations.length} article(s) outside the block; dropped`,
      );
    }
    if (validated.droppedSymbols.length > 0) {
      this.logger.warn(
        `Digest predicted unknown symbol(s): ${validated.droppedSymbols.join(', ')}`,
      );
    }

    const predictions = await this.gatePredictions(validated.predictions);

    const eventId = await this.events.record({
      kind: 'window_digest',
      symbol: null,
      summary: validated.summary,
      model: this.config.digestModel,
      occurredAt: until,
    });

    for (const entry of predictions) {
      if (entry.forecast) {
        await this.forecasts.record({ ...entry.forecast, eventId });
      }
    }

    await this.alerts.add(AI_MESSAGE_JOB, {
      // No symbol: a digest is about the window, not about any one ticker, and
      // keying it to a symbol's notify cooldown would suppress the whole
      // digest because one alert about that symbol went out earlier.
      text: formatWindowDigest({
        kind: job.kind,
        since,
        until,
        summary: validated.summary,
        ranked: validated.ranked.map((article) => ({
          headline: article.headline,
          publisher: article.publisher,
          url: article.url,
          why: article.why,
          symbols: article.symbols,
        })),
        predictions: predictions.map((entry) => entry.view),
        signalCount: signals.length,
        articleCount,
        recommendationCount: recommendations.length,
      }),
    });

    this.logger.log(
      `AI ${job.kind} digest sent: ${validated.ranked.length} ranked, ${predictions.length} prediction(s)`,
    );
  }

  /**
   * Applies the conviction bar to each prediction.
   *
   * Corroboration is one query per prediction and there are at most three, so
   * the whole gate costs less than the digest call that produced them.
   */
  private async gatePredictions(
    predictions: ReturnType<typeof validateWindowDigest>['predictions'],
  ): Promise<GatedPrediction[]> {
    const accepted: GatedPrediction[] = [];

    const calibration = await this.forecasts.calibration();

    for (const prediction of predictions) {
      const evidence = await this.corroboration.forSymbol(
        prediction.symbol,
        prediction.stance,
      );

      const conviction = computeConviction(
        {
          modelConfidence: prediction.confidence,
          corroboration: evidence,
          resolvedCitations: prediction.articles.length,
          calibrationFactor: calibration.factor,
        },
        {
          minimumIndependentSources: this.config.minIndependentSources,
          minimumCitations: this.config.minCitations,
          halfLifeHours: this.config.corroborationHalfLifeHours,
        },
      );

      if (conviction.conviction < this.config.convictionThreshold) {
        this.logger.debug(
          `Digest prediction for ${prediction.symbol} refused at ${conviction.conviction.toFixed(2)}`,
        );
        continue;
      }

      const bars = await this.state.getBars(prediction.symbol, '1m', 1);
      const basePrice = bars.at(-1)?.close ?? null;

      accepted.push({
        view: {
          symbol: prediction.symbol,
          stance: prediction.stance,
          expectedMovePercent: prediction.expectedMovePercent,
          horizonDays: prediction.horizonDays,
          conviction: conviction.conviction,
          reasoning: prediction.reasoning,
        },
        // A prediction on a symbol Artemis holds no price for is still worth
        // printing; it just cannot be graded, and an ungradeable forecast row
        // would quietly dilute the hit rate it is supposed to measure.
        forecast:
          basePrice === null ||
          basePrice <= 0 ||
          prediction.stance === 'neutral'
            ? null
            : {
                symbol: prediction.symbol,
                source: 'digest',
                stance: prediction.stance,
                // A digest prediction carries no 0-100 rating of its own; the
                // stance on the same scale keeps it comparable with
                // `ticker.ai_score`.
                aiScore: prediction.stance === 'bullish' ? 75 : 25,
                conviction: conviction.conviction,
                factors: conviction.factors,
                expectedMovePercent: prediction.expectedMovePercent,
                horizonDays: prediction.horizonDays,
                basePrice,
                citations: prediction.articles.map((article) => ({
                  newsId: article.newsId,
                  stance: prediction.stance,
                  claim: prediction.reasoning,
                })),
              },
      });
    }

    return accepted;
  }
}

interface GatedPrediction {
  view: DigestPredictionView;
  /** Null when the call cannot be graded, and so is not recorded. */
  forecast: RecordableForecast | null;
}
