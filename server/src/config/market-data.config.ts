import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class MarketDataConfigProvider {
  public readonly finnhubApiKey: string | undefined;
  public readonly twelvedataApiKey: string | undefined;
  public readonly fmpApiKey: string | undefined;
  public readonly alpacaApiKey: string | undefined;
  public readonly alpacaSecretKey: string | undefined;

  constructor(private readonly config: ConfigService) {
    this.finnhubApiKey = this.config.get('FINNHUB_API_KEY');
    this.twelvedataApiKey = this.config.get('TWELVEDATA_API_KEY');
    this.fmpApiKey = this.config.get('FMP_API_KEY');
    this.alpacaApiKey = this.config.get('ALPACA_API_KEY');
    this.alpacaSecretKey = this.config.get('ALPACA_SECRET_KEY');
  }
}
