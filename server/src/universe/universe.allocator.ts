/**
 * Slot allocation for the tracked universe — pure, so the fairness rules that
 * matter most can be tested without a database or a socket.
 *
 * Two scarce resources are handed out here. Live WebSocket subscriptions are
 * capped by the provider (Finnhub's free tier stops around 50 and never says
 * so), and the bulk REST poller is capped by the request budget. Everything
 * beyond both goes dormant rather than being silently half-ingested.
 */

/** A ticker as allocation sees it. Deliberately not the full database row. */
export interface AllocatableTicker {
  symbol: string;
  origin: 'watchlist' | 'discovered';
  /** Sector slug, or null when classification failed. */
  sectorSlug: string | null;
  /** 0-100, null until the ticker has produced at least one signal. */
  score: number | null;
  /** `score` renormalised against its own sector; preferred when present. */
  sectorRelativeScore: number | null;
  /** Epoch milliseconds. Ties break toward the symbol seen first. */
  discoveredAt: number | null;
}

export interface SectorQuota {
  slug: string;
  candidateQuota: number;
}

export interface AllocationLimits {
  streamLimit: number;
  pollLimit: number;
}

export interface Allocation {
  stream: string[];
  poll: string[];
  dormant: string[];
  /** Symbols dropped purely because their sector was already full. */
  quotaBlocked: string[];
}

/** Sector used for candidates whose classification could not be resolved. */
const UNKNOWN_SECTOR = 'unknown';

/**
 * Assigns every ticker a tier.
 *
 * The ordering is the policy:
 *
 * 1. Watchlist symbols are pinned to stream slots. The user asked for them by
 *    name, so they are never evicted by a candidate having a good day.
 * 2. Candidates are ranked by sector-relative score first, raw score second —
 *    a move that is large *for its sector* beats a larger move in a sector
 *    where large moves are routine.
 * 3. Each candidate must fit its sector's quota, counted across stream and
 *    poll together. This is the whole point of the sector table: without it a
 *    single sector having a violent day takes every slot and Artemis stops
 *    being a market scanner.
 * 4. Whatever is left over is dormant.
 *
 * Quota is checked before the limits, so a sector that is full frees its
 * would-be slots for other sectors rather than wasting them.
 */
export function allocate(
  tickers: readonly AllocatableTicker[],
  sectors: readonly SectorQuota[],
  limits: AllocationLimits,
): Allocation {
  const quotaBySector = new Map(
    sectors.map((sector) => [sector.slug, sector.candidateQuota]),
  );

  const stream: string[] = [];
  const poll: string[] = [];
  const dormant: string[] = [];
  const quotaBlocked: string[] = [];

  const watchlist = tickers.filter((t) => t.origin === 'watchlist');
  const candidates = tickers
    .filter((t) => t.origin !== 'watchlist')
    .sort(byRank);

  // Watchlist first, and if there are somehow more watchlist symbols than
  // stream slots the overflow polls rather than disappearing.
  for (const ticker of watchlist) {
    if (stream.length < limits.streamLimit) stream.push(ticker.symbol);
    else if (poll.length < limits.pollLimit) poll.push(ticker.symbol);
    else dormant.push(ticker.symbol);
  }

  const usedBySector = new Map<string, number>();

  for (const ticker of candidates) {
    const slug = ticker.sectorSlug ?? UNKNOWN_SECTOR;
    // A sector with no quota row is unknown to the seed; treat it as closed
    // rather than unlimited, so a provider inventing a sector name cannot
    // bypass the quota entirely.
    const quota = quotaBySector.get(slug) ?? 0;
    const used = usedBySector.get(slug) ?? 0;

    if (used >= quota) {
      quotaBlocked.push(ticker.symbol);
      dormant.push(ticker.symbol);
      continue;
    }

    if (stream.length < limits.streamLimit) {
      stream.push(ticker.symbol);
    } else if (poll.length < limits.pollLimit) {
      poll.push(ticker.symbol);
    } else {
      dormant.push(ticker.symbol);
      continue;
    }

    usedBySector.set(slug, used + 1);
  }

  return { stream, poll, dormant, quotaBlocked };
}

/**
 * Highest effective score first; unscored candidates last, oldest of those
 * first so a symbol that has been waiting gets its turn before a newcomer.
 */
function byRank(a: AllocatableTicker, b: AllocatableTicker): number {
  const scoreA = effectiveScore(a);
  const scoreB = effectiveScore(b);

  if (scoreA !== scoreB) {
    if (scoreA === null) return 1;
    if (scoreB === null) return -1;
    return scoreB - scoreA;
  }

  const seenA = a.discoveredAt ?? Number.MAX_SAFE_INTEGER;
  const seenB = b.discoveredAt ?? Number.MAX_SAFE_INTEGER;
  if (seenA !== seenB) return seenA - seenB;

  return a.symbol.localeCompare(b.symbol);
}

/**
 * A score of exactly 50 means "no opinion" — it is what a ticker whose only
 * signal was directionless gets. Ranking it above an unscored symbol would be
 * false precision, but ranking is by distance from neutral in either
 * direction, because a strongly bearish reading is as much a reason to watch
 * as a bullish one.
 */
function effectiveScore(ticker: AllocatableTicker): number | null {
  const score = ticker.sectorRelativeScore ?? ticker.score;
  if (score === null) return null;
  return Math.abs(score - 50);
}
