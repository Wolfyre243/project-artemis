import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { MarketDataSource } from '@artemis/shared';
import { AlpacaAdapter } from './alpaca.adapter';
import { FinnhubAdapter } from './finnhub.adapter';
import { FmpAdapter } from './fmp.adapter';
import { CapabilityName, MarketDataAdapter } from './market-data.adapter';
import { TwelveDataAdapter } from './twelvedata.adapter';

/**
 * The single place downstream code asks for data sources.
 *
 * Consumers request a *capability* ("who can give me general news?") rather
 * than a provider by name, so enabling, disabling or adding a source is a
 * configuration change, not a code change.
 */
@Injectable()
export class MarketDataRegistry implements OnModuleInit {
  private readonly logger = new Logger(MarketDataRegistry.name);
  private readonly adapters: MarketDataAdapter[];

  constructor(
    finnhub: FinnhubAdapter,
    alpaca: AlpacaAdapter,
    fmp: FmpAdapter,
    twelveData: TwelveDataAdapter,
  ) {
    this.adapters = [finnhub, alpaca, fmp, twelveData];
  }

  onModuleInit(): void {
    const enabled = this.enabled().map((adapter) => adapter.name);
    const disabled = this.adapters
      .filter((adapter) => !adapter.isEnabled())
      .map((adapter) => adapter.name);

    this.logger.log(`Enabled adapters: ${enabled.join(', ') || 'none'}`);
    if (disabled.length > 0) {
      this.logger.warn(`Disabled (no API key): ${disabled.join(', ')}`);
    }
  }

  /** Every adapter whose API key is present. */
  enabled(): MarketDataAdapter[] {
    return this.adapters.filter((adapter) => adapter.isEnabled());
  }

  /** Enabled adapters that support a capability, in declaration order. */
  withCapability(capability: CapabilityName): MarketDataAdapter[] {
    return this.enabled().filter((adapter) => adapter.capabilities[capability]);
  }

  /**
   * The adapter to prefer for a capability. Order in the constructor is the
   * preference order: Finnhub first (the live stream and the broadest news
   * coverage), then Alpaca (the only bulk quote/bar endpoints, and the movers
   * lists), then FMP (sector classification, on a strict daily budget), with
   * Twelve Data last as the bars fallback.
   */
  primaryFor(capability: CapabilityName): MarketDataAdapter | undefined {
    return this.withCapability(capability)[0];
  }

  byName(name: MarketDataSource): MarketDataAdapter | undefined {
    return this.adapters.find((adapter) => adapter.name === name);
  }
}
