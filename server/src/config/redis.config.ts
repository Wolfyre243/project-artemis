import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from './env.schema';

/** ioredis-style connection fields, for consumers that cannot take a URL. */
export interface RedisConnectionOptions {
  host: string;
  port: number;
  username?: string;
  password?: string;
  db: number;
}

@Injectable()
export class RedisConfigProvider {
  public readonly connectionString: string;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.connectionString = this.config.getOrThrow('REDIS_URL');
  }

  /**
   * BullMQ needs its own connections (it holds blocking ones open) and takes
   * discrete options rather than a URL, so the URL is parsed in exactly one
   * place: here.
   */
  get connectionOptions(): RedisConnectionOptions {
    const url = new URL(this.connectionString);
    const database = url.pathname.replace('/', '');

    return {
      host: url.hostname,
      port: url.port ? Number(url.port) : 6379,
      username: url.username || undefined,
      password: url.password || undefined,
      db: database ? Number(database) : 0,
    };
  }
}
