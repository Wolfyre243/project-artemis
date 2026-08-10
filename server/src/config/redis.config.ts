import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class RedisConfigProvider {
  public readonly connectionString: string;

  constructor(private readonly config: ConfigService) {
    this.connectionString = this.config.getOrThrow('REDIS_URL');
  }
}
