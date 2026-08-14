import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { eq } from 'drizzle-orm';
import { AiConfigProvider } from '@/config/ai.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  recommendation as recommendationTable,
  sector as sectorTable,
  ticker as tickerTable,
} from '@/db/schema';
import { BackfillService } from '@/discovery/backfill.service';
import { formatAiVerdict } from '@/notifications/ai.formatter';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
} from '@/queue/queue.constants';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { MarketStateService } from '@/state/market-state.service';
import { UniverseService } from '@/universe/universe.service';
import { EventService } from './event.service';
import {
  isAdmissible,
  type ValidatedIntel,
  type ValidatedSymbol,
} from './intel.validator';
import { VerdictService, type VerdictOutcome } from './verdict.service';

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
 * user's direction, and four things keep the relaxation bounded:
 *
 * 1. **The symbol is already proven to exist.** `validateIntel` dropped anything
 *    absent from the generated ticker universe before this service is reached, so
 *    no hallucinated ticker can arrive.
 * 2. **One article is never enough.** A reading only makes a symbol a
 *    *candidate*. Admission requires a corroborated verdict — several
 *    independent stories, citations checked against the articles the model was
 *    actually shown, and a composite conviction over the threshold. See
 *    `VerdictService`.
 * 3. **`ticker.score` is untouched.** The AI writes `ai_score` / `ai_rating`; the
 *    deterministic scorer keeps sole ownership of `score`, which is what the
 *    alert gate and the future decision engine read.
 * 4. **Volume is capped.** Per-pass and per-day ceilings mean a chatty news cycle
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
    private readonly verdicts: VerdictService,
    private readonly config: AiConfigProvider,
  ) {}

  /** How many symbols this pass has already admitted. */
  private admittedThisPass = 0;

  /**
   * Considers each primary symbol in a reading.
   *
   * `isAdmissible` is now a pre-filter rather than the decision: it answers
   * "is this worth a corroboration query and one model call", which is a much
   * cheaper question than "should Artemis track this".
   *
   * @returns the symbols admitted.
   * @throws AiBudgetExhaustedError, so the caller can stop the whole pass
   * rather than burning the remainder of the budget one symbol at a time.
   */
  async review(intel: ValidatedIntel): Promise<string[]> {
    const admitted: string[] = [];

    for (const symbol of intel.symbols) {
      if (!isAdmissible(intel, symbol, this.config.admissionConfidence)) {
        continue;
      }

      // The cheap checks that do not need a verdict run first, so a symbol
      // that could not be admitted anyway never costs a model call.
      if (this.admittedThisPass >= this.config.maxAdmissionsPerScan) {
        this.logger.debug(
          `Per-pass admission cap (${this.config.maxAdmissionsPerScan}) reached`,
        );
        break;
      }
      if (await this.isTracked(symbol.symbol)) continue;

      try {
        if (await this.admit(intel, symbol)) {
          admitted.push(symbol.symbol);
        }
      } catch (error) {
        if ((error as Error).name === 'AiBudgetExhaustedError') throw error;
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
  ): Promise<boolean> {
    const request = {
      symbol: symbol.symbol,
      name: symbol.name,
      sectorSlug: intel.sector,
      reason: `a ${intel.catalyst} article suggests this is worth tracking; decide whether Artemis should start following it`,
      stance: symbol.direction,
      deterministicScore: null,
      previousAiScore: null,
      previousAiRating: null,
      source: 'admission' as const,
    };

    // The verdict, not the reading, is what admits. A single article makes a
    // candidate; several independent ones that agree make a decision.
    const outcome = await this.verdicts.judge(request);
    if (!outcome) return false;
    if (!outcome.accepted) return false;
    if (outcome.verdict.stance !== 'bullish') {
      this.logger.log(
        `${symbol.symbol}: verdict came back ${outcome.verdict.stance}, not admitting`,
      );
      return false;
    }

    // Claimed last, after everything that could refuse: a slot spent on a
    // symbol that was never admitted is a slot the next candidate cannot use.
    if (!(await this.claimDailySlot())) return false;

    const aiScore = outcome.verdict.aiScore;
    const aiRating = outcome.verdict.rating;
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
        // The composite, not the model's self-report. What is stored should be
        // the number the gate actually used.
        aiConfidence: outcome.conviction.conviction,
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

    const eventId = await this.events.record({
      kind: 'article_intel',
      symbol: symbol.symbol,
      summary: outcome.verdict.thesis,
      model: this.config.chatModel,
    });

    await this.verdicts.recordForecast(request, outcome, eventId);
    await this.announce(intel, symbol, outcome);

    this.logger.log(
      `AI ADMITTED ${symbol.symbol} (${intel.catalyst}, conviction ${outcome.conviction.conviction.toFixed(2)}, score ${aiScore.toFixed(0)}, ${outcome.corroboration.independentSources} sources)`,
    );
    return true;
  }

  /**
   * The article that started this is deliberately not looked up here any more.
   * The verdict's own citations are the provenance now, and they are checked
   * against the evidence block — the triggering article is either among them
   * or was not load-bearing.
   */
  private async announce(
    intel: ValidatedIntel,
    symbol: ValidatedSymbol,
    outcome: VerdictOutcome,
  ): Promise<void> {
    const text = formatAiVerdict({
      kind: 'admission',
      symbol: symbol.symbol,
      name: symbol.name,
      sectorSlug: intel.sector,
      stance: outcome.verdict.stance,
      aiScore: outcome.verdict.aiScore,
      rating: outcome.verdict.rating,
      conviction: outcome.conviction.conviction,
      expectedMovePercent: outcome.verdict.expectedMovePercent,
      horizonDays: outcome.verdict.horizonDays,
      thesis: outcome.verdict.thesis,
      keyRisk: outcome.verdict.keyRisk,
      independentSources: outcome.corroboration.independentSources,
      publishers: outcome.corroboration.publishers,
      citations: outcome.verdict.supporting,
      calibration: outcome.calibration,
      minimumSamples: this.config.calibrationMinSamples,
    });

    // Through the alerts queue, so the single Telegram rate limiter in
    // `AlertProcessor` governs this message like every other one, and the
    // symbol lets the global notify cooldown key on it.
    await this.alerts.add(AI_MESSAGE_JOB, { text, symbol: symbol.symbol });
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
