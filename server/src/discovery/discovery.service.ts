import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { Cron, SchedulerRegistry } from '@nestjs/schedule';
import type { ScreenerCandidate } from '@artemis/shared';
import { DiscoveryConfigProvider } from '@/config/discovery.config';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import {
  recommendation as recommendationTable,
  ticker as tickerTable,
} from '@/db/schema';
import { MarketDataRegistry } from '@/market-data/market-data.registry';
import { getSession } from '@/market/market-clock';
import { RuleService } from '@/rules/rule.service';
import { SignalService } from '@/signals/signal.service';
import { UniverseService } from '@/universe/universe.service';
import { BackfillService } from './backfill.service';
import {
  evaluateCandidate,
  sectorRelativeScore,
  structuralRejection,
  type FilterThresholds,
  type RejectionReason,
} from './discovery.filter';
import { ProfileService } from './profile.service';
import { computeSectorStats, type SectorSample } from './sector-stats';
import { SectorService, UNKNOWN_SECTOR } from './sector.service';

const INTERVAL_NAME = 'discovery-scan';

/** Most candidates admitted per scan, so one wild session cannot flood. */
const MAX_ADMISSIONS_PER_SCAN = 10;

/**
 * The market-wide hunt.
 *
 * `docs/PLAN.md` states the objective directly — "ARTEMIS should look for
 * stocks that are not currently on our watchlist as well" — and until now the
 * only door was the broad-market news scan, which could surface a symbol but
 * never get price data for it. This service adds the two missing halves: a
 * price-driven scan that ranks candidates against their own sector, and an
 * admission path that backfills history so every rule can evaluate them
 * immediately.
 *
 * Every gate is a deterministic threshold. No model is consulted anywhere in
 * this file, which is what keeps discovery consistent with "AI explains,
 * deterministic rules decide".
 */
@Injectable()
export class DiscoveryService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(DiscoveryService.name);
  private running = false;

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly registry: MarketDataRegistry,
    private readonly sectors: SectorService,
    private readonly profiles: ProfileService,
    private readonly backfill: BackfillService,
    private readonly universe: UniverseService,
    private readonly rules: RuleService,
    private readonly signals: SignalService,
    private readonly config: DiscoveryConfigProvider,
    private readonly ingestion: IngestionConfigProvider,
    private readonly scheduler: SchedulerRegistry,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.enabled) {
      this.logger.warn('DISCOVERY_ENABLED=false — watchlist-only ingestion');
      return;
    }

    const interval = setInterval(
      () => void this.scanIntraday(),
      this.config.scanIntervalSeconds * 1_000,
    );
    this.scheduler.addInterval(INTERVAL_NAME, interval);
    this.logger.log(
      `Scanning for candidates every ${this.config.scanIntervalSeconds}s`,
    );
  }

  onModuleDestroy(): void {
    if (this.scheduler.doesExist('interval', INTERVAL_NAME)) {
      this.scheduler.deleteInterval(INTERVAL_NAME);
    }
  }

  /**
   * The intraday pass: today's movers and volume leaders, ranked against their
   * own sectors.
   *
   * Session-gated like the quote poller, because the whole premise is
   * comparing today's move against a sector median — and outside the regular
   * session both sides of that comparison are thin prints.
   */
  async scanIntraday(): Promise<void> {
    if (this.running) return;

    const session = getSession();
    if (
      session !== 'regular' &&
      !this.ingestion.evaluateOutsideRegularSession
    ) {
      return;
    }

    this.running = true;
    try {
      const candidates = await this.collectIntraday();
      if (candidates.length === 0) return;

      await this.admitFrom(candidates, 'mover');
    } catch (error) {
      this.logger.error(`Discovery scan failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * The daily pass, before the open.
   *
   * Refreshes the market-wide sector baselines and sweeps a second,
   * independent movers source. Both matter for breadth:
   *
   * - The baselines are what let a quiet sector produce candidates at all. A
   *   stock moving 3% in a sector that moved 0.4% clears the bar, while one
   *   moving 6% in a sector that moved 5% does not — so coverage follows
   *   stock-specific action rather than whichever industry rallied.
   * - FMP's movers cover different exchanges from Alpaca's, so a symbol
   *   missing from one list can still be found.
   *
   * Roughly four requests a day plus profile lookups, against FMP's 250-call
   * free tier. `company-screener` would have been the natural source for a
   * per-sector sweep, but it is paywalled (HTTP 402) on the free tier.
   */
  @Cron('0 30 12 * * 1-5', { name: 'discovery-deep-scan' })
  async scanDaily(): Promise<void> {
    if (!this.config.enabled) return;

    this.running = true;
    try {
      await this.refreshSectorBaselines();

      const adapter = this.registry
        .withCapability('screener')
        .find((entry) => entry.name === 'fmp');

      if (!adapter) {
        this.logger.warn('No secondary screener enabled for the deep scan');
        return;
      }

      const candidates: ScreenerCandidate[] = [];
      for (const fetchList of [
        async () => (await adapter.getMovers?.()) ?? [],
        async () => (await adapter.getMostActive?.()) ?? [],
      ]) {
        try {
          candidates.push(...(await fetchList()));
        } catch (error) {
          // One list failing — or the daily budget running out mid-sweep —
          // must not lose what has already been collected.
          this.logger.warn(
            `Deep scan list failed: ${(error as Error).message}`,
          );
        }
      }

      this.logger.log(`Deep scan: ${candidates.length} candidates from FMP`);
      if (candidates.length > 0) {
        await this.admitFrom(candidates, 'sector_screen');
      }
    } catch (error) {
      this.logger.error(`Deep scan failed: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Records how each sector moved market-wide.
   *
   * This is the authoritative version of the number the filter compares
   * against. Aggregating the scan's own results would be badly biased — a
   * movers list over-represents symbols that are already moving, by
   * construction — so the sector drift comes from a provider figure computed
   * across every listing instead.
   */
  private async refreshSectorBaselines(): Promise<void> {
    const adapter = this.registry.primaryFor('sectorPerformance');
    if (!adapter?.getSectorPerformance) {
      this.logger.warn(
        'No adapter supplies sector performance — the filter will fall back ' +
          'to the scan sample and an absolute move threshold',
      );
      return;
    }

    try {
      const performance = await adapter.getSectorPerformance();
      const stats = new Map<string, ReturnType<typeof computeSectorStats>>();

      for (const entry of performance) {
        const slug = this.sectors.slugFor(entry.sector);
        if (slug === UNKNOWN_SECTOR) continue;
        stats.set(slug, computeSectorStats([], 1, entry.averagePercentChange));
      }

      await this.sectors.recordSnapshots(stats);
      this.logger.log(`Sector baselines refreshed for ${stats.size} sector(s)`);
    } catch (error) {
      this.logger.warn(
        `Sector baseline refresh failed: ${(error as Error).message}`,
      );
    }
  }

  /** Movers plus most-actives, merged so a symbol on both lists carries both. */
  private async collectIntraday(): Promise<ScreenerCandidate[]> {
    const adapter = this.registry
      .withCapability('screener')
      .find(
        (entry) =>
          entry.getMovers !== undefined || entry.getMostActive !== undefined,
      );

    if (!adapter) {
      this.logger.warn('No adapter supports movers or most-active lists');
      return [];
    }

    const merged = new Map<string, ScreenerCandidate>();

    const fetchers: (() => Promise<ScreenerCandidate[]>)[] = [
      async () => (await adapter.getMovers?.()) ?? [],
      async () => (await adapter.getMostActive?.()) ?? [],
    ];

    for (const fetchList of fetchers) {
      try {
        for (const candidate of await fetchList()) {
          const existing = merged.get(candidate.symbol);
          merged.set(
            candidate.symbol,
            existing ? mergeCandidates(existing, candidate) : candidate,
          );
        }
      } catch (error) {
        this.logger.warn(`Screener fetch failed: ${(error as Error).message}`);
      }
    }

    return [...merged.values()];
  }

  /**
   * The shared funnel: classify, aggregate by sector, filter, admit.
   *
   * Both scans converge here so a candidate is judged the same way regardless
   * of which door it arrived through.
   */
  private async admitFrom(
    candidates: readonly ScreenerCandidate[],
    kind: 'mover' | 'sector_screen',
  ): Promise<void> {
    const tracked = await this.trackedSymbols();
    const thresholds: FilterThresholds = {
      minPrice: this.config.minPrice,
      minAvgVolume: this.config.minAvgVolume,
      minMarketCap: this.config.minMarketCap,
      sectorRelativeMultiplier: this.config.sectorRelativeMultiplier,
      absoluteMoveThreshold: this.config.absoluteMoveThreshold,
    };

    const rejections = new Map<RejectionReason, number>();

    // Structural gates first, before anything is spent on classification: a
    // $0.40 stock is rejected either way, and profile lookups cost one request
    // each against a daily budget.
    const survivors: ScreenerCandidate[] = [];
    for (const candidate of candidates) {
      const reason = structuralRejection(candidate, thresholds, tracked);
      if (reason) {
        rejections.set(reason, (rejections.get(reason) ?? 0) + 1);
        continue;
      }
      survivors.push(candidate);
    }

    const classified = await this.classify(survivors);

    const bySector = new Map<string, SectorSample[]>();
    const marketSamples: SectorSample[] = [];

    for (const { candidate, slug } of classified) {
      const sample: SectorSample = {
        symbol: candidate.symbol,
        percentChange: candidate.percentChange,
        relativeVolume: relativeVolumeOf(candidate),
      };
      bySector.set(slug, [...(bySector.get(slug) ?? []), sample]);
      marketSamples.push(sample);
    }

    // Two different numbers from two different places, on purpose. Dispersion
    // — how far a typical member moved — comes from this scan, because it has
    // to reflect the sector *right now*. Drift — how much the sector itself
    // moved — comes from the stored market-wide baseline, because the scan
    // sample is far too biased to estimate it.
    const baselines = await this.sectors.latestStats();

    const stats = new Map(
      [...bySector].map(([slug, samples]) => [
        slug,
        computeSectorStats(
          samples,
          this.config.sectorMinSampleSize,
          baselines.get(slug)?.averagePercentChange ?? null,
        ),
      ]),
    );
    await this.sectors.recordSnapshots(stats);

    // Whole-scan dispersion, as the fallback for sectors whose sample was too
    // small to have a median of its own — which is most of them, because
    // classification is rationed by the profile budget.
    const marketStats = computeSectorStats(
      marketSamples,
      this.config.sectorMinSampleSize,
    );

    const admitted: {
      candidate: ScreenerCandidate;
      slug: string;
      score: number | null;
    }[] = [];

    for (const { candidate, slug } of classified) {
      const verdict = evaluateCandidate(candidate, {
        thresholds,
        sectorStats: stats.get(slug) ?? null,
        marketStats,
        tracked,
      });

      if (!verdict.admitted) {
        rejections.set(
          verdict.reason,
          (rejections.get(verdict.reason) ?? 0) + 1,
        );
        continue;
      }

      admitted.push({
        candidate,
        slug,
        score: verdict.sectorRelativeScore,
      });
    }

    // Best first, so the per-scan cap keeps the strongest rather than whichever
    // the provider happened to list first.
    admitted.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const taken = admitted.slice(0, MAX_ADMISSIONS_PER_SCAN);

    this.logger.log(
      `Scan: ${candidates.length} screened, ${classified.length} past the ` +
        `structural gates across ${bySector.size} sector(s), ` +
        `${taken.length} admitted` +
        (rejections.size > 0 ? ` (${formatRejections(rejections)})` : ''),
    );

    if (taken.length === 0) return;

    for (const entry of taken) {
      await this.admit(entry.candidate, entry.slug, entry.score, kind, stats);
    }

    // History first, then rules: evaluating before the backfill lands would
    // ask every price indicator a question it has no data to answer.
    const symbols = taken.map((entry) => entry.candidate.symbol);
    await this.backfill.backfill(symbols);
    await this.universe.refresh();

    for (const symbol of symbols) {
      const triggered = await this.rules.evaluate(symbol, 'price');
      if (triggered.length > 0) {
        await this.signals.handleTriggers(symbol, 'price', triggered);
      }
    }
  }

  /**
   * Resolves each candidate's sector, and fills in the market cap and average
   * volume the movers lists never carry.
   *
   * Only called with candidates that already cleared the structural gates,
   * because each uncached lookup is one request against a daily budget. A
   * candidate that could not be classified is filed as unclassified rather
   * than discarded — `unknown` has its own small quota, so it competes with
   * other unclassified symbols instead of with the sector it might belong to.
   */
  private async classify(
    candidates: readonly ScreenerCandidate[],
  ): Promise<{ candidate: ScreenerCandidate; slug: string }[]> {
    const needsProfile = candidates
      .filter((candidate) => !candidate.sector || candidate.marketCap === null)
      .map((candidate) => candidate.symbol);

    const profiles = await this.profiles.lookup(
      needsProfile,
      this.config.maxProfileLookupsPerScan,
    );

    return candidates.map((candidate) => {
      const profile = profiles.get(candidate.symbol);
      const enriched: ScreenerCandidate = profile
        ? {
            ...candidate,
            name: candidate.name ?? profile.name,
            sector: candidate.sector ?? profile.sector,
            industry: candidate.industry ?? profile.industry,
            exchange: candidate.exchange ?? profile.exchange,
            marketCap: candidate.marketCap ?? profile.marketCap,
            avgVolume: candidate.avgVolume ?? profile.avgVolume,
          }
        : candidate;

      return {
        candidate: enriched,
        slug: this.sectors.slugFor(enriched.sector),
      };
    });
  }

  /** Writes the ticker row and the recommendation that justifies it. */
  private async admit(
    candidate: ScreenerCandidate,
    slug: string,
    score: number | null,
    kind: 'mover' | 'sector_screen',
    stats: ReadonlyMap<string, ReturnType<typeof computeSectorStats>>,
  ): Promise<void> {
    const sectorId =
      this.sectors.idFor(slug) ?? this.sectors.idFor(UNKNOWN_SECTOR);

    // The ticker row must exist before the recommendation, which references it.
    await this.db
      .insert(tickerTable)
      .values({
        symbol: candidate.symbol,
        name: candidate.name,
        exchange: candidate.exchange,
        origin: 'discovered',
        ingestTier: 'poll',
        sectorId,
        industry: candidate.industry,
        discoverySource: candidate.source,
        discoveredAt: new Date(),
        marketCap: candidate.marketCap ? Math.round(candidate.marketCap) : null,
        avgVolume: candidate.avgVolume ? Math.round(candidate.avgVolume) : null,
        sectorRelativeScore: score,
        isActive: true,
      })
      .onConflictDoUpdate({
        target: tickerTable.symbol,
        set: {
          isActive: true,
          sectorId,
          industry: candidate.industry,
          sectorRelativeScore: score,
        },
      });

    await this.db.insert(recommendationTable).values({
      symbol: candidate.symbol,
      kind,
      // Screener candidates have no mention history; the columns are nullable
      // precisely so this is recorded as absent rather than as zero mentions.
      mentionCount: null,
      windowMinutes: null,
      matchedKeywords: [],
      percentChange: candidate.percentChange,
      relativeVolume: relativeVolumeOf(candidate),
      sectorRelativeScore: score,
      avgVolume: candidate.avgVolume ? Math.round(candidate.avgVolume) : null,
    });

    const median = stats.get(slug)?.medianAbsPercentChange;
    this.logger.log(
      `DISCOVERED ${candidate.symbol} [${slug}] ` +
        `${candidate.percentChange?.toFixed(2) ?? 'n/a'}% ` +
        `vs sector median ${median?.toFixed(2) ?? 'n/a'}%`,
    );
  }

  /** Every symbol already in `ticker`, active or not. */
  private async trackedSymbols(): Promise<Set<string>> {
    const rows = await this.db
      .select({ symbol: tickerTable.symbol })
      .from(tickerTable);
    return new Set(rows.map((row) => row.symbol));
  }
}

/**
 * Combines the two intraday lists. A symbol on both is the interesting case: a
 * large move *and* heavy volume is a stronger candidate than either alone, and
 * dropping one list's fields would lose half the evidence.
 */
function mergeCandidates(
  a: ScreenerCandidate,
  b: ScreenerCandidate,
): ScreenerCandidate {
  return {
    ...a,
    price: a.price ?? b.price,
    percentChange: a.percentChange ?? b.percentChange,
    volume: a.volume ?? b.volume,
    avgVolume: a.avgVolume ?? b.avgVolume,
    marketCap: a.marketCap ?? b.marketCap,
    sector: a.sector ?? b.sector,
    industry: a.industry ?? b.industry,
    exchange: a.exchange ?? b.exchange,
    name: a.name ?? b.name,
  };
}

/** Today's volume against the symbol's own average, or null when unknowable. */
function relativeVolumeOf(candidate: ScreenerCandidate): number | null {
  if (
    candidate.volume === null ||
    candidate.avgVolume === null ||
    candidate.avgVolume <= 0
  ) {
    return null;
  }
  return candidate.volume / candidate.avgVolume;
}

function formatRejections(rejections: ReadonlyMap<string, number>): string {
  return [...rejections]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => `${reason}:${count}`)
    .join(' ');
}

// Referenced by the admission path's score column; re-exported so the rule
// engine and the digest can compute the same number from a live quote.
export { sectorRelativeScore };
