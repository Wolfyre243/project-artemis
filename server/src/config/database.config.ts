import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class DatabaseConfigProvider {
  public readonly connectionString: string;

  // Return connection string via config.module.ts
  constructor(private readonly config: ConfigService) {
    this.connectionString = this.config.getOrThrow('DATABASE_URL');
  }
}
