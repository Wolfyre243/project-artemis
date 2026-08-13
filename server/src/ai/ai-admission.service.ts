import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  news as newsTable,
  recommendation as recommendationTable,
  sector as sectorTable,
  source as sourceTable,
  ticker as tickerTable,
} from '@/db/schema';
import { BackfillService } from '@/discovery/backfill.service';
import { formatAiAdmission } from '@/notifications/ai.formatter';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
} from '@/queue/queue.constants';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { toBuyRating } from '@/signals/scoring';
import { MarketStateService } from '@/state/market-state.service';
import { UniverseService } from '@/universe/universe.service';
import { EventService } from './event.service';
import {
  isAdmissible,
  type ValidatedIntel,
  type ValidatedSymbol,
} from './intel.validator';

/** The article that justified an admission, for the announcement. */
export interface AdmissionSource {
  newsId: string;
  headline: string;
  publisher: string;
}

/** Two days, matching the FMP budget key's reasoning about rollover. */
const DAILY_COUNTER_TTL_SECONDS = 2 * 24 * 60 * 60;

/**
 * How long a conviction stays visible to the `ai_conviction` rule.
 *
 * A day, so an opinion nobody has revisited stops firing rules rather than
 * firing them forever. The re-rate pass refreshes it whenever it still holds.
 */
const CONVICTION_TTL_SECONDS = 24 * 60 * 60;

/**
 * Turns a validated reading into a tracked ticker.
 *
 * This is the one place in Artemis where a model's judgement, rather than a
 * threshold over market data, causes a write. `docs/PLAN.md` §4.5 says
 * deterministic rules decide; that invariant is deliberately relaxed here at the
 * user's direction, and three things keep the relaxation bounded:
 *
 * 1. **The symbol is already proven to exist.** `validateIntel` dropped anything
 *    absent from the generated ticker universe before this service is reached, so
 *    no hallucinated ticker can arrive.
 * 2. **`ticker.score` is untouched.** The AI writes `ai_score` / `ai_rating`; the
 *    deterministic scorer keeps sole ownership of `score`, which is what the
 *    alert gate and the future decision engine read.
 * 3. **Volume is capped.** Per-pass and per-day ceilings mean a chatty news cycle
 *    cannot enrol a hundred symbols, in the same spirit as
 *    `MAX_ADMISSIONS_PER_SCAN` in the deterministic discovery funnel.
 *
 * Every admission is announced, because a system that starts tracking things on
 * its own must say so.
 */
@Injectable()
export class AiAdmissionService {
  private readonly logger = new Logger(AiAdmissionService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<AiMessageJob>,
    private readonly backfill: BackfillService,
    private readonly state: MarketStateService,
    private readonly universe: UniverseService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly events: EventService,
    private readonly config: AiConfigProvider,
  ) {}

  /** How many symbols this pass has already admitted. */
  private admittedThisPass = 0;

  /**
   * Considers each primary symbol in a reading.
   *
   * @returns the symbols admitted.
   */
  async review(
    intel: ValidatedIntel,
    source: AdmissionSource,
  ): Promise<string[]> {
    const admitted: string[] = [];

    for (const symbol of intel.symbols) {
      if (!isAdmissible(intel, symbol, this.config.admissionConfidence)) {
        continue;
      }

      try {
        if (await this.admit(intel, symbol, source)) {
          admitted.push(symbol.symbol);
        }
      } catch (error) {
        this.logger.warn(
          `AI admission failed for ${symbol.symbol}: ${(error as Error).message}`,
        );
      }
    }

    return admitted;
  }

  /** Resets the per-pass counter. Called once per intel job. */
  beginPass(): void {
    this.admittedThisPass = 0;
  }

  /** @returns true when the symbol was newly admitted. */
  private async admit(
    intel: ValidatedIntel,
    symbol: ValidatedSymbol,
    source: AdmissionSource,
  ): Promise<boolean> {
    if (this.admittedThisPass >= this.config.maxAdmissionsPerScan) {
      this.logger.debug(
        `Per-pass admission cap (${this.config.maxAdmissionsPerScan}) reached`,
      );
      return false;
    }

    if (await this.isTracked(symbol.symbol)) return false;
    if (!(await this.claimDailySlot())) return false;

    // The model's confidence is what it is confident about; the score is what
    // Artemis stores. Mapping one to the other here — rather than asking the
    // model for a 0-100 number it has no scale for — keeps `ai_score`
    // comparable with the deterministic `score` it sits beside.
    const aiScore = scoreFromConfidence(intel.confidence, intel.sentiment);
    const aiRating = toBuyRating(aiScore);
    const sectorId = intel.sector ? await this.sectorId(intel.sector) : null;

    await this.db
      .insert(tickerTable)
      .values({
        symbol: symbol.symbol,
        name: symbol.name,
        exchange: symbol.exchange,
        origin: 'discovered',
        // Polled, not streamed. A symbol admitted on a model's reading has
        // proven nothing about its own liquidity yet, and socket slots are
        // scarce; the hourly lifecycle promotes it if its score earns it.
        ingestTier: 'poll',
        sectorId,
        discoverySource: 'ai',
        discoveredAt: new Date(),
        aiScore,
        aiRating,
        aiConfidence: intel.confidence,
        aiRatedAt: new Date(),
        isActive: true,
      })
      .onConflictDoUpdate({
        target: tickerTable.symbol,
        set: { isActive: true, aiScore, aiRating, aiRatedAt: new Date() },
      });

    await this.db.insert(recommendationTable).values({
      symbol: symbol.symbol,
      kind: 'ai_news',
      // No mention history behind an AI admission: it is one article read
      // closely, not a symbol repeated across many. Nullable columns record
      // that as absent rather than as zero.
      mentionCount: null,
      windowMinutes: null,
      matchedKeywords: intel.themes.map((theme) => theme.label),
    });

    this.admittedThisPass += 1;

    // Published before the rule pass, so the `ai_conviction` rule can see it on
    // this very evaluation rather than waiting for the next one.
    await this.state.recordConviction(
      symbol.symbol,
      aiScore,
      CONVICTION_TTL_SECONDS,
    );

    // History before rules, exactly as the deterministic funnel does it: a fresh
    // symbol with no Redis window makes every price indicator blind, and
    // evaluating first would ask questions there is no data to answer.
    await this.backfill.backfill([symbol.symbol]);
    await this.universe.refresh();

    const triggered = await this.rules.evaluate(symbol.symbol, 'news');
    if (triggered.length > 0) {
      await this.signals.handleTriggers(symbol.symbol, 'news', triggered);
    }

    await this.events.record({
      kind: 'article_intel',
      symbol: symbol.symbol,
      summary: intel.rationale,
      model: this.config.chatModel,
    });

    await this.announce(intel, symbol, source, aiScore, aiRating);

    this.logger.log(
      `AI ADMITTED ${symbol.symbol} (${intel.catalyst}, confidence ${intel.confidence.toFixed(2)}, score ${aiScore.toFixed(0)})`,
    );
    return true;
  }

  private async announce(
    intel: ValidatedIntel,
    symbol: ValidatedSymbol,
    source: AdmissionSource,
    aiScore: number,
    aiRating: string,
  ): Promise<void> {
    const [article] = await this.db
      .select({ url: newsTable.url, publisher: sourceTable.name })
      .from(newsTable)
      .leftJoin(sourceTable, eq(newsTable.sourceId, sourceTable.id))
      .where(eq(newsTable.id, source.newsId))
      .limit(1);

    const text = formatAiAdmission({
      symbol: symbol.symbol,
      name: symbol.name,
      sectorSlug: intel.sector,
      catalyst: intel.catalyst,
      confidence: intel.confidence,
      aiScore,
      aiRating,
      rationale: intel.rationale,
      themes: intel.themes.map((theme) => theme.label),
      headline: source.headline,
      url: article?.url ?? null,
      publisher: article?.publisher ?? source.publisher,
    });

    // Through the alerts queue, so the single Telegram rate limiter in
    // `AlertProcessor` governs this message like every other one.
    await this.alerts.add(AI_MESSAGE_JOB, { text });
  }

  private async isTracked(symbol: string): Promise<boolean> {
    const [row] = await this.db
      .select({ symbol: tickerTable.symbol })
      .from(tickerTable)
      .where(eq(tickerTable.symbol, symbol))
      .limit(1);
    return row !== undefined;
  }

  /**
   * Claims one of today's admission slots.
   *
   * `INCR` is atomic, so two workers cannot both take the last slot. The
   * over-claim past the cap is not rolled back, for the same reason the token
   * budget does not roll back: refunding opens a window where the cap leaks.
   */
  private async claimDailySlot(): Promise<boolean> {
    const key = `budget:ai:admissions:${new Date().toISOString().slice(0, 10)}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, DAILY_COUNTER_TTL_SECONDS);

    if (used > this.config.maxAdmissionsPerDay) {
      this.logger.warn(
        `Daily AI admission cap reached (${this.config.maxAdmissionsPerDay})`,
      );
      return false;
    }
    return true;
  }

  private async sectorId(slug: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: sectorTable.id })
      .from(sectorTable)
      .where(eq(sectorTable.slug, slug))
      .limit(1);
    return row?.id ?? null;
  }
}

/**
 * Maps a reading onto the same 0-100 scale `ticker.score` uses.
 *
 * Confidence sets the magnitude and sentiment sets the direction, so a
 * confidently bad article scores low rather than high. 50 remains "no opinion",
 * matching `computeScore`, which means the two columns can be compared directly
 * — and that comparison is what triggers a re-rate.
 *
 * Exported for the spec: this is a judgement call, not a fitted parameter, and
 * it should be readable as one.
 */
export function scoreFromConfidence(
  confidence: number,
  sentiment: number,
): number {
  const magnitude = Math.min(1, Math.max(0, confidence));
  const direction = Math.min(1, Math.max(-1, sentiment));
  return 50 + 50 * magnitude * direction;
}
