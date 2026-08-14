import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { and, desc, eq, gte, isNotNull, isNull, lte } from 'drizzle-orm';
import type { SignalDirection } from '@artemis/shared';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  forecast as forecastTable,
  forecastCitation as forecastCitationTable,
} from '@/db/schema';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { calibrationFactor } from './conviction';
import type { ConvictionFactors } from './conviction';
import { gradeForecast, hitRate, resolutionDue } from './forecast.grade';

/** A claim on its way into the record. */
export interface RecordableForecast {
  symbol: string;
  source: 'admission' | 'rerate' | 'digest';
  eventId?: string | null;
  stance: SignalDirection;
  aiScore: number;
  conviction: number;
  factors: ConvictionFactors;
  expectedMovePercent: number | null;
  horizonDays: number;
  basePrice: number;
  citations: readonly {
    newsId: string;
    stance: SignalDirection;
    claim: string;
  }[];
}

export interface Calibration {
  samples: number;
  /** Null when nothing has been graded yet. */
  directionalHitRate: number | null;
  /** What conviction should be multiplied by; exactly 1 below the sample floor. */
  factor: number;
}

/** Forecasts graded per run. A ceiling on quote calls, not on correctness. */
const MAX_RESOLUTIONS_PER_RUN = 25;

/** How long a calibration reading is reused. It moves on the scale of days. */
const CALIBRATION_CACHE_MS = 60 * 60 * 1_000;

/**
 * The record of what the AI said would happen, and what did.
 *
 * This is what separates a confidence number from a claim about accuracy.
 * Every verdict writes a row here; an hourly cron grades the ones whose
 * horizon has elapsed; the resulting hit rate is fed back into
 * `computeConviction` as a multiplier. Until there are enough graded rows the
 * multiplier is exactly 1, so the loop is inert rather than noisy at the start.
 *
 * Like `event`, this is AI output — the decision engine must never read it
 * (`docs/PLAN.md` §4.5).
 */
@Injectable()
export class ForecastService {
  private readonly logger = new Logger(ForecastService.name);

  private cached: { at: number; value: Calibration } | null = null;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly config: AiConfigProvider,
    private readonly registry: MarketDataRegistry,
  ) {}

  /**
   * @returns the forecast row id, or null when the write failed. Never throws:
   * losing the record must not lose the message that was already sent.
   */
  async record(input: RecordableForecast): Promise<string | null> {
    try {
      const [row] = await this.db
        .insert(forecastTable)
        .values({
          symbol: input.symbol,
          source: input.source,
          eventId: input.eventId ?? null,
          stance: input.stance,
          aiScore: input.aiScore,
          conviction: input.conviction,
          factors: { ...input.factors },
          expectedMovePercent: input.expectedMovePercent,
          horizonDays: input.horizonDays,
          basePrice: input.basePrice,
        })
        .returning({ id: forecastTable.id });

      if (!row) return null;

      if (input.citations.length > 0) {
        await this.db
          .insert(forecastCitationTable)
          .values(
            input.citations.map((citation) => ({
              forecastId: row.id,
              newsId: citation.newsId,
              stance: citation.stance,
              claim: citation.claim,
            })),
          )
          .onConflictDoNothing();
      }

      return row.id;
    } catch (error) {
      this.logger.warn(
        `Could not record forecast for ${input.symbol}: ${(error as Error).message}`,
      );
      return null;
    }
  }

  /**
   * Grades forecasts whose horizon has elapsed.
   *
   * Hourly rather than at the exact horizon: a forecast graded ninety minutes
   * late is graded against a price ninety minutes later, which for a 1-day
   * horizon is noise and for a 20-day one is nothing at all.
   */
  @Cron('0 5 * * * *', { name: 'ai-forecast-grade' })
  async grade(): Promise<void> {
    if (!this.config.enabled) return;

    const adapter = this.registry.primaryFor('quote');
    if (!adapter) return;

    const now = new Date();

    try {
      // Filtering by `made_at` alone would return rows whose horizon has not
      // elapsed, so the due check is done per row against the trading-day
      // calendar. The bound here only keeps the scan from reading everything.
      const candidates = await this.db
        .select({
          id: forecastTable.id,
          symbol: forecastTable.symbol,
          stance: forecastTable.stance,
          basePrice: forecastTable.basePrice,
          horizonDays: forecastTable.horizonDays,
          madeAt: forecastTable.madeAt,
        })
        .from(forecastTable)
        .where(
          and(isNull(forecastTable.resolvedAt), lte(forecastTable.madeAt, now)),
        )
        .orderBy(forecastTable.madeAt)
        .limit(MAX_RESOLUTIONS_PER_RUN * 4);

      const due = candidates
        .filter((row) => resolutionDue(row.madeAt, row.horizonDays) <= now)
        .slice(0, MAX_RESOLUTIONS_PER_RUN);

      if (due.length === 0) return;

      // One quote per distinct symbol, not per forecast: several forecasts on
      // one symbol resolving in the same hour is common after a busy day.
      const prices = new Map<string, number>();
      for (const symbol of new Set(due.map((row) => row.symbol))) {
        try {
          const quote = await adapter.getQuote(symbol);
          prices.set(symbol, quote.price);
        } catch (error) {
          this.logger.warn(
            `No quote for ${symbol}, leaving its forecasts open: ${(error as Error).message}`,
          );
        }
      }

      let graded = 0;
      for (const row of due) {
        const price = prices.get(row.symbol);
        if (price === undefined) continue;

        const result = gradeForecast(row.basePrice, price, row.stance);
        if (!result) {
          this.logger.warn(
            `Forecast ${row.id} has an ungradeable base price; closing it unscored`,
          );
        }

        await this.db
          .update(forecastTable)
          .set({
            resolvedAt: now,
            realizedPercent: result?.realizedPercent ?? null,
            directionalHit: result?.directionalHit ?? null,
          })
          .where(eq(forecastTable.id, row.id));
        graded += 1;
      }

      if (graded > 0) {
        this.cached = null;
        this.logger.log(`Graded ${graded} forecast(s)`);
      }
    } catch (error) {
      this.logger.warn(`Forecast grading failed: ${(error as Error).message}`);
    }
  }

  /**
   * The track record, cached for an hour.
   *
   * Below `AI_CALIBRATION_MIN_SAMPLES` the factor is exactly 1 — a hit rate
   * over a handful of forecasts is noise, and scaling anything by it would be
   * presenting noise as calibration.
   */
  async calibration(): Promise<Calibration> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < CALIBRATION_CACHE_MS) {
      return this.cached.value;
    }

    const value = await this.loadCalibration();
    this.cached = { at: now, value };
    return value;
  }

  private async loadCalibration(): Promise<Calibration> {
    const empty: Calibration = {
      samples: 0,
      directionalHitRate: null,
      factor: 1,
    };

    try {
      const since = new Date(
        Date.now() - this.config.calibrationLookbackDays * 24 * 60 * 60 * 1_000,
      );

      const rows = await this.db
        .select({ directionalHit: forecastTable.directionalHit })
        .from(forecastTable)
        .where(
          and(
            gte(forecastTable.madeAt, since),
            isNotNull(forecastTable.resolvedAt),
          ),
        )
        .orderBy(desc(forecastTable.madeAt));

      const rate = hitRate(rows);
      if (rate === null) return empty;

      const samples = rows.filter((row) => row.directionalHit !== null).length;

      return {
        samples,
        directionalHitRate: rate,
        factor: calibrationFactor(
          samples,
          rate,
          this.config.calibrationMinSamples,
        ),
      };
    } catch (error) {
      this.logger.warn(
        `Calibration lookup failed: ${(error as Error).message}`,
      );
      return empty;
    }
  }
}
