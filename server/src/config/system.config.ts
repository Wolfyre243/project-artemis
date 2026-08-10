import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

@Injectable()
export class SystemConfigProvider {
  public readonly nodeEnv: string;
  public readonly port: number;
  public readonly watchlist: string[];

  constructor(private readonly config: ConfigService<Env, true>) {
    const rawWatchlist = config.get('WATCHLIST', { infer: true });

    this.nodeEnv = this.config.get('NODE_ENV', { infer: true });
    this.port = this.config.get('PORT', { infer: true });
    this.watchlist = rawWatchlist
      ? rawWatchlist.split(',').map((s) => s.trim().toUpperCase())
      : [];
  }
}
