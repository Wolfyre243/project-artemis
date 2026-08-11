import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { barSchema, type Bar } from '@artemis/shared';
import { DATABASE_CLIENT_TOKEN, type DatabaseClient } from '@/db/db.module';
import { bar as barTable } from '@/db/schema';
import { MarketStateService } from '@/state/market-state.service';
import { UniverseService } from '@/universe/universe.service';

const MINUTE_MS = 60_000;

/**
 * Closes the previous minute's bar from the Redis trade window and persists it.
 *
 * This is the only Postgres write on the price side, and it is deliberately off
 * the hot path: the tick handler never touches the database.
 */
@Injectable()
export class BarWriterService {
  private readonly logger = new Logger(BarWriterService.name);

  constructor(
    @Inject(DATABASE_CLIENT_TOKEN) private readonly db: DatabaseClient,
    private readonly state: MarketStateService,
    private readonly universe: UniverseService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async closeBars(): Promise<void> {
    // Bar for the minute that has just ended, not the one in progress.
    const openTime = Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS - MINUTE_MS;

    // Every symbol receiving price data, not just the watchlist — a discovered
    // candidate needs bar history for RSI and the moving averages as much as a
    // pinned one does.
    for (const symbol of this.universe.allSymbols()) {
      try {
        await this.closeBar(symbol, openTime);
      } catch (error) {
        this.logger.error(
          `Bar write failed for ${symbol}: ${(error as Error).message}`,
        );
      }
    }
  }

  private async closeBar(symbol: string, openTime: number): Promise<void> {
    const trades = await this.state.getTradeWindow(
      symbol,
      MINUTE_MS - 1,
      openTime + MINUTE_MS - 1,
    );

    // No trades in the minute means no bar. Carrying the previous close forward
    // would manufacture flat candles that quietly bias RSI toward 50.
    if (trades.length === 0) return;

    const prices = trades.map((trade) => trade.price);
    const candle: Bar = barSchema.parse({
      symbol,
      interval: '1m',
      openTime,
      open: prices[0],
      high: Math.max(...prices),
      low: Math.min(...prices),
      close: prices[prices.length - 1],
      volume: trades.reduce((total, trade) => total + trade.volume, 0),
      source: null,
    });

    await this.state.recordBar(candle);

    await this.db
      .insert(barTable)
      .values({
        symbol: candle.symbol,
        interval: candle.interval,
        openTime: new Date(candle.openTime),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volume: Math.round(candle.volume),
      })
      .onConflictDoUpdate({
        target: [barTable.symbol, barTable.interval, barTable.openTime],
        set: {
          open: candle.open,
          high: candle.high,
          low: candle.low,
          close: candle.close,
          volume: Math.round(candle.volume),
        },
      });
  }
}
