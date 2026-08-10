import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { RecommendationConfigProvider } from '@/config/recommendation.config';
import { TickerUniverse } from './ticker-universe';

/**
 * Holds the loaded ticker universe. Kept as its own provider so the extractor
 * stays a pure function and can be tested without a filesystem.
 */
@Injectable()
export class TickerUniverseService implements OnModuleInit {
  private readonly logger = new Logger(TickerUniverseService.name);
  private universe = new TickerUniverse([]);

  constructor(private readonly config: RecommendationConfigProvider) {}

  async onModuleInit(): Promise<void> {
    const path = this.config.tickerUniversePath;
    if (!path) {
      this.logger.warn(
        'TICKER_UNIVERSE_PATH is not set — symbol extraction falls back to cashtags only',
      );
      return;
    }

    try {
      this.universe = await TickerUniverse.load(path);
      this.logger.log(`Loaded ${this.universe.size} symbols from ${path}`);
    } catch (error) {
      // A missing file is a degraded mode, not a fatal one: the pipeline still
      // works, it just only trusts explicit cashtags.
      this.logger.warn(
        `Could not load ticker universe from ${path} (${(error as Error).message}) — cashtags only`,
      );
    }
  }

  get current(): TickerUniverse {
    return this.universe;
  }
}
