import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

@Injectable()
export class SystemConfigProvider {
  public readonly nodeEnv: string;
  public readonly port: number;
  public readonly watchlist: string[];

  constructor(private readonly config: ConfigService) {
    const rawWatchlist = config.get<string>('WATCHLIST');

    this.nodeEnv = this.config.get<string>('NODE_ENV') ?? 'development';
    this.port = this.config.get<number>('PORT') ?? 3000;
    this.watchlist = rawWatchlist
      ? rawWatchlist.split(',').map((s) => s.trim().toUpperCase())
      : [];
  }
}
