import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Bar, BarInterval, Tick } from '@artemis/shared';
import { IngestionConfigProvider } from '@/config/ingestion.config';
import { REDIS_CLIENT_TOKEN, type RedisClient } from '@/redis/redis.module';

/** One trade in the rolling window. */
export interface TradePoint {
  timestamp: number;
  price: number;
  volume: number;
}

/** One article in the rolling news window. */
export interface NewsPoint {
  externalId: string;
  publishedAt: number;
  sentimentScore: number | null;
}

const key = {
  latestTick: (symbol: string) => `tick:${symbol}:latest`,
  trades: (symbol: string) => `win:${symbol}:trades`,
  bars: (symbol: string, interval: BarInterval) => `bar:${symbol}:${interval}`,
  news: (symbol: string) => `win:${symbol}:news`,
  mentions: (symbol: string) => `mentions:${symbol}`,
  cooldown: (symbol: string, ruleId: string) => `cooldown:${symbol}:${ruleId}`,
  notify: (symbol: string) => `notify:${symbol}`,
  articleDedup: (externalId: string) => `dedup:news:${externalId}`,
  headlineDedup: (fingerprint: string) => `dedup:headline:${fingerprint}`,
  aiConviction: (symbol: string) => `ai:conviction:${symbol}`,
};

/**
 * All live state lives here, in Redis, behind sorted sets scored by timestamp.
 *
 * Two invariants hold everywhere in this class:
 *
 * 1. **Every rolling write also trims.** A `ZADD` without its matching
 *    `ZREMRANGEBYSCORE` is an unbounded key, and unbounded keys are how a
 *    long-running ingestion process quietly runs a Redis instance out of memory.
 * 2. **Writes are pipelined.** The tick path is the hot path (`docs/PLAN.md`
 *    §4.1): one round trip per tick, no Postgres, no network calls.
 */
@Injectable()
export class MarketStateService {
  private readonly logger = new Logger(MarketStateService.name);

  /**
   * Disambiguates trades that share a millisecond. Without it two identical
   * prints in the same millisecond would produce the same sorted-set member and
   * the second would silently overwrite the first.
   */
  private sequence = 0;

  constructor(
    @Inject(REDIS_CLIENT_TOKEN) private readonly redis: RedisClient,
    private readonly config: IngestionConfigProvider,
  ) {}

  // ---------------------------------------------------------------- ticks

  /** Hot path: one pipelined round trip, no parsing of prior state. */
  async recordTick(tick: Tick): Promise<void> {
    const retentionMs = this.config.tradeWindowSeconds * 1_000;
    this.sequence = (this.sequence + 1) % Number.MAX_SAFE_INTEGER;

    const member = [
      tick.timestamp,
      tick.price,
      tick.volume,
      this.sequence,
    ].join('|');

    await this.redis
      .pipeline()
      .set(
        key.latestTick(tick.symbol),
        JSON.stringify(tick),
        'EX',
        this.config.tradeWindowSeconds,
      )
      .zadd(key.trades(tick.symbol), tick.timestamp, member)
      .zremrangebyscore(
        key.trades(tick.symbol),
        '-inf',
        tick.timestamp - retentionMs,
      )
      .expire(key.trades(tick.symbol), this.config.tradeWindowSeconds)
      .exec();
  }

  async getLatestTick(symbol: string): Promise<Tick | null> {
    const raw = await this.redis.get(key.latestTick(symbol));
    if (!raw) return null;

    try {
      return JSON.parse(raw) as Tick;
    } catch {
      this.logger.warn(`Discarded unparseable latest tick for ${symbol}`);
      return null;
    }
  }

  /** Trades within `windowMs` of `now`, oldest first. */
  async getTradeWindow(
    symbol: string,
    windowMs: number,
    now: number = Date.now(),
  ): Promise<TradePoint[]> {
    const members = await this.redis.zrangebyscore(
      key.trades(symbol),
      now - windowMs,
      now,
    );

    return members.flatMap((member) => {
      const [timestamp, price, volume] = member.split('|');
      const point: TradePoint = {
        timestamp: Number(timestamp),
        price: Number(price),
        volume: Number(volume),
      };

      const valid =
        Number.isFinite(point.timestamp) &&
        Number.isFinite(point.price) &&
        Number.isFinite(point.volume);

      return valid ? [point] : [];
    });
  }

  // ----------------------------------------------------------------- bars

  /** Upserts a bar into the rolling per-interval history. */
  async recordBar(bar: Bar): Promise<void> {
    const redisKey = key.bars(bar.symbol, bar.interval);

    await this.redis
      .pipeline()
      // Replace any partial bar already stored for this open time.
      .zremrangebyscore(redisKey, bar.openTime, bar.openTime)
      .zadd(redisKey, bar.openTime, JSON.stringify(bar))
      // Trim by rank: bar history is bounded by count, not by age, because
      // indicators need a fixed number of periods regardless of how long the
      // market has been quiet.
      .zremrangebyrank(redisKey, 0, -(this.config.barHistoryLimit + 1))
      .exec();
  }

  /** Most recent `limit` bars, oldest first. */
  async getBars(
    symbol: string,
    interval: BarInterval,
    limit: number,
  ): Promise<Bar[]> {
    // Negative indices count back from the newest member, so this is "the last
    // `limit` bars". ioredis types the stop index as a string.
    const members = await this.redis.zrange(
      key.bars(symbol, interval),
      -limit,
      '-1',
    );

    return members.flatMap((member) => {
      try {
        return [JSON.parse(member) as Bar];
      } catch {
        this.logger.warn(`Discarded unparseable bar for ${symbol}`);
        return [];
      }
    });
  }

  // ----------------------------------------------------------------- news

  async recordNews(symbol: string, article: NewsPoint): Promise<void> {
    const retentionMs = this.config.newsWindowSeconds * 1_000;
    const redisKey = key.news(symbol);

    await this.redis
      .pipeline()
      .zadd(redisKey, article.publishedAt, JSON.stringify(article))
      .zremrangebyscore(redisKey, '-inf', Date.now() - retentionMs)
      .expire(redisKey, this.config.newsWindowSeconds)
      .exec();
  }

  /** Articles within `windowMs` of `now`, oldest first. */
  async getNewsWindow(
    symbol: string,
    windowMs: number,
    now: number = Date.now(),
  ): Promise<NewsPoint[]> {
    const members = await this.redis.zrangebyscore(
      key.news(symbol),
      now - windowMs,
      now,
    );

    return members.flatMap((member) => {
      try {
        return [JSON.parse(member) as NewsPoint];
      } catch {
        this.logger.warn(`Discarded unparseable news entry for ${symbol}`);
        return [];
      }
    });
  }

  // ------------------------------------------------------------- mentions

  /** Records an off-watchlist mention for the broad-market scan. */
  async recordMention(
    symbol: string,
    externalId: string,
    publishedAt: number,
  ): Promise<void> {
    const retentionMs = this.config.mentionWindowSeconds * 1_000;
    const redisKey = key.mentions(symbol);

    await this.redis
      .pipeline()
      // Keyed by article id, so the same article counted twice is one mention.
      .zadd(redisKey, publishedAt, externalId)
      .zremrangebyscore(redisKey, '-inf', Date.now() - retentionMs)
      .expire(redisKey, this.config.mentionWindowSeconds)
      .exec();
  }

  async countMentions(
    symbol: string,
    windowMs: number,
    now: number = Date.now(),
  ): Promise<number> {
    return this.redis.zcount(key.mentions(symbol), now - windowMs, now);
  }

  // --------------------------------------------------------- gate helpers

  /**
   * Claims the cooldown for a symbol/rule pair.
   *
   * `SET key 1 NX EX n` in one command: a GET-then-SET would let two ticks
   * arriving in the same event-loop turn both observe an empty key and both
   * fire, which is exactly the duplicate alert the gate exists to prevent.
   *
   * @returns true when the caller now owns the cooldown (so it may fire).
   */
  async claimCooldown(
    symbol: string,
    ruleId: string,
    cooldownSeconds: number,
  ): Promise<boolean> {
    const result = await this.redis.set(
      key.cooldown(symbol, ruleId),
      '1',
      'EX',
      cooldownSeconds,
      'NX',
    );
    return result === 'OK';
  }

  /**
   * Claims the right to send a Telegram message about a symbol.
   *
   * A floor under everything, sitting below the per-rule cooldown rather than
   * beside it. The per-rule gate can only see its own rule, so a single event
   * that trips five rules clears five separate cooldowns and produces five
   * messages about one thing. This one is keyed on the symbol alone.
   *
   * Same `SET NX EX` shape and the same reason: two workers must not both
   * observe an empty key.
   *
   * @returns true when the caller may send.
   */
  async claimNotify(symbol: string, cooldownSeconds: number): Promise<boolean> {
    const result = await this.redis.set(
      key.notify(symbol),
      '1',
      'EX',
      cooldownSeconds,
      'NX',
    );
    return result === 'OK';
  }

  /** Seconds left on an active cooldown, or null when it is not held. */
  async cooldownRemaining(
    symbol: string,
    ruleId: string,
  ): Promise<number | null> {
    const ttl = await this.redis.ttl(key.cooldown(symbol, ruleId));
    return ttl > 0 ? ttl : null;
  }

  /**
   * @returns true when this article has been seen before within the TTL.
   */
  async isDuplicateArticle(
    externalId: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const result = await this.redis.set(
      key.articleDedup(externalId),
      '1',
      'EX',
      ttlSeconds,
      'NX',
    );
    return result !== 'OK';
  }

  // ------------------------------------------------------------ ai conviction

  /**
   * Publishes the AI layer's 0-100 read so a deterministic rule can threshold
   * it.
   *
   * A number, never text. This is the only channel by which model output reaches
   * the rule engine, and keeping it numeric is what lets `signal.metrics` stay as
   * auditable as every other rule's — the evaluator that reads this cannot be
   * influenced by prose, only by a value on the same scale as `ticker.score`.
   *
   * TTL'd rather than persistent: a conviction nobody has revisited in a day is
   * a stale opinion, and a stale opinion should stop firing rules rather than
   * keep firing them forever.
   */
  async recordConviction(
    symbol: string,
    score: number,
    ttlSeconds: number,
  ): Promise<void> {
    await this.redis.set(
      key.aiConviction(symbol),
      String(score),
      'EX',
      ttlSeconds,
    );
  }

  /** Null when the AI has no current opinion, which rules treat as no opinion. */
  async getConviction(symbol: string): Promise<number | null> {
    const raw = await this.redis.get(key.aiConviction(symbol));
    if (raw === null) return null;

    const score = Number(raw);
    return Number.isFinite(score) ? score : null;
  }

  /**
   * Claims a normalised headline, so only the first copy of a syndicated story
   * is ever read by a model.
   *
   * Distinct from `isDuplicateArticle`, which keys on the provider's article id:
   * four wires carrying the same press release produce four different ids and
   * four rows in `news`, all legitimately. What must not happen four times is
   * paying to read them.
   *
   * @returns true when the caller is the first to claim this fingerprint.
   */
  async claimHeadline(
    fingerprint: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    const result = await this.redis.set(
      key.headlineDedup(fingerprint),
      '1',
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }
}
