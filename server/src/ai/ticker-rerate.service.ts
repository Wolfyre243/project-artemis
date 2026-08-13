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
  news as newsTable,
  rule as ruleTable,
  sector as sectorTable,
  signal as signalTable,
  ticker as tickerTable,
  tickerNews as tickerNewsTable,
} from '@/db/schema';
import { formatAiRerate } from '@/notifications/ai.formatter';
import {
  AI_MESSAGE_JOB,
  ALERTS_QUEUE,
  type AiMessageJob,
} from '@/queue/queue.constants';
import { MarketStateService } from '@/state/market-state.service';
import { AiBudgetService } from './ai-budget.service';
import { rerateTicker, renderRerateContext } from './chains/rerate.chain';
import { EventService } from './event.service';
import { estimateTokens } from './article-intel.filter';
import { CHAT_MODEL_TOKEN, type ChatModel } from './llm.provider';
import {
  rerateTrigger,
  TRIGGER_LABEL,
  type RerateCandidate,
  type RerateTrigger,
} from './rerate.trigger';

/** How far back signals and headlines are gathered as context. */
const CONTEXT_WINDOW_MS = 24 * 60 * 60 * 1_000;
/** The window the direction-flip check reads. */
const FLIP_WINDOW_MS = 60 * 60 * 1_000;
const MAX_CONTEXT_SIGNALS = 5;
const MAX_CONTEXT_HEADLINES = 5;

/** Confidence a catalyst needs before it justifies a call. */
const MINIMUM_CATALYST_CONFIDENCE = 0.6;

/** Roughly the fixed instructions plus the structured-output schema. */
const PROMPT_OVERHEAD = 900;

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
    @Inject(CHAT_MODEL_TOKEN) private readonly model: ChatModel,
    @InjectQueue(ALERTS_QUEUE) private readonly alerts: Queue<AiMessageJob>,
    private readonly budget: AiBudgetService,
    private readonly events: EventService,
    private readonly state: MarketStateService,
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

    const [signals, headlines] = await Promise.all([
      this.recentSignals(candidate.symbol),
      this.recentHeadlines(candidate.symbol),
    ]);

    // Retrieval uses the symbol's own history, so the query text is the
    // situation as it stands rather than the article that started it.
    const query = `${candidate.symbol} ${TRIGGER_LABEL[trigger]}. ${headlines
      .map((entry) => entry.headline)
      .join(' ')}`;
    const embedding = await this.events.embed(query);
    const precedents = await this.events.similar(candidate.symbol, embedding);

    const context = {
      symbol: candidate.symbol,
      name: row?.name ?? null,
      sectorSlug: row?.sectorSlug ?? null,
      trigger: TRIGGER_LABEL[trigger],
      deterministicScore: candidate.score,
      previousAiScore: candidate.aiScore,
      previousAiRating: candidate.aiRating,
      signals,
      headlines,
      precedents,
    };

    const estimate =
      estimateTokens(renderRerateContext(context)) + PROMPT_OVERHEAD;

    const rerate = await this.budget.spend(
      `rerate ${candidate.symbol}`,
      estimate,
      async () => {
        const { rerate, tokens } = await rerateTicker(this.model, context);
        return { result: rerate, tokens };
      },
    );

    await this.db
      .update(tickerTable)
      .set({
        aiScore: rerate.aiScore,
        aiRating: rerate.rating,
        aiConfidence: rerate.confidence,
        aiRatedAt: new Date(),
      })
      .where(eq(tickerTable.symbol, candidate.symbol));

    // Refreshes the number the `ai_conviction` rule thresholds, and its TTL —
    // a view that is still being maintained keeps firing, a stale one expires.
    await this.state.recordConviction(
      candidate.symbol,
      rerate.aiScore,
      CONVICTION_TTL_SECONDS,
    );

    await this.events.record({
      kind: 'rerate',
      symbol: candidate.symbol,
      summary: rerate.thesis,
      model: this.config.chatModel,
    });

    // The model's own `changed` flag is not enough on its own: a revision from
    // 62 to 64 is not news, however the model characterises it. The stored delta
    // has to clear the same threshold that triggered the review.
    const delta =
      candidate.aiScore === null
        ? Infinity
        : Math.abs(rerate.aiScore - candidate.aiScore);

    if (rerate.changed && delta >= this.config.rerateScoreDelta) {
      await this.alerts.add(AI_MESSAGE_JOB, {
        text: formatAiRerate({
          symbol: candidate.symbol,
          previousScore: candidate.aiScore,
          previousRating: candidate.aiRating,
          aiScore: rerate.aiScore,
          aiRating: rerate.rating,
          confidence: rerate.confidence,
          deterministicScore: candidate.score,
          thesis: rerate.thesis,
          trigger: TRIGGER_LABEL[trigger],
        }),
      });
    }

    this.logger.log(
      `AI RE-RATED ${candidate.symbol}: ${candidate.aiScore?.toFixed(0) ?? 'n/a'} → ` +
        `${rerate.aiScore.toFixed(0)} (${trigger})`,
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

  private async recentSignals(symbol: string) {
    return this.db
      .select({
        ruleName: ruleTable.name,
        direction: signalTable.direction,
        triggeredAt: signalTable.triggeredAt,
      })
      .from(signalTable)
      .innerJoin(ruleTable, eq(signalTable.ruleId, ruleTable.id))
      .where(
        and(
          eq(signalTable.symbol, symbol),
          gte(
            signalTable.triggeredAt,
            new Date(Date.now() - CONTEXT_WINDOW_MS),
          ),
        ),
      )
      .orderBy(desc(signalTable.triggeredAt))
      .limit(MAX_CONTEXT_SIGNALS);
  }

  private async recentHeadlines(symbol: string) {
    return this.db
      .select({
        headline: newsTable.headline,
        publishedAt: newsTable.publishedAt,
      })
      .from(tickerNewsTable)
      .innerJoin(newsTable, eq(tickerNewsTable.newsId, newsTable.id))
      .where(eq(tickerNewsTable.symbol, symbol))
      .orderBy(desc(newsTable.publishedAt))
      .limit(MAX_CONTEXT_HEADLINES);
  }
}

/** How far the two scores disagree; unrated symbols sort last. */
function divergence(entry: { candidate: RerateCandidate }): number {
  const { score, aiScore } = entry.candidate;
  if (score === null || aiScore === null) return 0;
  return Math.abs(score - aiScore);
}
