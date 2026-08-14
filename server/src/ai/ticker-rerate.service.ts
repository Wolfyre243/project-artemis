import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Queue } from 'bullmq';
import { and, desc, eq, gte, inArray, isNotNull } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  articleIntel as articleIntelTable,
  articleIntelSymbol as articleIntelSymbolTable,
  sector as sectorTable,
  signal as signalTable,
  ticker as tickerTable,
} from '@/db/schema';
import { formatAiVerdict } from '@/notifications/ai.formatter';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
} from '@/queue/queue.constants';
import { MarketStateService } from '@/state/market-state.service';
import { EventService } from './event.service';
import {
  rerateTrigger,
  TRIGGER_LABEL,
  type RerateCandidate,
  type RerateTrigger,
} from './rerate.trigger';
import { VerdictService } from './verdict.service';

/** How far back catalysts are gathered when deciding whether to re-rate. */
const CONTEXT_WINDOW_MS = 24 * 60 * 60 * 1_000;
/** The window the direction-flip check reads. */
const FLIP_WINDOW_MS = 60 * 60 * 1_000;

/** Confidence a catalyst needs before it justifies a call. */
const MINIMUM_CATALYST_CONFIDENCE = 0.6;

/** Matches the admission path: a day, refreshed on every revision. */
const CONVICTION_TTL_SECONDS = 24 * 60 * 60;

/**
 * Keeps `ticker.ai_score` honest as evidence accumulates.
 *
 * The user's requirement was that the AI revise its rating "if a drastic change
 * occurs". Two halves make that affordable: `rerateTrigger` decides *whether*
 * anything drastic happened using only data already in Postgres, and only the
 * symbols that clear it cost a model call — capped per run.
 *
 * A revision writes `ai_score` / `ai_rating` and an `event` row. It never touches
 * `ticker.score`, which stays the deterministic scorer's alone.
 */
@Injectable()
export class TickerRerateService {
  private readonly logger = new Logger(TickerRerateService.name);
  private running = false;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<AiMessageJob>,
    private readonly events: EventService,
    private readonly state: MarketStateService,
    private readonly verdicts: VerdictService,
    private readonly config: AiConfigProvider,
  ) {}

  @Cron('0 */30 * * * *', { name: 'ai-ticker-rerate' })
  async run(): Promise<void> {
    if (!this.config.enabled || this.running) return;
    this.running = true;

    try {
      const triggered = await this.findTriggered();
      if (triggered.length === 0) return;

      this.logger.log(
        `Re-rating ${Math.min(triggered.length, this.config.maxReratesPerHour)} ` +
          `of ${triggered.length} triggered symbol(s)`,
      );

      for (const entry of triggered.slice(0, this.config.maxReratesPerHour)) {
        try {
          await this.rerate(entry.candidate, entry.trigger);
        } catch (error) {
          this.logger.warn(
            `Re-rate failed for ${entry.candidate.symbol}: ${(error as Error).message}`,
          );
          // A budget refusal means every later symbol would fail the same way.
          if ((error as Error).name === 'AiBudgetExhaustedError') break;
        }
      }
    } catch (error) {
      this.logger.error(`Re-rate pass failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Every AI-rated ticker whose evidence has moved, with the reason.
   *
   * Ordered by how far the two scores have diverged, so the per-run cap keeps
   * the most contradicted symbols rather than whichever sorted first.
   */
  private async findTriggered(): Promise<
    { candidate: RerateCandidate; trigger: RerateTrigger }[]
  > {
    const rows = await this.db
      .select({
        symbol: tickerTable.symbol,
        score: tickerTable.score,
        aiScore: tickerTable.aiScore,
        aiRating: tickerTable.aiRating,
        aiRatedAt: tickerTable.aiRatedAt,
      })
      .from(tickerTable)
      .where(
        and(eq(tickerTable.isActive, true), isNotNull(tickerTable.aiRatedAt)),
      );

    if (rows.length === 0) return [];

    const symbols = rows.map((row) => row.symbol);
    const [catalysts, directions] = await Promise.all([
      this.catalystsBySymbol(symbols),
      this.directionsBySymbol(symbols),
    ]);

    const triggered: { candidate: RerateCandidate; trigger: RerateTrigger }[] =
      [];

    for (const row of rows) {
      const candidate: RerateCandidate = {
        symbol: row.symbol,
        score: row.score,
        aiScore: row.aiScore,
        aiRating: row.aiRating,
        recentCatalysts: (catalysts.get(row.symbol) ?? []).filter(
          (entry) =>
            row.aiRatedAt === null || entry.readAt > row.aiRatedAt.getTime(),
        ),
        recentDirections: directions.get(row.symbol) ?? [],
      };

      const trigger = rerateTrigger(candidate, {
        scoreDelta: this.config.rerateScoreDelta,
        minimumCatalystConfidence: MINIMUM_CATALYST_CONFIDENCE,
      });
      if (trigger) triggered.push({ candidate, trigger });
    }

    return triggered.sort(
      (left, right) => divergence(right) - divergence(left),
    );
  }

  private async rerate(
    candidate: RerateCandidate,
    trigger: RerateTrigger,
  ): Promise<void> {
    const [row] = await this.db
      .select({
        name: tickerTable.name,
        sectorSlug: sectorTable.slug,
      })
      .from(tickerTable)
      .leftJoin(sectorTable, eq(tickerTable.sectorId, sectorTable.id))
      .where(eq(tickerTable.symbol, candidate.symbol))
      .limit(1);

    const request = {
      symbol: candidate.symbol,
      name: row?.name ?? null,
      sectorSlug: row?.sectorSlug ?? null,
      reason: TRIGGER_LABEL[trigger],
      // Measured against the rating being revised, so "the evidence has turned
      // against this" shows up as contradiction rather than as thin support.
      stance: stanceOf(candidate.aiRating),
      deterministicScore: candidate.score,
      previousAiScore: candidate.aiScore,
      previousAiRating: candidate.aiRating,
      source: 'rerate' as const,
    };

    // The same bar as admission. It would make no sense to demand several
    // independent sources before tracking a symbol and then revise its rating
    // on one article.
    const outcome = await this.verdicts.judge(request);
    if (!outcome) {
      this.logger.debug(
        `${candidate.symbol}: not enough corroboration to re-rate`,
      );
      return;
    }

    const verdict = outcome.verdict;

    await this.db
      .update(tickerTable)
      .set({
        aiScore: verdict.aiScore,
        aiRating: verdict.rating,
        aiConfidence: outcome.conviction.conviction,
        aiRatedAt: new Date(),
      })
      .where(eq(tickerTable.symbol, candidate.symbol));

    // Refreshes the number the `ai_conviction` rule thresholds, and its TTL —
    // a view that is still being maintained keeps firing, a stale one expires.
    await this.state.recordConviction(
      candidate.symbol,
      verdict.aiScore,
      CONVICTION_TTL_SECONDS,
    );

    const eventId = await this.events.record({
      kind: 'rerate',
      symbol: candidate.symbol,
      summary: verdict.thesis,
      model: this.config.chatModel,
    });

    if (outcome.accepted) {
      await this.verdicts.recordForecast(request, outcome, eventId);
    }

    // A revision from 62 to 64 is not news however well argued it is, and a
    // well-argued revision the evidence does not support is not news either.
    // Both bars, because they refuse different things.
    const delta =
      candidate.aiScore === null
        ? Infinity
        : Math.abs(verdict.aiScore - candidate.aiScore);

    if (outcome.accepted && delta >= this.config.rerateScoreDelta) {
      await this.alerts.add(AI_MESSAGE_JOB, {
        symbol: candidate.symbol,
        text: formatAiVerdict({
          kind: 'rerate',
          symbol: candidate.symbol,
          name: row?.name ?? null,
          sectorSlug: row?.sectorSlug ?? null,
          stance: verdict.stance,
          aiScore: verdict.aiScore,
          rating: verdict.rating,
          conviction: outcome.conviction.conviction,
          expectedMovePercent: verdict.expectedMovePercent,
          horizonDays: verdict.horizonDays,
          thesis: verdict.thesis,
          keyRisk: verdict.keyRisk,
          independentSources: outcome.corroboration.independentSources,
          publishers: outcome.corroboration.publishers,
          citations: verdict.supporting,
          calibration: outcome.calibration,
          minimumSamples: this.config.calibrationMinSamples,
          previousScore: candidate.aiScore,
        }),
      });
    }

    this.logger.log(
      `AI RE-RATED ${candidate.symbol}: ${candidate.aiScore?.toFixed(0) ?? 'n/a'} → ` +
        `${verdict.aiScore.toFixed(0)} (${trigger}, conviction ${outcome.conviction.conviction.toFixed(2)})`,
    );
  }

  /** Catalysts read from articles naming each symbol, with when they were read. */
  private async catalystsBySymbol(
    symbols: readonly string[],
  ): Promise<
    Map<string, { catalyst: string; confidence: number; readAt: number }[]>
  > {
    const since = new Date(Date.now() - CONTEXT_WINDOW_MS);

    const rows = await this.db
      .select({
        symbol: articleIntelSymbolTable.symbol,
        catalyst: articleIntelTable.catalyst,
        confidence: articleIntelTable.confidence,
        createdAt: articleIntelTable.createdAt,
      })
      .from(articleIntelSymbolTable)
      .innerJoin(
        articleIntelTable,
        eq(articleIntelSymbolTable.intelId, articleIntelTable.id),
      )
      .where(
        and(
          inArray(articleIntelSymbolTable.symbol, [...symbols]),
          eq(articleIntelSymbolTable.role, 'primary'),
          gte(articleIntelTable.createdAt, since.toISOString()),
        ),
      );

    const bySymbol = new Map<
      string,
      { catalyst: string; confidence: number; readAt: number }[]
    >();
    for (const row of rows) {
      const existing = bySymbol.get(row.symbol) ?? [];
      existing.push({
        catalyst: row.catalyst,
        confidence: row.confidence,
        readAt: new Date(row.createdAt).getTime(),
      });
      bySymbol.set(row.symbol, existing);
    }
    return bySymbol;
  }

  private async directionsBySymbol(
    symbols: readonly string[],
  ): Promise<Map<string, ('bullish' | 'bearish' | 'neutral')[]>> {
    const since = new Date(Date.now() - FLIP_WINDOW_MS);

    const rows = await this.db
      .select({
        symbol: signalTable.symbol,
        direction: signalTable.direction,
      })
      .from(signalTable)
      .where(
        and(
          inArray(signalTable.symbol, [...symbols]),
          gte(signalTable.triggeredAt, since),
        ),
      )
      .orderBy(desc(signalTable.triggeredAt));

    const bySymbol = new Map<string, ('bullish' | 'bearish' | 'neutral')[]>();
    for (const row of rows) {
      const existing = bySymbol.get(row.symbol) ?? [];
      existing.push(row.direction);
      bySymbol.set(row.symbol, existing);
    }
    return bySymbol;
  }
}

/** How far the two scores disagree; unrated symbols sort last. */
function divergence(entry: { candidate: RerateCandidate }): number {
  const { score, aiScore } = entry.candidate;
  if (score === null || aiScore === null) return 0;
  return Math.abs(score - aiScore);
}

/**
 * The direction a standing rating implies.
 *
 * Corroboration is measured against a claim, and the claim under review is the
 * rating being revised — so evidence that has turned is counted as
 * contradiction rather than being quietly re-read as support for the new view.
 */
function stanceOf(rating: string | null): 'bullish' | 'bearish' | 'neutral' {
  if (rating === 'buy' || rating === 'strong_buy') return 'bullish';
  if (rating === 'sell' || rating === 'strong_sell') return 'bearish';
  return 'neutral';
}
